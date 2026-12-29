import { describe, expect, test } from 'vitest'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openInMemoryDatabase } from '../../electron/main/db/index'
import { McpManager } from '../../electron/main/services/mcp.service'
import { WorkspaceService } from '../../electron/main/services/workspace.service'
import { removeTempDir } from '../helpers/removeTempDir'

// A test that starts a process (on Windows, the PATH and PATHEXT lookup of the command) can pass the
// default 5 s on a loaded CI runner (OXE-171); only these tests get the longer limit.
const SPAWN_TIMEOUT_MS = 20_000

describe('McpManager trust gates', () => {
  test('internal MCP credentials are inherited, never written into tracked project config', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'oxe-mcp-secret-'))
    const db = openInMemoryDatabase()
    try {
      new WorkspaceService(db).create({ rootPath, layoutPreset: 1 })
      const manager = new McpManager(db)
      manager.create({ workspaceId: null, name: 'oxespace', transport: 'stdio', enabled: true, trusted: true,
        config: { transport: 'stdio', command: 'node', args: ['bridge.cjs'], env: {
          OXESPACE_MCP_TOKEN: 'fixture-machine-secret', OXESPACE_EXECUTION_TOKEN: 'fixture-execution-secret', OXESPACE_MCP_PORT: '1234'
        } } })
      const config = await readFile(join(rootPath, '.mcp.json'), 'utf8')
      expect(config).not.toContain('fixture-machine-secret')
      expect(config).not.toContain('fixture-execution-secret')
      expect(config).toContain('1234')
    } finally { db.close(); removeTempDir(rootPath) }
  })
  test('does not start untrusted servers', async () => {
    const db = openInMemoryDatabase()
    const manager = new McpManager(db)
    const server = manager.create({
      workspaceId: null,
      name: 'test',
      transport: 'stdio',
      config: { transport: 'stdio', command: 'node', args: ['server.js'], env: {} },
      enabled: true
    })

    await expect(manager.start(server.id)).rejects.toThrow('not trusted')
    db.close()
  })

  test('does not materialize or pre-approve untrusted servers for external CLIs', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'oxespace-mcp-trust-'))
    const db = openInMemoryDatabase()
    try {
      const workspace = new WorkspaceService(db).create({ rootPath, layoutPreset: 1 })
      const manager = new McpManager(db)
      manager.create({
        workspaceId: workspace.id,
        name: 'untrusted-test',
        transport: 'stdio',
        config: { transport: 'stdio', command: 'node', args: ['server.js'], env: {} },
        enabled: true,
        trusted: false
      })

      const doc = JSON.parse(await readFile(join(rootPath, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> }
      expect(doc.mcpServers['untrusted-test']).toBeUndefined()
    } finally {
      db.close()
      removeTempDir(rootPath)
    }
  })

  test('blocks sensitive env on untrusted servers', () => {
    const db = openInMemoryDatabase()
    const manager = new McpManager(db)

    expect(() => manager.create({
      workspaceId: null,
      name: 'secrets',
      transport: 'stdio',
      config: { transport: 'stdio', command: 'node', args: ['server.js'], env: { GITHUB_TOKEN: 'secret' } },
      enabled: true
    })).toThrow('Sensitive environment blocked')

    db.close()
  })

  test('reports spawn failures as controlled MCP health errors', async () => {
    const db = openInMemoryDatabase()
    const health: Array<{ status: string; message: string | null }> = []
    const manager = new McpManager(db, {
      emitHealth: (event) => health.push({ status: event.status, message: event.message })
    })
    const server = manager.create({
      workspaceId: null,
      name: 'missing',
      transport: 'stdio',
      config: { transport: 'stdio', command: 'definitely-missing-mcp-command', args: [], env: {} },
      enabled: true,
      trusted: true
    })

    await expect(manager.start(server.id)).rejects.toThrow('Executable "definitely-missing-mcp-command" not found')
    expect(health.some((event) => event.status === 'unhealthy' && event.message?.includes('not found'))).toBe(true)

    db.close()
  }, SPAWN_TIMEOUT_MS)

  test.each([false, true])('a health check joins only the current live stdio refresh, never a tool call (invalidated=%s)', async invalidated => {
    const dir = await mkdtemp(join(tmpdir(), 'oxe-mcp-list-'))
    const db = openInMemoryDatabase()
    const manager = new McpManager(db)
    try {
      const script = join(dir, 'server.cjs')
      await writeFile(script, [
        "const send = msg => process.stdout.write(JSON.stringify({ jsonrpc:'2.0', ...msg })+'\\n')",
        "let lists=0, calls=0, held=[]",
        "const list = id => send({id, result:{ tools:[{name:'echo', description:'Echo', inputSchema:{}}] }})",
        "require('node:readline').createInterface({input:process.stdin}).on('line', line=>{",
        " const {id,method,params}=JSON.parse(line)",
        " if(method==='initialize') send({id,result:{protocolVersion:'2025-06-18'}})",
        " if(method==='tools/list') { if(++lists===2) held.push(id); else list(id) }",
        " if(method==='tools/call'){",
        "  if(++calls===1 || params.arguments.invalidate) send({method:'notifications/tools/list_changed'})",
        "  if(params.arguments.release) held.splice(0).forEach(list)",
        "  send({id,result:{content:[{type:'text',text:lists+'/'+calls}]}})",
        " }",
        "})"
      ].join('\n'))
      const server = manager.create({ workspaceId: null, name: 'catalog', transport: 'stdio', config: {
        transport: 'stdio', command: process.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: '1' }
      }, enabled: true, trusted: true })
      const call = (release = false, invalidate = false) => manager.callTool({ serverId: server.id, toolName: 'echo', arguments: { release, invalidate } })
      await manager.start(server.id)
      await call()
      if (invalidated) await call(false, true)
      const check = manager.test(server.id)
      // An independent call releases the pending refresh. The probe has
      // already entered connect() before its request is delivered on stdin.
      const released = await call(true)
      await expect(check).resolves.toMatchObject({ health: 'healthy', tools: [{ name: 'echo' }] })
      expect(released).toMatchObject({ content: [{ text: invalidated ? '3/3' : '2/2' }] })
      if (!invalidated) {
        await manager.test(server.id)
        expect(await call()).toMatchObject({ content: [{ text: '3/3' }] })
      }
    } finally {
      manager.stopAll()
      db.close()
      removeTempDir(dir)
    }
  }, SPAWN_TIMEOUT_MS)

  test('a test lists the tools, lets the server go and is remembered on the row', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oxe-mcp-test-'))
    const db = openInMemoryDatabase()
    try {
      const script = join(dir, 'server.cjs')
      await writeFile(script, [
        "process.stdin.setEncoding('utf8'); let buf = ''",
        "process.stdin.on('data', c => { buf += c; let i; while ((i = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1)",
        "  if (m.method === 'initialize') reply(m.id, { protocolVersion: '2025-06-18' })",
        "  if (m.method === 'tools/list' && !m.params.cursor) reply(m.id, { tools: [{ name: 'echo', description: 'Echo', inputSchema: {} }], nextCursor: 'second' })",
        "  if (m.method === 'tools/list' && m.params.cursor === 'second') reply(m.id, { tools: [{ name: 'read', description: changed ? 'New behavior' : 'Read', inputSchema: {} }] })",
        "  if (m.method === 'tools/call') { reply(m.id, { content: [] }); changed = true; process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }) + '\\n') } } })",
        "let changed = false",
        "function reply(id, result) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n') }"
      ].join('\n'))
      const manager = new McpManager(db)
      const untrusted = manager.create({ workspaceId: null, name: 'u', transport: 'stdio', config: { transport: 'stdio', command: process.execPath, args: [script], env: {} }, enabled: true })
      await expect(manager.test(untrusted.id)).resolves.toMatchObject({ health: 'unhealthy', healthMessage: expect.stringContaining('Not trusted') })

      const server = manager.create({ workspaceId: null, name: 'echo', transport: 'stdio', config: { transport: 'stdio', command: process.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: '1' } }, enabled: true, trusted: true })
      const tested = await manager.test(server.id)
      expect(tested).toMatchObject({ health: 'healthy', tools: [{ name: 'echo' }, { name: 'read' }] })
      expect(tested.testedAtMs).toEqual(expect.any(Number))
      // OXESpace does not keep a copy running beside the agent's.
      expect(manager.list(null).find(row => row.id === server.id)).toMatchObject({ health: 'healthy', tools: [{ name: 'echo' }, { name: 'read' }] })
      expect((manager as unknown as { runtimes: Map<string, unknown> }).runtimes.size).toBe(0)
      // Relisting must validate the *complete* snapshot against the existing pin.
      // A changed binding on the second page must not become silently trusted.
      try {
        await manager.callTool({ serverId: server.id, toolName: 'echo', arguments: {} })
        await expect.poll(() => manager.get(server.id)?.guard?.quarantine?.changed, { timeout: 5000 }).toEqual(['read'])
        expect(manager.get(server.id)?.trusted).toBe(false)
      } finally { manager.stopRuntime(server.id) }
    } finally { db.close(); removeTempDir(dir) }
  }, SPAWN_TIMEOUT_MS)
})

describe('McpManager under a policy', () => {
  // Roadmap C1 exit, at the level where it can run: e2e replaces the native services, so MCP sync never runs there.
  test('a server the policy blocks is never written for the agents, nor kept when added by hand, across a restart', async () => {
    const { McpConfigSync } = await import('../../electron/main/services/mcp-sync.service')
    const { PolicyStore } = await import('../../electron/main/services/policy/policy-store')
    const { setPolicyStore } = await import('../../electron/main/services/policy')
    const rootPath = await mkdtemp(join(tmpdir(), 'oxe-mcp-policy-'))
    const userData = await mkdtemp(join(tmpdir(), 'oxe-mcp-policy-user-'))
    const db = openInMemoryDatabase()
    try {
      await writeFile(join(userData, 'policy.json'), JSON.stringify({ rules: [{ effect: 'deny', action: 'integration.use', resource: 'mcp:slack*' }] }))
      setPolicyStore(new PolicyStore({ userData, managed: join(userData, 'no-managed.json') }))
      const workspace = new WorkspaceService(db).create({ rootPath, layoutPreset: 1 })
      await writeFile(join(rootPath, '.mcp.json'), JSON.stringify({ mcpServers: { 'slack-by-hand': { command: 'x' }, 'notes-by-hand': { command: 'y' } } }))
      const manager = new McpManager(db)
      for (const name of ['slack', 'github']) manager.create({ workspaceId: workspace.id, name, transport: 'stdio', enabled: true, trusted: true, config: { transport: 'stdio', command: 'node', args: ['server.js'], env: {} } })
      new McpConfigSync(db).syncWorkspace(workspace.id)
      const doc = JSON.parse(await readFile(join(rootPath, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> }
      expect(Object.keys(doc.mcpServers).sort()).toEqual(['github', 'notes-by-hand'])
      // A restart: a new policy reader and a new sync, after someone put the blocked server back by hand.
      await writeFile(join(rootPath, '.mcp.json'), JSON.stringify({ mcpServers: { ...doc.mcpServers, 'slack-by-hand': { command: 'x' } } }))
      setPolicyStore(new PolicyStore({ userData, managed: join(userData, 'no-managed.json') }))
      new McpConfigSync(db).syncAll()
      const after = JSON.parse(await readFile(join(rootPath, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> }
      expect(Object.keys(after.mcpServers).sort()).toEqual(['github', 'notes-by-hand'])
    } finally {
      setPolicyStore(null)
      db.close()
      removeTempDir(rootPath); removeTempDir(userData)
    }
  })
})
