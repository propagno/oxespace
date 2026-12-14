import http from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db/index'
import { WorkspaceService } from '../../electron/main/services/workspace.service'
import { GitHubService } from '../../electron/main/services/github.service'
import { BackgroundManager } from '../../electron/main/services/background.service'
import { FileSystemService } from '../../electron/main/services/file-system.service'
import { createLocalRpcServer, type LocalRpcServer } from '../../electron/main/mcp-internal/local-rpc-server'
import { WebPreviewBus } from '../../electron/main/mcp-internal/web-preview-bus'
import { WorktreeEventBus } from '../../electron/main/mcp-internal/worktree-event-bus'
import { ExecutionRegistry } from '../../electron/main/services/execution-registry'
import { findTool } from '../../electron/main/mcp-internal/tool-registry'
import { summarizeOperations } from '../../electron/main/mcp-internal/operation-observer'
import { removeTempDir } from '../helpers/removeTempDir'


interface ServerCtx {
  server: LocalRpcServer
  port: number
  db: ReturnType<typeof openInMemoryDatabase>
  workspaceServ: WorkspaceService
  executions: ExecutionRegistry
}

const TOKEN = 'a'.repeat(64)

async function postRpc(port: number, headers: Record<string, string>, body: object): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body)
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/rpc',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), ...headers }
      },
      (res) => {
        let chunks = ''
        res.setEncoding('utf8')
        res.on('data', (c) => { chunks += c })
        res.on('end', () => {
          try { resolve({ status: res.statusCode ?? 0, json: JSON.parse(chunks) }) } catch { resolve({ status: res.statusCode ?? 0, json: chunks }) }
        })
      }
    )
    req.on('error', reject)
    req.write(payload)
    req.end()
  })
}

async function start(delegation?: { create: (...args: unknown[]) => Promise<unknown> }, toolOutputRoot?: string): Promise<ServerCtx> {
  const db = openInMemoryDatabase()
  const workspaceServ = new WorkspaceService(db)
  const executions = new ExecutionRegistry()
  const server = createLocalRpcServer({
    toolOutputRoot, db,
    documentation: async () => ({ preview: { run: async () => ({ title: 'RPC preview fixture' }) } }) as never,
    executions, delegation: (delegation ?? {}) as never, delegationAgents: () => [{ agentProfileId: 'codex' }],
    workspaceServ,
    github: new GitHubService(db),
    background: new BackgroundManager(db, { emitOutput: () => undefined, emitUpdate: () => undefined }),
    fileSystem: new FileSystemService(),
    webPreview: new WebPreviewBus(),
    worktree: new WorktreeEventBus()
  })
  server.setToken(TOKEN)
  const { port } = await server.start(0)
  return { server, port, db, workspaceServ, executions }
}

describe('Internal MCP local RPC server', () => {
  let ctx: ServerCtx
  beforeEach(async () => { ctx = await start() })
  afterEach(async () => { await ctx.server.stop(); ctx.db.close() })

  test('a Thread execution can call delegation through the authenticated local RPC', async () => {
    await ctx.server.stop(); ctx.db.close()
    const create = vi.fn(async () => ({ id: 'delegated-thread-task' }))
    ctx = await start({ create })
    const env = ctx.executions.register({ owner: { kind: 'thread', id: 'origin-thread' }, workspaceId: 'workspace', cwd: process.cwd() })
    const headers = { Authorization: `Bearer ${TOKEN}`, 'x-oxe-workspace-id': 'workspace',
      'x-oxe-execution-id': env.OXESPACE_EXECUTION_ID, 'x-oxe-execution-token': env.OXESPACE_EXECUTION_TOKEN }
    const body = { jsonrpc: '2.0', id: 42, method: 'tools/call', params: { name: 'oxespace_delegate_task', arguments: {
      key: 'once', agentProfileId: 'codex', objective: 'Implement card', handoff: 'Use project context', acceptance: 'Tests pass',
      branchIntent: { strategy: 'create', name: 'feature/CARD-142' }, surface: 'thread'
    } } }
    const allowed = await postRpc(ctx.port, headers, body)
    expect(allowed.status).toBe(200)
    expect(JSON.stringify(allowed.json)).toContain('delegated-thread-task')
    expect(create).toHaveBeenCalledOnce()
    expect(create.mock.calls[0][0]).toMatchObject({ owner: { kind: 'thread', id: 'origin-thread' }, workspaceId: 'workspace' })
    await postRpc(ctx.port, { ...headers, 'x-oxe-execution-token': 'wrong' }, body)
    expect(create).toHaveBeenCalledOnce()
    ctx.executions.endOwner({ kind: 'thread', id: 'origin-thread' })
    await postRpc(ctx.port, headers, body)
    expect(create).toHaveBeenCalledOnce()
  })

  test('a read-only execution can resume its own large result but cannot cancel or replay a revoked read', async () => {
    await ctx.server.stop(); ctx.db.close()
    const root = mkdtempSync(join(tmpdir(), 'oxe-strict-read-'))
    ctx = await start(undefined, root)
    const env = ctx.executions.register({ owner: { kind: 'thread', id: 'reader' }, workspaceId: 'workspace', cwd: process.cwd(), access: 'read-only' })
    const headers = { Authorization: `Bearer ${TOKEN}`, 'x-oxe-workspace-id': 'workspace',
      'x-oxe-execution-id': env.OXESPACE_EXECUTION_ID, 'x-oxe-execution-token': env.OXESPACE_EXECUTION_TOKEN }
    const recovery = 'oxespace_operation_read'
    const call = async (name: string, args: object, deadlineAt?: number) => (await postRpc(ctx.port, headers, {
      jsonrpc: '2.0', id: 81, method: 'tools/call', deadlineAt, params: { name, arguments: args, recovery }
    })).json as { result: { isError?: boolean; structuredContent: { operationId: string; data: {
      recovery: string; result: { text: string; nextOffset: number | null }; code?: string
    } } } }
    const source = 'oxespace_list_workspaces'
    const text = 'verde🌵'.repeat(17000)
    const spy = vi.spyOn(findTool(source)!, 'handler').mockResolvedValue({ content: [{ type: 'text', text }] })
    try {
      const expired = await call(source, {}, Date.now() - 100)
      expect(expired.result.structuredContent.data.code).toBe('timeout')
      expect(spy).not.toHaveBeenCalled()
      const response = (await call(source, {})).result.structuredContent
      expect(response.data.recovery).toContain(recovery)
      const operationId = response.operationId
      for (const name of [recovery, 'oxespace_operations']) {
        expect((await call(name, { action: 'cancel', operationId })).result.isError).toBe(true)
      }
      expect((await call(recovery, { action: 'result', operationId, pageBytes: 30001 })).result.isError).toBe(true)
      let offset: number | null = 0
      let full = ''
      for (let page = 0; offset !== null && page < 10; page++) {
        const part: { text: string; nextOffset: number | null } = (await call(recovery,
          { action: 'result', operationId, offset, pageBytes: 30000 })).result.structuredContent.data.result
        full += part.text
        offset = part.nextOffset
      }
      expect(offset).toBeNull()
      expect(full === text).toBe(true)
      ctx.executions.endOwner({ kind: 'thread', id: 'reader' })
      expect((await call(recovery, { action: 'result', operationId })).result.isError).toBe(true)
    } finally { spy.mockRestore(); removeTempDir(root) }
  })

  test('admission telemetry counts errors outside the execution window without logging input', async () => {
    const headers = { Authorization: `Bearer ${TOKEN}` }
    for (const params of [{}, { name: 'not_registered', arguments: { payload: 'marker' } }]) {
      await postRpc(ctx.port, headers, { jsonrpc: '2.0', id: 89, method: 'tools/call', params })
    }
    const stats = summarizeOperations(ctx.db)
    expect(stats).toMatchObject({ calls: 0, admission: { attempts: 2, malformed: 1, unknownTool: 1 } })
    expect(JSON.stringify(stats)).not.toContain('marker')
  })

  test('a long tool result keeps its beginning and end, and the full text in a file', async () => {
    await ctx.server.stop(); ctx.db.close()
    const root = mkdtempSync(join(tmpdir(), 'oxe-tool-output-'))
    const blob = `START${'x'.repeat(200_000)}END`
    ctx = await start({ create: async () => ({ id: 'long-result', blob }) }, root)
    const env = ctx.executions.register({ owner: { kind: 'thread', id: 'origin-thread' }, workspaceId: 'workspace', cwd: process.cwd() })
    const headers = { Authorization: `Bearer ${TOKEN}`, 'x-oxe-workspace-id': 'workspace',
      'x-oxe-execution-id': env.OXESPACE_EXECUTION_ID, 'x-oxe-execution-token': env.OXESPACE_EXECUTION_TOKEN }
    const { json } = await postRpc(ctx.port, headers, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'oxespace_delegate_task', arguments: {
      key: 'long', agentProfileId: 'codex', objective: 'Implement card', handoff: 'Use project context', acceptance: 'Tests pass',
      branchIntent: { strategy: 'create', name: 'feature/long' }, surface: 'thread'
    } } })
    const text = (json as { result: { content: Array<{ text: string }> } }).result.content[0].text
    expect(text.length).toBeLessThan(33_000)
    expect(text).toContain('START')
    expect(text).toMatch(/END/)
    const { operationId } = JSON.parse(text)
    expect(text).not.toContain('.txt')
    const page = async (offset: number) => {
      const res = await postRpc(ctx.port, headers, { jsonrpc: '2.0', id: 8, method: 'tools/call',
        params: { name: 'oxespace_operations', arguments: { action: 'result', operationId, offset } } })
      return (res.json as { result: { structuredContent: { data: { result: { text: string; nextOffset: number } } } } }).result.structuredContent.data.result
    }
    const other = ctx.executions.register({ owner: { kind: 'thread', id: 'other-thread' }, workspaceId: 'workspace', cwd: process.cwd() })
    const foreign = await postRpc(ctx.port, { ...headers, 'x-oxe-execution-id': other.OXESPACE_EXECUTION_ID,
      'x-oxe-execution-token': other.OXESPACE_EXECUTION_TOKEN }, { jsonrpc: '2.0', id: 9, method: 'tools/call',
      params: { name: 'oxespace_operations', arguments: { action: 'result', operationId } } })
    expect(foreign.json).toMatchObject({ result: { isError: true, structuredContent: { data: { code: 'not-found' } } } })
    const first = await page(0)
    expect(first.text).toContain('START')
    expect(first.nextOffset).toBe(Buffer.byteLength(first.text))
    expect((await page(first.nextOffset)).text).toMatch(/^x+$/)
    removeTempDir(root)
  })

  test('retrieval tools resolve a Thread to its checkout instead of refusing it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oxe-quality-thread-'))
    execFileSync('git', ['init', '-q'], { cwd: root })
    // The term is only in the content, so evidence for it proves the file was read.
    writeFileSync(join(root, 'notes.txt'), 'orchestrator\n')
    const env = ctx.executions.register({ owner: { kind: 'thread', id: 'reader-thread' }, workspaceId: 'thread:project', cwd: root })
    const headers = { Authorization: `Bearer ${TOKEN}`, 'x-oxe-workspace-id': 'thread:project',
      'x-oxe-execution-id': env.OXESPACE_EXECUTION_ID, 'x-oxe-execution-token': env.OXESPACE_EXECUTION_TOKEN }
    const call = async (name: string) => {
      const { json } = await postRpc(ctx.port, headers, { jsonrpc: '2.0', id: 90, method: 'tools/call', params: { name, arguments: { acceptanceCriteria: ['orchestrator'] } } })
      return (json as { result: { isError?: boolean; content: Array<{ text: string }> } }).result
    }
    // The quality check resolves the Thread to its project scope and reads its checkout without a Code workspace.
    const quality = await call('oxespace_quality_check')
    expect(quality.content[0].text).not.toMatch(/requires a Code workspace|could not be verified/)
    expect(quality.content[0].text).toContain('outcome=validation')
    expect(quality.content[0].text).toContain('Acceptance evidence: 1/1')
    // A Thread whose execution cannot be verified is still refused.
    const { json } = await postRpc(ctx.port, { ...headers, 'x-oxe-execution-token': 'wrong' }, { jsonrpc: '2.0', id: 91, method: 'tools/call', params: { name: 'oxespace_quality_check', arguments: {} } })
    expect(JSON.stringify(json)).toMatch(/could not be verified/)
    removeTempDir(root)
  })

  test('passes the documentation runtime through RPC to preview interaction', async () => {
    const ws = ctx.workspaceServ.create({ rootPath: process.cwd(), layout: '1x1', autoStart: false })
    const env = ctx.executions.register({ paneId: ws.panes[0].id, workspaceId: ws.id, cwd: process.cwd() })
    const reply = await postRpc(ctx.port, {
      Authorization: `Bearer ${TOKEN}`, 'x-oxe-workspace-id': ws.id,
      'x-oxe-execution-id': env.OXESPACE_EXECUTION_ID, 'x-oxe-execution-token': env.OXESPACE_EXECUTION_TOKEN
    }, { jsonrpc: '2.0', id: 50, method: 'tools/call', params: { name: 'oxespace_preview_interact', arguments: { action: 'inspect' } } })
    expect(JSON.stringify(reply.json)).toContain('RPC preview fixture')
    expect(JSON.stringify(reply.json)).not.toContain('Documentation service unavailable')
  })

  test('delegation RPC requires live execution credentials and never falls back to active workspace', async () => {
    const env = ctx.executions.register({ paneId: 'pane', workspaceId: 'workspace', cwd: process.cwd() })
    const headers = { Authorization: `Bearer ${TOKEN}`, 'x-oxe-workspace-id': 'workspace',
      'x-oxe-execution-id': env.OXESPACE_EXECUTION_ID, 'x-oxe-execution-token': env.OXESPACE_EXECUTION_TOKEN }
    const body = { jsonrpc: '2.0', id: 42, method: 'tools/call', params: { name: 'oxespace_list_agents', arguments: {} } }
    const valid = await postRpc(ctx.port, headers, body)
    expect(JSON.stringify(valid.json)).toContain('agentProfileId')
    for (const invalid of [{ ...headers, 'x-oxe-workspace-id': '' }, { ...headers, 'x-oxe-workspace-id': 'other' }, { ...headers, 'x-oxe-execution-token': 'wrong' }]) {
      const reply = await postRpc(ctx.port, invalid, body)
      expect(JSON.stringify(reply.json)).toContain('requires a live OXESpace terminal')
      expect(JSON.stringify(reply.json)).not.toContain('agentProfileId')
    }
    ctx.executions.end('pane')
    expect(JSON.stringify((await postRpc(ctx.port, headers, body)).json)).toContain('requires a live OXESpace terminal')
  })

  test('rejects requests without a bearer token', async () => {
    const { status, json } = await postRpc(ctx.port, {}, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(status).toBe(401)
    expect((json as { ok: boolean }).ok).toBe(false)
  })

  test('rejects requests with the wrong token', async () => {
    const { status } = await postRpc(ctx.port, { Authorization: 'Bearer wrong' }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(status).toBe(401)
  })

  test('a workspace-bound external bridge discovers only consent-eligible reads', async () => {
    const { json } = await postRpc(ctx.port, {
      Authorization: `Bearer ${TOKEN}`, 'x-oxe-workspace-id': 'example',
      'x-oxe-client-nonce': '12345678-1234-1234-1234-123456789abc'
    }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const names = (json as { result: { tools: { name: string }[] } }).result.tools.map(t => t.name)
    expect(names).toContain('oxespace_list_workspaces')
    expect(names).not.toContain('oxespace_run_script')
    expect(names).not.toContain('oxespace_delegate_task')
  })

  test('returns the tool catalogue on tools/list', async () => {
    const { status, json } = await postRpc(ctx.port, { Authorization: `Bearer ${TOKEN}` }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(status).toBe(200)
    const env = json as { jsonrpc: string; id: number; result: { tools: Array<{ name: string }> } }
    expect(env.jsonrpc).toBe('2.0')
    const names = env.result.tools.map((t) => t.name)
    expect(names).toContain('oxespace_list_workspaces')
    expect(names).toContain('oxespace_list_worktrees')
    expect(names).toContain('oxespace_open_web_preview')
    expect(names).toContain('oxespace_get_job_output')
  })

  test('returns -32601 for unknown methods', async () => {
    const { json } = await postRpc(ctx.port, { Authorization: `Bearer ${TOKEN}` }, { jsonrpc: '2.0', id: 42, method: 'bogus/method' })
    const env = json as { error: { code: number } }
    expect(env.error.code).toBe(-32601)
  })

  test('workspace-scoped tool without header returns actionable isError when no active workspace', async () => {
    const { json } = await postRpc(
      ctx.port,
      { Authorization: `Bearer ${TOKEN}` },
      { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'oxespace_list_worktrees', arguments: {} } }
    )
    const env = json as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(env.result.isError).toBe(true)
    expect(env.result.content[0].text).toMatch(/oxespace_list_workspaces|active workspace/i)
  })

  test('workspace-scoped tool without header refuses to infer the active workspace', async () => {
    const workspace = ctx.workspaceServ.create({ rootPath: process.cwd(), name: 'rpc-fallback' })
    ctx.workspaceServ.setActive(workspace.id)

    const { status, json } = await postRpc(
      ctx.port,
      { Authorization: `Bearer ${TOKEN}` },
      { jsonrpc: '2.0', id: 71, method: 'tools/call', params: { name: 'oxespace_list_panes', arguments: {} } }
    )
    expect(status).toBe(200)
    const env = json as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(env.result.isError).toBe(true)
    expect(env.result.content[0].text).not.toContain(workspace.id)
  })

  test('stale workspace header never falls back to the active workspace', async () => {
    const workspace = ctx.workspaceServ.create({ rootPath: process.cwd(), name: 'rpc-stale' })
    ctx.workspaceServ.setActive(workspace.id)

    const { status, json } = await postRpc(
      ctx.port,
      {
        Authorization: `Bearer ${TOKEN}`,
        'X-OXE-Workspace-Id': '00000000-0000-0000-0000-000000000000'
      },
      { jsonrpc: '2.0', id: 72, method: 'tools/call', params: { name: 'oxespace_list_panes', arguments: {} } }
    )
    expect(status).toBe(200)
    const env = json as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(env.result.isError).toBe(true)
    expect(env.result.content[0].text).not.toContain(workspace.id)
  })

  test('returns -32001 for an unknown tool', async () => {
    const { json } = await postRpc(
      ctx.port,
      { Authorization: `Bearer ${TOKEN}` },
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'oxespace_does_not_exist', arguments: {} } }
    )
    const env = json as { error: { code: number } }
    expect(env.error.code).toBe(-32001)
  })

  test('list_workspaces requires an authorized caller', async () => {
    const { json } = await postRpc(
      ctx.port,
      { Authorization: `Bearer ${TOKEN}` },
      { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'oxespace_list_workspaces', arguments: {} } }
    )
    const env = json as { result: { content: Array<{ text: string }> } }
    expect(env.result).toMatchObject({ isError: true })
  })
})
