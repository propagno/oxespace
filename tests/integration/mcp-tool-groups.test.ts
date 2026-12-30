import { mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { FileSystemService } from '../../electron/main/services/file-system.service'
import { ThreadPermissionStore } from '../../electron/main/services/conversation/thread-permissions'
import { CODE_START_TOOLS, MCP_TOOL_GROUPS } from '../../electron/main/services/conversation/thread-mcp'
import { projectMcpJsonPlan, projectToolModes } from '../../electron/main/services/conversation/tool-groups'
import { McpConfigSync } from '../../electron/main/services/mcp-sync.service'
import { setToolGroupMode, toolGroupsReport } from '../../electron/main/services/mcp-tool-groups'
import { enforcedToolModes } from '../../electron/main/services/policy/tool-config'
import { offGroupBlocking } from '../../electron/main/mcp-internal/tool-policy'
import { estimateTokens } from '../../shared/types/mcp-tools'
import { removeTempDir } from '../helpers/removeTempDir'

// The .mcp.json sync also approves its servers in ~/.claude.json and Copilot's config: never the real ones here.
vi.mock('node:os', async original => {
  const os = await original<typeof import('node:os')>()
  const { mkdtempSync: make } = await import('node:fs')
  const path = await import('node:path')
  const home = make(path.join(os.tmpdir(), 'oxe-tool-groups-home-'))
  return { ...os, homedir: () => home }
})

const roots: string[] = []
const databases: AppDatabase[] = []
afterEach(() => {
  for (const db of databases.splice(0)) db.close()
  for (const root of roots.splice(0)) removeTempDir(root)
})

function project() {
  const root = mkdtempSync(join(tmpdir(), 'oxe-tool-groups-')); roots.push(root)
  const db = openInMemoryDatabase(); databases.push(db)
  db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('A', 'A', ?, '1x1', 'builtin-claude')").run(root)
  const files = new FileSystemService((workspaceId, requested) => {
    const row = db.prepare('SELECT root_path FROM workspaces WHERE id = ?').get(workspaceId) as { root_path: string } | undefined
    return row && row.root_path === requested ? row.root_path : null
  })
  return { root, db, files }
}

/** The internal OXESpace server, as bootstrap registers it: global, trusted, the bridge with no arguments of its own. */
function withInternalServer(db: AppDatabase) {
  db.prepare(`INSERT INTO mcp_servers (id, workspace_id, name, transport, config_json, enabled, trusted, created_at, updated_at)
    VALUES ('internal', NULL, 'oxespace', 'stdio', ?, 1, 1, 0, 0)`).run(JSON.stringify({ transport: 'stdio', command: 'node', args: ['/bin/oxespace-mcp.cjs'], env: {} }))
}
const internalArgs = (root: string) => (JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, { args: string[] }> }).mcpServers.oxespace.args
const allowedOf = (args: string[]) => args.includes('--allowed-tools') ? JSON.parse(args[args.indexOf('--allowed-tools') + 1]) as string[] : null

describe('Settings › Tools (F10)', () => {
  it('reports every group with its default mode and what it costs', async () => {
    const report = await toolGroupsReport(null)
    expect(report.rootPath).toBeNull()
    const profiles = report.profiles!
    expect(profiles.map(item => item.profile)).toEqual(['catalog', 'project', 'codex', 'claude', 'compact'])
    const { activeTools } = await import('../../electron/main/mcp-internal/tool-registry')
    const catalog = activeTools().map(entry => entry.descriptor)
    expect(profiles[0]).toMatchObject({ tools: catalog.length, bytes: Buffer.byteLength(JSON.stringify(catalog)) })
    for (const profile of profiles.slice(1)) {
      expect(profile.tools).toBeGreaterThan(0)
      expect(profile.bytes).toBeLessThan(profiles[0].bytes)
    }
    expect(report.oxeYaml).toBe('missing')
    expect(report.groups.map(group => [group.id, group.mode, group.source, group.configurable])).toEqual([
      ['core', 'always', 'default', false], ['factory', 'on-demand', 'default', true], ['orchestration', 'on-demand', 'default', true], ['data', 'on-demand', 'default', true],
      ['docs', 'on-demand', 'default', true], ['preview', 'always', 'default', true], ['android', 'on-demand', 'default', true], ['app', 'on-demand', 'default', true], ['team', 'always', 'role', false], ['worker', 'always', 'role', false], ['channel', 'always', 'role', false], ['code', 'always', 'role', false]
    ])
    // docs holds nothing since OXE-108 moved the previews to preview.
    expect(report.groups.find(group => group.id === 'docs')?.tools).toEqual([])
    for (const group of report.groups.filter(item => item.tools.length)) {
      expect(group.cost.claude.loaded.chars, group.id).toBeGreaterThan(0)
      expect(group.cost.claude.deferred.chars, group.id).toBeLessThan(group.cost.claude.loaded.chars)
      expect(group.cost.claude.loaded.tokens).toBe(estimateTokens(group.cost.claude.loaded.chars))
      expect(group.cost.codex.loaded).toEqual(group.cost.claude.loaded)
    }
    // A plain conversation pays core and preview (always) in full, and the names of the other groups.
    const byId = Object.fromEntries(report.groups.map(group => [group.id, group.cost.claude]))
    expect(report.totals.plainConversation.chars).toBe(byId.core.loaded.chars + byId.preview.loaded.chars
      + ['factory', 'orchestration', 'data', 'docs', 'android', 'app'].reduce((sum, id) => sum + byId[id].deferred.chars, 0))
    // A plain conversation stays within today's budget.
    expect(report.groups[0].cost.claude.loaded.chars).toBeLessThanOrEqual(9000)
  })

  it('creates oxe.yaml when the project has none, records the change and reports it', async () => {
    const { root, db, files } = project()
    const report = await setToolGroupMode(db, files, { rootPath: root, group: 'data', mode: 'off' })
    expect(readFileSync(join(root, 'oxe.yaml'), 'utf8')).toBe('thread:\n  tools:\n    data: off\n')
    expect(report.oxeYaml).toBe('valid')
    expect(report.groups.find(group => group.id === 'data')).toMatchObject({ mode: 'off', source: 'project' })
    expect(report.totals.plainConversation.chars).toBeLessThan((await toolGroupsReport(null)).totals.plainConversation.chars)
    expect(new ThreadPermissionStore(db).auditLog({ projectRoot: root })).toEqual([expect.objectContaining({ action: 'configuration', actor: 'user', summary: 'Set the data tool group to off' })])
    // Replaced through a temporary file in the same folder, which is gone afterwards.
    expect(readdirSync(root).filter(name => name.endsWith('.tmp'))).toEqual([])
  })

  it('edits an existing oxe.yaml and keeps the rest as written', async () => {
    const { root, db, files } = project()
    writeFileSync(join(root, 'oxe.yaml'), '# team settings\nscripts:\n  setup: npm ci\nthread:\n  tools: [docs]\n')
    const report = await setToolGroupMode(db, files, { rootPath: root, group: 'app', mode: 'always' })
    expect(readFileSync(join(root, 'oxe.yaml'), 'utf8')).toBe('# team settings\nscripts:\n  setup: npm ci\nthread:\n  tools:\n    docs: always\n    app: always\n')
    expect(report.groups.filter(group => group.source === 'project').map(group => [group.id, group.mode])).toEqual([['docs', 'always'], ['app', 'always']])
  })

  it('refuses a folder OXESpace does not know and a layout it cannot edit, with a code, writing nothing', async () => {
    const { root, db, files } = project()
    const stranger = mkdtempSync(join(tmpdir(), 'oxe-stranger-')); roots.push(stranger)
    await expect(setToolGroupMode(db, files, { rootPath: stranger, group: 'data', mode: 'off' })).rejects.toThrow('mcp.toolGroups.unknownProject')
    expect(() => readFileSync(join(stranger, 'oxe.yaml'))).toThrow()
    writeFileSync(join(root, 'oxe.yaml'), 'thread: { brief: true }\n')
    await expect(setToolGroupMode(db, files, { rootPath: root, group: 'data', mode: 'off' })).rejects.toThrow('mcp.toolGroups.inlineThread')
    expect(readFileSync(join(root, 'oxe.yaml'), 'utf8')).toBe('thread: { brief: true }\n')
    expect(new ThreadPermissionStore(db).auditLog({ projectRoot: root })).toEqual([])
  })

  it('reports an invalid oxe.yaml as invalid, not as defaults, and refuses to edit it', async () => {
    const { root, db, files } = project()
    const broken = 'thread:\n  tools: [data\n'
    writeFileSync(join(root, 'oxe.yaml'), broken)
    const report = await toolGroupsReport(root)
    expect(report.oxeYaml).toBe('invalid')
    // Never valid: the defaults apply, and the report says so.
    expect(report.effectiveFrom).toBe('defaults')
    expect(report.groups.filter(group => group.configurable).every(group => group.source === 'default')).toBe(true)
    await expect(setToolGroupMode(db, files, { rootPath: root, group: 'data', mode: 'off' })).rejects.toThrow('mcp.toolGroups.invalidYaml')
    expect(readFileSync(join(root, 'oxe.yaml'), 'utf8')).toBe(broken)
    expect(new ThreadPermissionStore(db).auditLog({ projectRoot: root })).toEqual([])
    // An empty or comments-only file is valid and sets nothing.
    writeFileSync(join(root, 'oxe.yaml'), '# nothing yet\n')
    expect((await toolGroupsReport(root)).oxeYaml).toBe('valid')
  })

  it('a file broken after a valid read reports the modes enforcement still applies: the last valid ones (F10 HML)', async () => {
    const { root } = project()
    writeFileSync(join(root, 'oxe.yaml'), 'thread:\n  tools:\n    data: off\n')
    const valid = await toolGroupsReport(root)
    expect(valid).toMatchObject({ oxeYaml: 'valid', effectiveFrom: 'file' })
    expect(valid.groups.find(group => group.id === 'data')?.mode).toBe('off')
    expect(offGroupBlocking('oxespace_db_query', [root], name => enforcedToolModes(name).modes)).toBe('data')

    writeFileSync(join(root, 'oxe.yaml'), 'thread:\n  tools: [unclosed\n')
    utimesSync(join(root, 'oxe.yaml'), new Date(), new Date(Date.now() + 5_000))
    const broken = await toolGroupsReport(root)
    expect(broken).toMatchObject({ oxeYaml: 'invalid', effectiveFrom: 'last-valid' })
    // The page and enforcement agree: data stays off on both.
    expect(broken.groups.find(group => group.id === 'data')?.mode).toBe('off')
    expect(offGroupBlocking('oxespace_db_query', [root], name => enforcedToolModes(name).modes)).toBe('data')
  })
})

describe('replacing a project file atomically (FileSystemService.replaceFile)', () => {
  it('refuses, writing nothing, when the file changed or appeared since it was read', async () => {
    const { root, files } = project()
    const target = { workspaceId: 'A', rootPath: root, relativePath: 'oxe.yaml' }
    writeFileSync(join(root, 'oxe.yaml'), 'a: 1\n')
    const read = await files.readFile(target)
    // Another editor saves meanwhile.
    writeFileSync(join(root, 'oxe.yaml'), 'a: 2\n')
    utimesSync(join(root, 'oxe.yaml'), new Date(), new Date(read.mtimeMs + 5000))
    await expect(files.replaceFile({ ...target, content: 'a: 3\n', expectedMtimeMs: read.mtimeMs })).rejects.toThrow('project.file.changedMeanwhile')
    expect(readFileSync(join(root, 'oxe.yaml'), 'utf8')).toBe('a: 2\n')
    // A file expected to be missing that exists now is not replaced either.
    await expect(files.replaceFile({ ...target, content: 'a: 3\n', expectedMtimeMs: null })).rejects.toThrow('project.file.changedMeanwhile')
    expect(readdirSync(root).filter(name => name.endsWith('.tmp'))).toEqual([])
    // Unchanged since read: replaced.
    const fresh = await files.readFile(target)
    await files.replaceFile({ ...target, content: 'a: 4\n', expectedMtimeMs: fresh.mtimeMs })
    expect(readFileSync(join(root, 'oxe.yaml'), 'utf8')).toBe('a: 4\n')
  })

  it('stays inside the registered root', async () => {
    const { root, files } = project()
    await expect(files.replaceFile({ workspaceId: 'A', rootPath: root, relativePath: '../outside.yaml', content: 'x', expectedMtimeMs: null })).rejects.toThrow()
    await expect(files.replaceFile({ workspaceId: 'B', rootPath: root, relativePath: 'oxe.yaml', content: 'x', expectedMtimeMs: null })).rejects.toThrow()
  })
})

describe('the workspace .mcp.json offers a Code terminal\'s plan, not every tool (B7.2; homologation check-182)', () => {
  const enableableOf = (args: string[]) => args.includes('--enableable-groups') ? JSON.parse(args[args.indexOf('--enableable-groups') + 1]) as Record<string, string[]> : {}
  const loadedChars = (report: Awaited<ReturnType<typeof toolGroupsReport>>, ids: string[]) =>
    report.groups.filter(group => ids.includes(group.id)).reduce((sum, group) => sum + group.cost.claude.loaded.chars, 0)

  it('offers core and the Code terminal\'s tools, and the on-demand groups through oxespace_tools_enable', () => {
    const { root, db } = project()
    withInternalServer(db)
    new McpConfigSync(db).syncWorkspace('A')
    const args = internalArgs(root)
    expect(args[0]).toBe('/bin/oxespace-mcp.cjs')
    const allowed = allowedOf(args)!
    expect(allowed).toEqual([...MCP_TOOL_GROUPS.core, ...CODE_START_TOOLS, ...MCP_TOOL_GROUPS.preview, 'oxespace_tools_enable'])
    for (const group of ['factory', 'orchestration', 'data', 'docs', 'android', 'app'] as const) for (const tool of MCP_TOOL_GROUPS[group]) expect(allowed, tool).not.toContain(tool)
    expect(Object.keys(enableableOf(args)).sort()).toEqual(['android', 'app', 'code', 'data', 'factory', 'orchestration'])
  })

  it('starts an agent in a Code terminal, or one reading .mcp.json, within the 9,000-char budget, instructions included (T8)', async () => {
    const report = await toolGroupsReport(null)
    const [{ TOOL_REGISTRY }, { toolDefinitionChars }] = await Promise.all([import('../../electron/main/mcp-internal/tool-registry'), import('../../electron/main/mcp-internal/tool-cost')])
    // The bridge's initialize instructions are sent once per session too, so they count against the same budget.
    const instructions = /const INSTRUCTIONS = '([^'\n]*)'/.exec(readFileSync(join('resources', 'mcp-bridge', 'oxespace-mcp.cjs'), 'utf8'))?.[1] ?? ''
    expect(instructions.length).toBeGreaterThan(0)
    expect(instructions.length).toBeLessThanOrEqual(600)
    const start = toolDefinitionChars(TOOL_REGISTRY, projectMcpJsonPlan(projectToolModes(undefined)).tools) + instructions.length
    const everything = report.groups.reduce((sum, group) => sum + group.cost.claude.loaded.chars, 0)
    console.log(`[T8] Code agent / .mcp.json start: ${start} chars (tools + ${instructions.length} of instructions); every group: ${everything}; core + every Code tool was 16310`)
    expect(loadedChars(report, ['core'])).toBeLessThanOrEqual(9000)
    expect(start).toBeLessThanOrEqual(9000)
  })

  it('never offers a group the project turned off, and offers an always group from the start', () => {
    const { root, db } = project()
    withInternalServer(db)
    writeFileSync(join(root, 'oxe.yaml'), 'thread:\n  tools:\n    data: off\n    docs: always\n')
    new McpConfigSync(db).syncWorkspace('A')
    const args = internalArgs(root)
    for (const tool of MCP_TOOL_GROUPS.data) expect(allowedOf(args), tool).not.toContain(tool)
    expect(allowedOf(args)).toEqual(expect.arrayContaining([...MCP_TOOL_GROUPS.docs]))
    expect(Object.keys(enableableOf(args)).sort()).toEqual(['android', 'app', 'code', 'factory', 'orchestration'])
  })

  it('rewrites the plan when Settings › Tools changes a mode, replacing the flags it wrote before', async () => {
    const { root, db, files } = project()
    withInternalServer(db)
    new McpConfigSync(db).syncWorkspace('A')
    await setToolGroupMode(db, files, { rootPath: root, group: 'preview', mode: 'off' })
    let args = internalArgs(root)
    expect(allowedOf(args)).not.toContain('oxespace_open_web_preview')
    expect(enableableOf(args)).not.toHaveProperty('preview')
    expect(args.filter(arg => arg === '--allowed-tools')).toHaveLength(1)
    // The project-entry mark that lets the entry step aside in a pane with its own bridge, once.
    expect(args.filter(arg => arg === '--project-entry')).toHaveLength(1)
    await setToolGroupMode(db, files, { rootPath: root, group: 'preview', mode: 'always' })
    args = internalArgs(root)
    expect(allowedOf(args)).toContain('oxespace_open_web_preview')
    expect(args.filter(arg => arg === '--allowed-tools')).toHaveLength(1)
  })
})
