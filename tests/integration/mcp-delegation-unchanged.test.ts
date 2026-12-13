import { afterEach, expect, it, vi } from 'vitest'
import { APP_WRITE_TOOLS } from '../../electron/main/mcp-internal/app-write-tools'
import { DELEGATION_TOOLS } from '../../electron/main/mcp-internal/delegation-tools'
import type { ActionAudit } from '../../electron/main/services/agent-actions/action-audit'
import type { ToolContext } from '../../electron/main/mcp-internal/tool-registry'
import { AgentActions } from '../../electron/main/services/agent-actions/agent-actions'
import { ApprovalBroker, type ApprovalDecision } from '../../electron/main/services/agent-actions/approval-broker'
import type { WorkspaceAccessLevel } from '../../shared/access-ceiling'

const change = APP_WRITE_TOOLS.find(entry => entry.descriptor.name === 'oxespace_threads_change')!
const brokers: ApprovalBroker[] = []
afterEach(() => { for (const broker of brokers.splice(0)) broker.dispose() })

function setup(ratePerMinute = 60) {
  const workspace = { id: 'thread:p', rootPath: '/repo', accessCeiling: 'full-access' as WorkspaceAccessLevel }
  const execution = { id: 'e', owner: { kind: 'thread', id: 'self' }, workspaceId: workspace.id,
    canonicalRoot: workspace.rootPath, access: 'full-access' as WorkspaceAccessLevel | undefined }
  const self = { id: 'self', workspaceId: workspace.id, projectId: 'p', rootPath: '/repo' }
  const peer = { ...self, id: 'peer', title: 'Plan', model: 'model-a', reasoningEffort: 'low', pendingConfiguration: false }
  const manager = {
    list: vi.fn(() => [self, peer]), command: vi.fn(), configure: vi.fn(), send: vi.fn(), steer: vi.fn(), interrupt: vi.fn()
  }
  const ask = vi.fn(async (): Promise<ApprovalDecision> => 'deny')
  const broker = new ApprovalBroker({ ask })
  brokers.push(broker)
  const record = vi.fn()
  const authenticate = vi.fn(() => execution)
  const ctx = {
    workspaceId: workspace.id, executions: { authenticate }, workspaceServ: { list: () => [workspace] },
    threads: Promise.resolve(manager),
    agentActions: new AgentActions({ broker, ratePerMinute, audit: { record } as unknown as ActionAudit })
  } as unknown as ToolContext
  async function call(action = 'rename', args: Record<string, unknown> = { title: 'Plan' }) {
    const response = await change.handler({ action, threadId: peer.id, ...args }, ctx)
    return JSON.parse(response.content[0].text)
  }
  return { ctx, workspace, execution, peer, manager, ask, broker, record, authenticate, call }
}

it('authenticates and authorizes every delegation status read without an application prompt', async () => {
  const { ctx, ask, execution, authenticate } = setup()
  const authorize = vi.fn(async () => ({ id: 'task', state: 'running' }))
  ctx.delegation = { authorize } as unknown as ToolContext['delegation']
  const status = DELEGATION_TOOLS.find(entry => entry.descriptor.name === 'oxespace_delegation_status')!
  const read = () => status.handler({ taskId: 'task' }, ctx)
  await read()
  await read()
  expect(authorize).toHaveBeenCalledWith(execution, 'task', undefined)
  authorize.mockRejectedValueOnce(new Error('revoked'))
  await expect(read()).rejects.toThrow('revoked')
  authenticate.mockImplementation(() => { throw new Error('ended') })
  await expect(read()).rejects.toThrow('ended')
  expect(authenticate).toHaveBeenCalledTimes(4)
  expect(authorize).toHaveBeenCalledTimes(3)
  expect(ask).not.toHaveBeenCalled()
})

it('asks for the change once, then acknowledges the applied title and configuration without invoking adapters', async () => {
  const { peer, call, manager, ask, record } = setup()
  peer.title = 'Draft'
  ask.mockResolvedValueOnce('allow-once')
  manager.command.mockImplementationOnce(() => { peer.title = 'Plan' })
  expect(await call()).toMatchObject({ ok: true })
  expect(await call()).toMatchObject({ result: { renamed: true } })
  expect(await call('configure', { model: 'model-a', reasoningEffort: 'low' })).toMatchObject({ result: { model: 'model-a', reasoningEffort: 'low' } })
  expect(manager.command).toHaveBeenCalledTimes(1)
  expect(manager.configure).not.toHaveBeenCalled()
  expect(ask).toHaveBeenCalledTimes(1)
  expect(record.mock.calls.map(([entry]) => entry.decision)).toEqual(['approved', 'auto', 'auto'])
})

it('keeps exact denials, ended executions, validation and rate limits authoritative', async () => {
  const { peer, call, broker, ask } = setup()
  peer.title = 'Draft'
  expect(await call()).toMatchObject({ code: 'denied' })
  peer.title = 'Plan'
  expect(await call()).toMatchObject({ code: 'denied' })
  expect(ask).toHaveBeenCalledTimes(1)
  expect(await call('configure', { model: 'bad model' })).toMatchObject({ code: 'invalid' })
  broker.endExecution('e')
  expect(await call('configure', { model: peer.model })).toMatchObject({ code: 'denied' })
  const limited = setup(1)
  expect(await limited.call()).toMatchObject({ ok: true })
  expect(await limited.call()).toMatchObject({ code: 'rate-limited' })
})

it('requires explicit live Full Access and the same project, workspace and checkout', async () => {
  for (const mutate of [
    ({ execution }: ReturnType<typeof setup>) => { execution.access = undefined },
    ({ execution }: ReturnType<typeof setup>) => { execution.access = 'workspace-write' },
    ({ workspace }: ReturnType<typeof setup>) => { workspace.accessCeiling = 'workspace-write' },
    ({ peer }: ReturnType<typeof setup>) => { peer.projectId = 'other' },
    ({ peer }: ReturnType<typeof setup>) => { peer.workspaceId = 'other' },
    ({ peer }: ReturnType<typeof setup>) => { peer.rootPath = '/other' }
  ]) {
    const h = setup()
    mutate(h)
    expect(await h.call()).toMatchObject({ code: 'denied' })
    expect(h.ask).toHaveBeenCalledOnce()
  }
  const h = setup()
  h.workspace.accessCeiling = 'read-only'
  expect(await h.call()).toMatchObject({ code: 'access-ceiling' })
  h.authenticate.mockImplementation(() => { throw new Error('ended') })
  expect(await h.call()).toMatchObject({ code: 'no-execution' })
})

it('keeps confirmations for outbound, disruptive, pending and changed requests', async () => {
  const { call, ask, peer, manager } = setup()
  for (const action of ['send', 'steer', 'interrupt', 'archive']) {
    expect(await call(action, { text: 'test' })).toMatchObject({ code: 'denied' })
  }
  expect(await call('configure', { model: 'model-b' })).toMatchObject({ code: 'denied' })
  peer.pendingConfiguration = true
  expect(await call('configure', { model: peer.model })).toMatchObject({ code: 'denied' })
  expect(ask).toHaveBeenCalledTimes(6)
  expect(manager.send).not.toHaveBeenCalled()
  expect(manager.command).not.toHaveBeenCalled()
})

it('fails closed when the target changes during revalidation', async () => {
  const { manager, peer, call } = setup()
  const list = manager.list.getMockImplementation()!
  manager.list.mockImplementationOnce(list).mockImplementationOnce(() => {
    peer.title = 'Changed'
    return list()
  })
  expect(await call()).toMatchObject({ code: 'denied' })
  expect(manager.command).not.toHaveBeenCalled()
})
