import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findTool, type ToolContext } from '../../electron/main/mcp-internal/tool-registry'
import { createLocalRpcServer } from '../../electron/main/mcp-internal/local-rpc-server'
import { redactToolResult } from '../../electron/main/mcp-internal/rpc-protection'
import { AgentActions } from '../../electron/main/services/agent-actions/agent-actions'
import { ApprovalBroker, type ApprovalPrompter } from '../../electron/main/services/agent-actions/approval-broker'
import { ExecutionRegistry } from '../../electron/main/services/execution-registry'
import { removeTempDir } from '../helpers/removeTempDir'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

function fixture(ask: ApprovalPrompter['ask']) {
  const root = mkdtempSync(join(tmpdir(), 'oxe-approval-'))
  cleanup.push(() => removeTempDir(root))
  const file = join(root, 'build.sh')
  writeFileSync(file, '# inert fixture')
  const workspace = { id: 'a', name: 'A', rootPath: root, panes: [] }
  const other = { id: 'b', name: 'PRIVATE_B', rootPath: tmpdir(), isActive: true, panes: [] }
  const broker = new ApprovalBroker({ ask })
  cleanup.push(() => broker.dispose())
  const start = vi.fn(() => ({ id: 'mock', status: 'running' }))
  const executions = new ExecutionRegistry()
  const env = executions.register({ paneId: 'pane', workspaceId: 'a', cwd: root })
  const ctx = {
    workspaceId: 'a', executionId: env.OXESPACE_EXECUTION_ID, executionToken: env.OXESPACE_EXECUTION_TOKEN,
    executions, workspaceServ: { get: (id: string) => [workspace, other].find(w => w.id === id), list: () => [workspace, other] },
    agentActions: new AgentActions({ broker }), background: { start },
    fileSystem: { listTree: async () => [{ type: 'file', relativePath: 'build.sh', name: 'build.sh' }] }
  } as unknown as ToolContext
  const run = (args: unknown = { scriptId: 'build.sh' }) => findTool('oxespace_run_script')!.handler(args, ctx)
  return { root, file, broker, ctx, start, run }
}

describe('MCP authorization boundaries', () => {
  it('binds consent to the content and rechecks it before invoking the background manager', async () => {
    const f = fixture(async request => {
      expect(request.level).toBe('critical')
      expect(request.text).toContain('sha256')
      writeFileSync(f.file, '# changed during approval')
      return 'allow-once'
    })
    expect((await f.run()).isError).toBe(true)
    expect(f.start).not.toHaveBeenCalled()
  })

  it('rejects denied, out of scope, unknown and caller-confirmed requests', async () => {
    const ask = vi.fn<ApprovalPrompter['ask']>(async () => 'deny')
    const f = fixture(ask)
    for (const args of [{ scriptId: 'unknown' }, { scriptId: 'build.sh', confirmed: true }, { scriptId: 'build.sh', paneRootPath: '..' }, { scriptId: 'build.sh' }]) {
      expect((await f.run(args)).isError).toBe(true)
    }
    expect(ask).toHaveBeenCalledTimes(1)
    expect(f.start).not.toHaveBeenCalled()
  })

  it('consumes an approval only once even with two waiters', async () => {
    let release!: (answer: 'allow-once') => void
    const pending = new Promise<'allow-once'>(resolve => { release = resolve })
    const ask = vi.fn(() => pending)
    const f = fixture(ask)
    const requests = vi.spyOn(f.broker, 'require')
    const calls = Promise.all([f.run(), f.run()])
    await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(2))
    expect(ask).toHaveBeenCalledTimes(1)
    expect(f.start).not.toHaveBeenCalled()
    release('allow-once')
    const results = await calls
    expect(results.filter(r => !r.isError)).toHaveLength(1)
    expect(f.start).toHaveBeenCalledTimes(1)
    expect(f.start).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'a', confirmed: true }),
      expect.objectContaining({ root: expect.any(String), cwd: expect.any(String) }))
  })

  it('redacts JSON and text before projection without corrupting JSON', () => {
    const output = redactToolResult({ content: [
      { type: 'text', text: JSON.stringify({ id: 1, nested: [{ password: 'canary' }] }) },
      { type: 'text', text: 'failed: api_key=canary' },
      { type: 'text', text: 'unlabelled canary-value' }
    ] }, ['canary-value'])
    expect(JSON.stringify(output)).not.toContain('canary')
    expect(output.content[0]).toMatchObject({ text: '{"id":1,"nested":[{"password":"[redacted]"}]}' })
  })

  it('isolates external reads, rejects partial credentials and rechecks database grants', async () => {
    const ask = vi.fn<ApprovalPrompter['ask']>(async () => 'allow-once')
    const { ctx, broker } = fixture(ask)
    const handle = vi.fn().mockResolvedValueOnce({ name: 'one', password: 'canary' }).mockRejectedValueOnce(new Error('revoked'))
    const server = createLocalRpcServer({ ...ctx, externalReadBroker: broker, oxeQuery: () => ({ handle }) as never })
    server.setToken('fixture')
    const { port } = await server.start(0)
    cleanup.push(() => server.stop())
    const call = async (name: string, headers: Record<string, string>) => {
      const res = await fetch('http://127.0.0.1:' + port + '/rpc', {
        method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json', 'x-oxe-workspace-id': 'a', ...headers },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } })
      })
      return (await res.json() as { result: { isError?: boolean; content: Array<{ text: string }> } }).result
    }
    const external = { 'x-oxe-client-nonce': '0'.repeat(36) }
    // Project discovery can describe the filtered list without acquiring a
    // privileged execution or forwarding a capability call to the server.
    const names = ['oxespace_capabilities', 'oxespace_tools_enable', 'oxespace_execution_context']
    const projected = await fetch('http://127.0.0.1:' + port + '/rpc', {
      method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json', 'x-oxe-workspace-id': 'a', ...external },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: { names } })
    })
    const catalog = await projected.json() as { result: { tools: { name: string }[] } }
    expect(catalog.result.tools.map(tool => tool.name).sort()).toEqual(['oxespace_capabilities', 'oxespace_tools_enable'])
    for (const name of names) expect((await call(name, external)).isError).toBe(true)
    expect(ask).not.toHaveBeenCalled()
    const list = await call('oxespace_list_workspaces', external)
    expect(list.content[0].text).toContain('"a"')
    expect(list.content[0].text).not.toContain('PRIVATE_B')
    expect((await call('oxespace_list_workspaces', { ...external, 'x-oxe-execution-id': 'expired' })).isError).toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
    const live = { 'x-oxe-execution-id': ctx.executionId!, 'x-oxe-execution-token': ctx.executionToken! }
    const first = await call('oxespace_db_connections', live)
    expect(first.content[0].text).toContain('one')
    expect(first.content[0].text).not.toContain('canary')
    expect((await call('oxespace_db_connections', live)).isError).toBe(true)
    expect(handle).toHaveBeenCalledTimes(2)
  })
})
