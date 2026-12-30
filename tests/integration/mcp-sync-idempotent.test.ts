import { mkdtempSync, mkdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { McpConfigSync } from '../../electron/main/services/mcp-sync.service'
import { McpManager } from '../../electron/main/services/mcp.service'
import { WorkspaceService } from '../../electron/main/services/workspace.service'
import { removeTempDir } from '../helpers/removeTempDir'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async original => {
  const os = await original<typeof import('node:os')>()
  return { ...os, homedir: () => home.dir || os.homedir() }
})

beforeEach(() => { home.dir = mkdtempSync(join(tmpdir(), 'oxe-sync-')) })
afterEach(() => { removeTempDir(home.dir); home.dir = '' })

function bridge(port: string) {
  return { transport: 'stdio' as const, command: 'node', args: ['bridge.cjs'],
    env: { OXESPACE_MCP_PORT: port, OXESPACE_MCP_TOKEN: 'fixture-private' } }
}

test('repeated sync leaves identical files alone but still repairs ignores, approvals and ownership', () => {
  const db = openInMemoryDatabase()
  try {
    const rootPath = join(home.dir, 'project')
    mkdirSync(rootPath)
    const workspace = new WorkspaceService(db).create({ rootPath, layoutPreset: 1 })
    const config = join(rootPath, '.mcp.json')
    const state = join(rootPath, '.oxespace', 'mcp-managed.json')
    const ignore = join(rootPath, '.oxespace', '.gitignore')
    const approvals = join(home.dir, '.claude.json')
    const sync = new McpConfigSync(db)
    new McpManager(db).create({ workspaceId: null, name: 'docs', transport: 'stdio', enabled: true,
      trusted: true, config: { transport: 'stdio', command: 'node', args: ['docs.cjs'], env: {} } })
    const stamp = new Date('2020-01-01T00:00:00Z')
    for (const path of [config, state]) utimesSync(path, stamp, stamp)
    unlinkSync(ignore)
    writeFileSync(approvals, '{"projects":{}}')
    sync.syncAll()
    expect(sync.syncWorkspace(workspace.id)).toBe(config)
    expect(readFileSync(ignore, 'utf8')).toContain('*')
    expect(readFileSync(approvals, 'utf8')).toContain('"docs"')
    for (const path of [config, state]) expect(statSync(path).mtimeMs).toBe(stamp.getTime())
    for (const invalid of [null, '{', '{"names":[42],"updatedAtMs":7}', '{"names":["docs"],"updatedAtMs":0}']) {
      if (invalid === null) unlinkSync(state)
      else writeFileSync(state, invalid)
      sync.syncAll()
      expect(JSON.parse(readFileSync(state, 'utf8')).names).toEqual(['docs'])
      expect(JSON.parse(readFileSync(state, 'utf8')).updatedAtMs).toBeGreaterThan(0)
      expect(statSync(config).mtimeMs).toBe(stamp.getTime())
    }
  } finally { db.close() }
})

test('reconciles live port, manual edits and revoked trust on every pass', () => {
  const db = openInMemoryDatabase()
  try {
    const rootPath = join(home.dir, 'project')
    mkdirSync(rootPath)
    new WorkspaceService(db).create({ rootPath, layoutPreset: 1 })
    const manager = new McpManager(db)
    const server = manager.create({ workspaceId: null, name: 'oxespace', transport: 'stdio',
      enabled: true, trusted: true, config: bridge('1234') })
    const path = join(rootPath, '.mcp.json')
    const sync = new McpConfigSync(db)
    sync.syncAll()
    const original = readFileSync(path, 'utf8')
    expect(original).not.toContain('fixture-private')
    expect(original).toContain('1234')
    const manual = { command: 'local' }
    writeFileSync(path, JSON.stringify({ custom: true, mcpServers: { manual } }))
    sync.syncAll()
    expect(readFileSync(path, 'utf8')).toContain('1234')
    manager.update({ id: server.id, config: bridge('4567'), trusted: true })
    const current = readFileSync(path, 'utf8')
    expect(current).toContain('4567')
    expect(current).not.toContain('fixture-private')
    expect(JSON.parse(current).mcpServers.manual).toEqual(manual)
    expect(() => manager.update({ id: server.id, trusted: false })).toThrow('Sensitive environment')
    manager.update({ id: server.id, trusted: false,
      config: { transport: 'stdio', command: 'node', args: ['bridge.cjs'], env: {} } })
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ custom: true, mcpServers: { manual } })
  } finally { db.close() }
})
