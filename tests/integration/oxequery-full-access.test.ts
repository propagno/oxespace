import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createServer } from 'node:net'
import { removeTempDir } from '../helpers/removeTempDir'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { ExecutionRegistry } from '../../electron/main/services/execution-registry'
import { OxeQueryService, type OxeQueryServiceOptions } from '../../electron/main/services/oxequery/service'
import { AuditLog } from '../../electron/main/services/oxequery/audit-log'
import { OXEQUERY_TOOLS } from '../../electron/main/mcp-internal/oxequery-tools'
import type { ToolContext } from '../../electron/main/mcp-internal/tool-registry'
import type { WorkspaceAccessLevel } from '../../shared/access-ceiling'
import type { ConversationThread } from '../../shared/types/thread'
import type { ApprovalDecision } from '../../electron/main/services/agent-actions/approval-broker'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const release of cleanup.splice(0).reverse()) await release() })

function fixture(worker?: OxeQueryServiceOptions['worker'], port = 1, password = randomUUID()) {
  const db = openInMemoryDatabase()
  const ask = vi.fn(async (): Promise<ApprovalDecision> => 'deny')
  const dispatch = vi.fn(async () => ({ columns: [{ name: 'n' }], rows: [[1]], truncated: false, durationMs: 1 }) as never)
  const service = new OxeQueryService({
    db, emit: () => {}, approvalPrompter: { ask },
    cipher: { available: () => true, encrypt: value => Buffer.from(value), decrypt: value => value.toString() },
    worker: worker ?? { call: dispatch, close: async () => {} }
  })
  const broker = vi.spyOn(service.approvals, 'require')
  const executions = new ExecutionRegistry()
  const thread = { id: 'a', rootPath: process.cwd(), workspaceId: 'thread:project', access: 'full-access',
    mode: 'default', nativeSessionId: 'session-a', provider: 'codex', accountId: 'test-a' } as ConversationThread
  const workspace = { rootPath: thread.rootPath, accessCeiling: 'full-access' as WorkspaceAccessLevel }
  const owner = { kind: 'thread' as const, id: thread.id }
  const register = (access?: WorkspaceAccessLevel) => executions.register({ owner, workspaceId: thread.workspaceId, cwd: thread.rootPath, access })
  const env = register('full-access')
  const ctx = {
    workspaceServ: { list: () => [workspace] }, executions, oxeQuery: () => service.agent,
    threads: Promise.resolve({ readThread: () => thread, permissionRules: () => [] }),
    workspaceId: thread.workspaceId, executionId: env.OXESPACE_EXECUTION_ID, executionToken: env.OXESPACE_EXECUTION_TOKEN
  } as unknown as ToolContext
  cleanup.push(async () => {
    executions.endOwner(owner)
    service.approvals.dispose()
    await service.dispose()
    db.close()
  })
  const connection = service.connections.save({ name: 'disposable', engine: 'postgres', host: '127.0.0.1', port, database: 'postgres',
    username: 'fixture', password, environment: 'local', agentAccess: 'write', readOnly: false, maxRows: 2 })
  const query = { connection: connection.id, sql: 'SELECT 1 AS n' }
  async function invoke(tool = 'query', args: Record<string, unknown> = query) {
    const entry = OXEQUERY_TOOLS.find(item => item.descriptor.name === 'oxespace_db_' + tool)!
    const result = await entry.handler(args, ctx)
    return JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>
  }
  return { service, db, audit: new AuditLog(db), connection, ctx, thread, workspace, register, broker, ask, dispatch, invoke, query }
}

describe('Query authority at the MCP boundary', () => {
  it('automates only the authenticated call and keeps the forced read role, cap and audit', async () => {
    const h = fixture()
    expect(await h.invoke()).toMatchObject({ rows: [[1]], untrusted: true })
    expect(h.dispatch).toHaveBeenCalledWith('sql.run', expect.objectContaining({ role: 'agent', readOnly: true }), expect.objectContaining({ maxRows: 2, confirmed: false }))
    expect(h.audit.list()[0]).toMatchObject({ actor: 'thread:a', decision: 'auto', outcome: 'ok' })
    expect(h.broker).not.toHaveBeenCalled()
    expect(h.ask).not.toHaveBeenCalled()
    expect(h.service.agent.hasPending(h.connection.id)).toBe(false)
  })

  it('keeps a broker denial even if the workspace later permits automatic execution', async () => {
    const h = fixture()
    h.workspace.accessCeiling = 'workspace-write'
    expect(await h.invoke('query', { ...h.query, confirmed: true, fullAccess: true, sessionAccess: 'full-access' })).toMatchObject({ code: 'denied' })
    h.workspace.accessCeiling = 'full-access'
    expect(await h.invoke()).toMatchObject({ code: 'denied' })
    expect(h.ask).toHaveBeenCalledTimes(1)
    expect(h.dispatch).not.toHaveBeenCalled()
  })

  it('rejects restricted modes, disabled tools, cancelled requests and stale credentials without escalation', async () => {
    const h = fixture()
    h.thread.mode = 'plan'
    expect(await h.invoke()).toMatchObject({ code: 'access-ceiling' })
    h.thread.mode = 'default'
    h.thread.disabledMcpTools = ['oxespace-delegation/oxespace_db_query']
    expect(await h.invoke()).toMatchObject({ code: 'policy' })
    h.thread.disabledMcpTools = []
    h.ctx.signal = AbortSignal.abort()
    expect(await h.invoke()).toMatchObject({ code: 'cancelled' })
    h.ctx.signal = undefined
    h.register('full-access')
    await expect(h.invoke()).rejects.toThrow()
    expect(h.ask).not.toHaveBeenCalled()
    expect(h.dispatch).not.toHaveBeenCalled()
  })

  it('reflects ceilings, rejects writes and fails closed when a stored secret disappears', async () => {
    const h = fixture()
    await h.service.call('preferences.set', { agentCeiling: { local: 'read' } })
    expect(await h.invoke('connections', {})).toMatchObject({ connections: [{ agentAccess: 'read' }] })
    expect(await h.invoke('execute', { ...h.query, sql: 'INSERT INTO sample VALUES (2)' })).toMatchObject({ code: 'access-read-only' })
    h.db.prepare('DELETE FROM secure_credentials WHERE provider = ?').run('oxequery:' + h.connection.id)
    expect(await h.invoke()).toMatchObject({ code: 'credential-unavailable' })
    expect(h.ask).not.toHaveBeenCalled()
    expect(h.dispatch).not.toHaveBeenCalled()
  })

  it('revalidates connection, user and session after waiting for approval', async () => {
    for (const change of ['account', 'session', 'connection', 'ceiling']) {
      const h = fixture()
      h.thread.approvalPolicy = 'untrusted'
      h.ask.mockImplementationOnce(async () => {
        if (change === 'account') h.thread.accountId = 'test-b'
        if (change === 'session') h.thread.nativeSessionId = 'session-b'
        if (change === 'connection') h.service.connections.setAgentAccess(h.connection.id, 'off')
        if (change === 'ceiling') h.workspace.accessCeiling = 'read-only'
        return 'allow-once'
      })
      expect(await h.invoke()).toMatchObject({ code: change === 'connection' ? 'access-off' : change === 'ceiling' ? 'access-ceiling' : 'denied' })
      expect(h.ask).toHaveBeenCalledTimes(1)
      expect(h.dispatch).not.toHaveBeenCalled()
    }
  })
})

// Opt in with OXE_QUERY_DISPOSABLE_PG=1. No external DSN or existing cluster is accepted.
it.runIf(process.env.OXE_QUERY_DISPOSABLE_PG === '1')('exercises the authenticated MCP handler and real driver on a fresh loopback PostgreSQL cluster', async () => {
  const { OxeQueryCore } = await import('../../electron/main/services/oxequery/oxequery-core')
  const root = join(process.cwd(), 'dist', 'backend-04')
  mkdirSync(root, { recursive: true })
  const temp = mkdtempSync(join(root, 'pg-'))
  const data = join(temp, 'data')
  const password = randomUUID()
  const options = { cwd: process.cwd(), windowsHide: true, timeout: 45000, stdio: 'ignore' as const }
  const socket = createServer()
  await new Promise<void>((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve))
  const port = (socket.address() as { port: number }).port
  await new Promise<void>(resolve => socket.close(() => resolve()))
  cleanup.push(async () => {
    if (existsSync(join(data, 'postmaster.pid'))) execFileSync('pg_ctl', ['-D', data, '-w', '-m', 'fast', 'stop'], options)
    if (dirname(temp) === root) removeTempDir(temp)
  })
  writeFileSync(join(temp, 'secret'), password + '\n', { mode: 0o600 })
  execFileSync('initdb', ['-D', data, '-U', 'fixture', '-A', 'scram-sha-256', '--pwfile=' + join(temp, 'secret'), '--no-sync', '--no-locale', '-E', 'UTF8'], options)
  execFileSync('pg_ctl', ['-D', data, '-w', '-l', join(temp, 'log'), '-o', '-h 127.0.0.1 -p ' + port, 'start'], options)
  const core = new OxeQueryCore()
  const worker: OxeQueryServiceOptions['worker'] = {
    async call<T>(op: string, connection?: import('../../electron/main/services/oxequery/oxequery-errors').ResolvedConnection, raw?: unknown) {
      if (!connection) throw Error('Missing connection')
      const input = raw as { sql: string; maxRows: number; confirmed: boolean; analyze: boolean }
      if (op === 'sql.run') return await core.sqlRun(connection, input.sql, input) as T
      if (op === 'sql.explain') return await core.sqlExplain(connection, input) as T
      throw Error('Unexpected operation')
    },
    close: () => core.closeAll()
  }
  const h = fixture(worker, port, password)
  const seed = h.service.connections.resolve(h.connection.id)
  await core.sqlRun(seed, 'CREATE TABLE sample(n int)', { confirmed: true })
  const call = (name: string, sql?: string) => h.invoke(name, sql ? { connection: seed.id, sql } : {})
  expect(await call('connections')).toMatchObject({ connections: [{ agentAccess: 'write' }] })
  const insert = 'INSERT INTO sample VALUES (1), (2), (3)'
  const select = 'SELECT n FROM sample ORDER BY n'
  expect(await call('execute', insert)).toMatchObject({ affectedRows: 3 })
  // Replay the 25 authorized reads from the beta without a session-wide grant.
  for (let i = 0; i < 25; i++) {
    expect(await call('query', select)).toMatchObject({ rows: [[1], [2]], truncated: true })
    expect(h.service.agent.hasPending(seed.id)).toBe(false)
  }
  expect(await call('explain', select)).toMatchObject({ plan: { analyze: false } })
  h.service.connections.setAgentAccess(seed.id, 'read')
  expect(await call('execute', insert)).toMatchObject({ code: 'access-read-only' })
  h.db.prepare('DELETE FROM secure_credentials WHERE provider = ?').run('oxequery:' + seed.id)
  expect(await call('query', select)).toMatchObject({ code: 'credential-unavailable' })
  expect(h.broker).not.toHaveBeenCalled()
  expect(h.ask).not.toHaveBeenCalled()
  expect(h.service.agent.hasPending(seed.id)).toBe(false)
  expect((await core.sqlRun(seed, select, { maxRows: 10 })).rows).toEqual([[1], [2], [3]])
}, 120000)

it('validates the model arguments on authenticated local RPC before the gateway', async () => {
  const { createLocalRpcServer } = await import('../../electron/main/mcp-internal/local-rpc-server')
  const h = fixture()
  const seed = h.connection
  const server = createLocalRpcServer({ ...h.ctx, db: h.db })
  const token = randomUUID()
  server.setToken(token)
  const rpc = await server.start(0)
  cleanup.push(() => server.stop())
  async function call(name: string, sql?: string, extra = {}) {
    const response = await fetch('http://127.0.0.1:' + rpc.port + '/rpc', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
        'x-oxe-workspace-id': h.ctx.workspaceId!, 'x-oxe-execution-id': h.ctx.executionId!, 'x-oxe-execution-token': h.ctx.executionToken! },
      body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: {
        name: 'oxespace_db_' + name, arguments: sql ? { connection: seed.id, sql, ...extra } : {} } })
    })
    const envelope = await response.json() as { result: { structuredContent: { data: unknown } } }
    return envelope.result.structuredContent.data
  }
  expect(await call('query', h.query.sql, { fullAccess: true })).toMatchObject({ code: 'invalid' })
  expect(await call('query', h.query.sql)).toMatchObject({ rows: [[1]] })
  expect(h.broker).not.toHaveBeenCalled()
  expect(h.dispatch).toHaveBeenCalledTimes(1)
})
