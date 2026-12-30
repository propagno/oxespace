// @vitest-environment node
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import type { AgentConversationAdapter, ThreadEvent, ThreadRequestResponse } from '../../shared/types/thread'
import { afterEach, expect, it, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { ThreadPermissionStore } from '../../electron/main/services/conversation/thread-permissions'
import { ThreadPolicy } from '../../electron/main/services/conversation/thread-policy'
import { buildCodexRequestResponse, toCodexThreadRequest } from '../../electron/main/services/conversation/codex-conversation-helpers'

const root = process.cwd()
function setup() {
  const db = openInMemoryDatabase()
  cleanup.push(() => db.close())
  const store = new ThreadPermissionStore(db)
  const resolve = vi.fn(async (_id, _key, _generation, _answer, before) => { before?.() })
  const policy = new ThreadPolicy(store, () => root, resolve)
  return { db, store, policy, resolve }
}
const cleanup: Array<() => void> = []
afterEach(() => { while (cleanup.length) cleanup.pop()!() })

const method = 'mcpServer/elicitation/request'
const mcp = (override = {}) => toCodexThreadRequest('rpc', method, {
  mode: 'form', serverName: 'playwright', message: 'Allow the playwright MCP server to run tool "browser_run_code_unsafe"?',
  requestedSchema: { type: 'object', properties: {} }, _meta: { codex_approval_kind: 'mcp_tool_call' }, ...override
})
const shell = (script: string) => toCodexThreadRequest('rpc', 'item/commandExecution/requestApproval', {
  command: 'pwsh.exe -Command "' + script + '"', availableDecisions: ['accept', 'decline']
})

it('runs dry-run, index-only and reverse patch validation in Full access only', () => {
  const { policy } = setup()
  const request = shell(`$env:GIT_INDEX_FILE = 'temporary-index'
git add -N -- src e2e tests shared/locales
git diff --binary --output=$output
git apply --cached --check $output
git apply --cached $output
$after=git write-tree
git apply --cached --reverse $output
Remove-Item Env:GIT_INDEX_FILE
git -C ../oxe-plan-agents-1631 apply --check (Join-Path $PWD 'dist/aceite/visual-acumulado.patch')`)
  expect(policy.evaluate(root, request, 'full-access')).toMatchObject({ decision: 'allow' })
  expect(policy.evaluate(root, request, 'workspace-write')).toMatchObject({ decision: 'ask' })
  for (const script of ['git apply diff', 'git apply --check --apply diff', 'git apply --cached --no-cached diff',
    'git apply --check diff; git checkout .', 'git apply --cached diff; git config core.fsmonitor evil']) {
    expect(policy.evaluate(root, shell(script), 'full-access'), script).toMatchObject({ decision: 'ask', guarded: true })
  }
})

it('answers a native Codex MCP tool confirmation through the audited policy path', async () => {
  const { policy, store, resolve } = setup()
  const request = mcp()
  expect(policy.evaluate(root, request, 'workspace-write')?.decision).not.toBe('allow')
  request.policy = policy.evaluate(root, request, 'full-access')
  expect(request.policy?.decision).toBe('allow')
  await policy.apply('thread', request)
  expect(resolve).toHaveBeenCalledOnce()
  expect(buildCodexRequestResponse(method, resolve.mock.calls[0][3]).result).toEqual({ action: 'accept', content: {} })
  const toolName = request.toolName!
  const claude = { ...shell(''), command: undefined, toolName, nativeMethod: 'can_use_tool:' + toolName }
  expect(policy.evaluate(root, claude, 'full-access')?.decision).toBe('allow')
  store.add({ projectRoot: root, kind: 'tool', pattern: 'playwright/*', decision: 'deny' })
  for (const r of [request, claude]) expect(policy.evaluate(root, r, 'full-access')?.decision).toBe('deny')
})

it('does not auto-answer text alone, a URL, unknown server, additional fields or required input', () => {
  const { policy } = setup()
  for (const extra of [{ _meta: {} }, { mode: 'url' }, { serverName: 'another' }, { url: 'https://example.org' },
    { requestedSchema: {} }, { requestedSchema: { type: 'object', properties: { token: {} } } },
    { requestedSchema: { type: 'object', properties: {}, required: ['token'] } }]) {
    expect(policy.evaluate(root, mcp(extra), 'full-access')?.decision).not.toBe('allow')
  }
})

it('resolves both prompts once through the live thread registry, leaving real MCP input pending', async () => {
  const { db } = setup()
  let emit: (event: ThreadEvent) => void = () => {}
  const responses: { id: string; response: ThreadRequestResponse }[] = []
  const factory = vi.fn(async () => ({
    capabilities: { resume: true, approvals: true, attachments: false, modelSelection: false },
    start: vi.fn(async (_context, listener) => { emit = listener; listener({ type: 'session', nativeSessionId: 'n' }) }),
    send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), approve: vi.fn(async () => {}), dispose: vi.fn(async () => {}), configure: vi.fn(async () => {}),
    respondRequest: vi.fn(async (id: string, response: ThreadRequestResponse) => {
      responses.push({ id, response })
      emit({ type: 'request-resolved', id, state: 'resolved', resolution: response.decision === 'accept' ? 'approved' : 'declined', resolvedAt: Date.now() })
    })
  }) as AgentConversationAdapter)
  const manager = new ThreadManager(db, factory, vi.fn())
  vi.spyOn((manager as unknown as { turns: { workingState: () => Promise<undefined> } }).turns, 'workingState').mockResolvedValue(undefined)
  const snapshot = manager.create({ workspaceId: 'A', projectId: 'p', rootPath: root, provider: 'codex' })
  const id = snapshot.thread.id
  try {
    await manager.configure(id, { access: 'full-access' }, snapshot.thread.configurationRevision ?? 0)
    await manager.send(id, 'Go')
    for (const [key, request] of [
      ['patch', shell('git apply --cached --check test.patch')],
      ['tool', mcp()],
      ['form', mcp({ requestedSchema: { type: 'object', properties: { name: { type: 'string' } } } })]
    ] as const) {
      emit({ type: 'request', id: key, request: { ...request, id: key, nativeId: key } })
      await new Promise<void>(done => setImmediate(done))
    }
    expect(responses).toEqual([
      { id: 'patch', response: { decision: 'accept' } },
      { id: 'tool', response: { decision: 'accept', content: {} } }
    ])
    expect(manager.read(id).thread.status).toBe('approval')
  } finally { await manager.stop() }
})
