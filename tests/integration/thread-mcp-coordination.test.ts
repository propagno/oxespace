// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { ThreadPermissionStore } from '../../electron/main/services/conversation/thread-permissions'
import { ThreadPolicy } from '../../electron/main/services/conversation/thread-policy'
import { ThreadRequestRegistry } from '../../electron/main/services/conversation/thread-request-registry'
import { toCodexThreadRequest, buildCodexRequestResponse } from '../../electron/main/services/conversation/codex-conversation-helpers'
import { evaluateAntigravityPermission } from '../../electron/main/services/conversation/antigravity-acp-policy'
import { bindBridgeTools, mcpRequestScope } from '../../electron/main/services/conversation/thread-mcp-scope'
import type { AgentConversationAdapter, ConversationThread, ThreadRequest, ThreadRequestResponse } from '../../shared/types/thread'

const root = process.cwd()
const serverName = 'oxespace-delegation'
const method = 'mcpServer/elicitation/request'
const tools = ['context', 'update', 'checkpoint', 'inbox', 'acknowledge', 'message'].map(name => 'oxespace_delegation_' + name)
const confirmation = (tool = tools[0], overrides = {}) => toCodexThreadRequest('rpc', method, {
  mode: 'form', serverName, message: 'Allow the ' + serverName + ' MCP server to run tool "' + tool + '"?',
  requestedSchema: { type: 'object', properties: {} }, _meta: { codex_approval_kind: 'mcp_tool_call' }, ...overrides
})
const approval = (tool = tools[0]): ThreadRequest => {
  const toolName = 'mcp__' + serverName + '__' + tool
  return { id: 'rpc', nativeId: 'rpc', kind: 'approval', nativeMethod: 'can_use_tool:' + toolName,
    toolName, title: tool, state: 'pending', generation: 0, createdAt: Date.now() }
}
const cleanup: Array<() => void> = []
afterEach(() => { while (cleanup.length) cleanup.pop()!() })
function setup() {
  const db = openInMemoryDatabase()
  cleanup.push(() => db.close())
  const state = (state: string) => db.prepare('INSERT OR REPLACE INTO delegations VALUES (?,?,?,?,?)')
    .run('task', 'origin', 'key', 'workspace', JSON.stringify({ id: 'task', destinationThreadId: 'worker', state }))
  state('starting')
  const permissions = new ThreadPermissionStore(db)
  const registry = new ThreadRequestRegistry()
  const policy = new ThreadPolicy(permissions, () => root, registry.resolve.bind(registry))
  return { permissions, policy, state, registry }
}

it('answers only the six coordination tools of a live worker in both wire formats', () => {
  const { policy, state } = setup()
  for (const access of ['read-only', 'workspace-write'] as const) {
    for (const tool of tools) for (const make of [approval, confirmation]) {
      const req = make(tool)
      expect(policy.evaluate(root, req, access, 'worker')?.decision, tool).toBe('allow')
      expect(policy.evaluate(root, req, access, 'other')?.decision).not.toBe('allow')
      expect(policy.evaluate(root, req, undefined, 'worker')?.decision).not.toBe('allow')
    }
    for (const tool of ['oxespace_delegate_task', 'oxespace_delegation_control', 'oxespace_preview_interact', 'oxespace_db_query']) {
      expect(policy.evaluate(root, confirmation(tool), access, 'worker')?.decision).not.toBe('allow')
    }
  }
  for (const s of ['cancelled', 'approved', 'interrupted', 'review', 'failed']) {
    state(s)
    for (const req of [approval(), confirmation()]) expect(policy.evaluate(root, req, 'read-only', 'worker')?.decision).not.toBe('allow')
  }
})

it('never treats fields, URLs, spoofed names or missing native proof as a confirmation', () => {
  const { policy } = setup()
  for (const access of ['read-only', 'full-access'] as const) {
    for (const input of [{ _meta: {} }, { mode: 'url' }, { serverName: 'other' }, { url: 'https://example.invalid' },
      { requestedSchema: { type: 'object', properties: { password: { type: 'string' } } } },
      { requestedSchema: { type: 'object', properties: {}, additionalProperties: { type: 'string' } } },
      { requestedSchema: { type: 'object', properties: {}, required: ['password'] } }]) {
      const req = confirmation(tools[0], input)
      req.toolName = approval().toolName
      expect(policy.evaluate(root, req, access, 'worker')?.decision).not.toBe('allow')
    }
    for (const req of [JSON.parse(JSON.stringify(confirmation())), { ...confirmation(), toolName: approval(tools[1]).toolName },
      { ...approval(), questions: [] }, { ...approval(), requestedPermissions: {} }, { ...approval(), paths: ['file'] }]) {
      expect(policy.evaluate(root, req, access, 'worker')?.decision).not.toBe('allow')
    }
  }
})

it('delivers a single native response and honors a denial added before delivery', async () => {
  const { policy, permissions, registry } = setup()
  for (const access of ['read-only', 'full-access'] as const) {
    const req = confirmation(access === 'read-only' ? tools[0] : 'oxespace_db_query')
    const send = vi.fn(async (_response: ThreadRequestResponse) => {})
    req.policy = policy.evaluate(root, req, access, 'worker')
    expect(req.policy?.decision).toBe('allow')
    registry.register('worker', req, send)
    if (access === 'full-access') permissions.add({ projectRoot: root, kind: 'tool', pattern: 'oxespace/oxespace_db_query', decision: 'deny' })
    await Promise.all([policy.apply('worker', req), policy.apply('worker', req)])
    expect(send).toHaveBeenCalledTimes(1)
    expect(buildCodexRequestResponse(method, send.mock.calls[0][0]).result).toMatchObject(
      access === 'read-only' ? { action: 'accept', content: {} } : { action: 'decline' })
    expect(registry.list('worker')).toEqual([])
  }
  permissions.add({ projectRoot: root, kind: 'tool', pattern: serverName + '/*', decision: 'deny' })
  for (const req of [approval(), confirmation()]) expect(policy.evaluate(root, req, 'read-only', 'worker')?.decision).toBe('deny')
})

it('keeps a background launch scoped to its tools and refuses a changed principal or session before delivery', async () => {
  const { policy, registry } = setup()
  const adapter = {} as AgentConversationAdapter
  const thread = { id: 'worker', provider: 'codex', generation: 1, nativeSessionId: 's1', accountId: 'a1',
    rootPath: root, access: 'full-access', disabledMcpTools: ['oxespace/oxespace_db_query'] } as ConversationThread
  const tool = 'oxespace_preview_interact'
  bindBridgeTools(adapter, [tool, 'oxespace_db_query'])
  const evaluate = (req: ThreadRequest) => policy.evaluate(root, req, 'full-access', thread.id, mcpRequestScope(adapter, thread))
  expect(evaluate(confirmation('oxespace_db_query'))?.decision).toBe('deny')
  expect(evaluate(confirmation('oxespace_db_execute'))?.decision).toBe('deny')
  expect(evaluate({ ...approval(tool), nativeMethod: 'other' })?.decision).not.toBe('allow')
  for (const field of ['none', 'accountId', 'nativeSessionId', 'disabledMcpTools'] as const) {
    const req = confirmation(tool)
    req.policy = evaluate(req)
    expect(req.policy?.decision).toBe('allow')
    const send = vi.fn(async (_response: ThreadRequestResponse) => {})
    registry.register('worker', req, send)
    if (field === 'disabledMcpTools') thread.disabledMcpTools = [serverName + '/*']
    else if (field !== 'none') thread[field] = 'changed'
    await policy.apply('worker', req)
    expect(send.mock.calls[0][0].decision).toBe(field === 'none' ? 'accept' : 'decline')
    expect(registry.list('worker')).toEqual([])
  }
})

it('does not deliver a cancelled, expired or retired worker approval and does not retry failed transport', async () => {
  const { policy, registry, state } = setup()
  for (const outcome of ['cancelled', 'expired', 'failed', 'retired']) {
    const req = confirmation()
    req.policy = policy.evaluate(root, req, 'read-only', 'worker')
    expect(req.policy?.decision).toBe('allow')
    const send = vi.fn(async (_response: ThreadRequestResponse) => { if (outcome === 'failed') throw Error('offline') })
    if (outcome === 'expired') req.expiresAt = Date.now() - 1
    registry.register('worker', req, send)
    if (outcome === 'cancelled') registry.invalidate('worker')
    if (outcome === 'retired') state('cancelled')
    await policy.apply('worker', req)
    expect(send).toHaveBeenCalledTimes(outcome === 'failed' || outcome === 'retired' ? 1 : 0)
    if (outcome === 'retired') expect(send.mock.calls[0][0].decision).toBe('decline')
    expect(registry.list('worker')).toHaveLength(outcome === 'failed' ? 1 : 0)
    registry.invalidate('worker')
  }
})

it('routes ACP MCP approvals to the live policy before any local allow-always response', () => {
  const { policy, permissions } = setup()
  const req = { ...approval(), nativeMethod: 'session/request_permission' }
  const ctx = { rootPath: root, access: 'read-only' as const, mode: 'default', approvalPolicy: 'on-request',
    nativeMode: 'default', kind: 'read', request: req, options: [{ id: 'persist', kind: 'allow_always' },
      { id: 'once', kind: 'allow_once' }], permissions, sessionRules: [], sessionTools: new Set([req.toolName!]) }
  expect(evaluateAntigravityPermission(ctx).action).toBe('ask')
  expect(policy.evaluate(root, req, ctx.access, 'worker')?.decision).toBe('allow')
  permissions.add({ projectRoot: root, kind: 'tool', pattern: serverName + '/*', decision: 'deny' })
  expect(evaluateAntigravityPermission(ctx).action).toBe('reject')
})
