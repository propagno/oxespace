import { afterEach, expect, test, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'
import { runExtended } from '../../electron/main/services/browser-preview/preview-extended'
import { approvalCenter } from '../../electron/main/services/approvals'
import { previewDraft } from '../../electron/main/services/approvals/drafts'
import { previewOperations as ops } from '../../electron/main/services/browser-preview/preview-operations'
import { waitForRole } from '../../electron/main/services/browser-preview/role-driver'
import { previewGrants } from '../../electron/main/services/browser-preview/preview-grants'
import type { PreviewRequest } from '../../electron/main/services/browser-preview/preview-automation'

vi.mock('../../electron/main/services/browser-preview/role-driver', () => ({ waitForRole: vi.fn() }))
vi.mock('../../electron/main/services/approvals', () => ({ approvalCenter: { ask: vi.fn() } }))
vi.mock('../../electron/main/services/approvals/drafts', () => ({ previewDraft: vi.fn() }))
vi.mock('../../electron/main/services/approvals/requester', () => ({ requesterFor: vi.fn() }))

const url = 'http://localhost:5173/'
const control = { routine: true, rect: '0,0,100,40', label: 'Buscar' }
const states = { expectRole: 'heading', expectName: 'Resultados', expectCondition: 'visible' } as const
function fixture(full = true) {
  vi.useFakeTimers()
  vi.stubEnv('OXESPACE_BROWSER_AUTOMATION', '1')
  const execute = vi.fn<() => Promise<unknown>>().mockResolvedValue(control)
  const mouse = vi.fn()
  const guest = { getURL: () => url, isDestroyed: () => false, executeJavaScriptInIsolatedWorld: execute,
    sendInputEvent: mouse } as unknown as WebContents
  const scope = { guest, execution: { kind: 'thread' as const, id: 'thread' }, tabId: 'a', sessionId: 'forms', windowId: 1 }
  const emit = vi.fn()
  const token = ops.bind(scope)
  const run = (patch: Partial<PreviewRequest> = {}) => runExtended({
    action: 'typeText', expectedUrl: url, ref: 'e1', ...(patch.action ? {} : { text: 'abc' }),
    operationId: 'query', targetToken: token, ...patch
  }, { ...scope, window: { id: 1 } as BrowserWindow, full, policy: 'allow', safeUrl: url,
    recheck: () => {}, uncovered: async () => {}, emit })
  return { scope, execute, mouse, emit, run }
}

afterEach(() => {
  previewGrants.endSession('forms')
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

test.each([1, 3])('a stalled observation at step %i cannot dispatch later', async step => {
  const { execute, run, scope } = fixture()
  let resume!: (value: unknown) => void
  for (let n = 1; n < step; n++) execute.mockResolvedValueOnce(control)
  execute.mockImplementationOnce(() => new Promise(resolve => { resume = resolve }))
  const result = run()
  await vi.advanceTimersByTimeAsync(1500)
  const receipt = await Promise.race([result, Promise.resolve('waiting')])
  resume(control)
  await vi.advanceTimersByTimeAsync(100)
  expect(receipt).toMatchObject({ state: 'not_actionable', dispatched: false })
  expect(execute).toHaveBeenCalledTimes(step)
  expect(ops.busy(scope.guest)).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

test('pausing interrupts even a blocked probe before approval', async () => {
  const { scope, execute, run } = fixture()
  execute.mockImplementationOnce(() => new Promise(() => {}))
  const result = run().catch((err: Error) => err.message)
  await vi.advanceTimersByTimeAsync(1)
  ops.invalidate(scope.guest)
  await vi.advanceTimersByTimeAsync(1)
  expect(await Promise.race([result, Promise.resolve('waiting')])).toMatch(/cancelled/)
  expect(vi.getTimerCount()).toBe(0)
})

test('an overdue drag observation never starts a mouse gesture', async () => {
  const { execute, scope, mouse } = fixture()
  vi.spyOn(previewGrants, 'authorize').mockResolvedValue(true)
  let resume!: (value: unknown) => void
  execute.mockImplementationOnce(() => new Promise(resolve => { resume = resolve }))
  const result = runExtended({ action: 'drag', ref: 'e1', destinationRef: 'e2', expectedUrl: url,
    targetToken: ops.bind(scope), operationId: 'drag' }, { ...scope, window: { id: 1 } as BrowserWindow,
    full: true, policy: 'allow', safeUrl: url, recheck: () => {}, uncovered: async () => {}, emit: vi.fn() })
  await vi.advanceTimersByTimeAsync(8100)
  resume({ from: { x: 2, y: 3 }, to: { x: 6, y: 9 } })
  await vi.advanceTimersByTimeAsync(1)
  expect(await result).toMatchObject({ dispatched: false, state: 'not_actionable' })
  expect(mouse).not.toHaveBeenCalled()
  expect(ops.busy(scope.guest)).toBe(false)
})

test('verification failure after typing never signals success or repeats a write on replay', async () => {
  const { execute, run, emit } = fixture()
  execute.mockResolvedValueOnce(control).mockResolvedValueOnce(control).mockResolvedValueOnce(control)
    .mockResolvedValueOnce({ typed: true })
  vi.mocked(waitForRole).mockRejectedValueOnce(Error('worker ended'))
  const replies = Promise.all([run(states), run(states)])
  await vi.advanceTimersByTimeAsync(100)
  const [first, second] = await replies
  expect(first).toMatchObject({ state: 'unknown_outcome', dispatched: true, verificationRequired: true })
  expect(second).toEqual(first)
  expect(await run(states)).toEqual(first)
  expect(execute).toHaveBeenCalledTimes(4)
  expect(waitForRole).toHaveBeenCalledOnce()
  expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ automation: expect.objectContaining({ state: 'interrupted' }) }))
})

test.each([true, false])('waits through movement and overlay, checks the expected outcome once · %s', async matched => {
  const { execute, run, emit } = fixture()
  execute.mockResolvedValueOnce({ reason: 'not_actionable' })
    .mockResolvedValueOnce({ ...control, rect: '0,4,100,40' })
    .mockResolvedValueOnce(control).mockResolvedValueOnce(control).mockResolvedValueOnce(control)
    .mockResolvedValueOnce({ typed: true })
  vi.mocked(waitForRole).mockResolvedValueOnce({ matched })
  const result = run(states)
  await vi.advanceTimersByTimeAsync(80)
  expect(execute).toHaveBeenCalledTimes(3)
  expect(waitForRole).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(40)
  expect(await result).toMatchObject({
    dispatched: true, state: matched ? 'verified' : 'not_found', verificationRequired: !matched
  })
  expect(execute).toHaveBeenCalledTimes(6)
  expect(waitForRole).toHaveBeenCalledOnce()
  expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({
    automation: expect.objectContaining({ state: matched ? 'verified' : 'interrupted' })
  }))
})

test('extended form actions remember only an explicit session grant and respect End', async () => {
  const { run } = fixture(false)
  vi.mocked(approvalCenter.ask)
    .mockResolvedValueOnce({ intent: 'allow', optionId: 'allow-once', by: 'user' })
    .mockResolvedValueOnce({ intent: 'allow', optionId: 'allow-origin-session', by: 'user' })
    .mockResolvedValueOnce({ intent: 'deny', optionId: 'deny', by: 'user' })
  const focus = async (operationId: string) => {
    const result = run({ action: 'focus', operationId })
    await vi.advanceTimersByTimeAsync(100)
    return result
  }
  await focus('first')
  expect(previewDraft).toHaveBeenCalledWith(expect.objectContaining({ allowOriginSession: 'http://localhost:5173' }))
  expect(previewGrants.list('forms')).toEqual([])
  await focus('second')
  expect(previewGrants.list('forms')).toHaveLength(1)
  await focus('third')
  expect(approvalCenter.ask).toHaveBeenCalledTimes(2)
  previewGrants.revoke('forms')
  expect(await focus('last')).toMatchObject({ state: 'denied', dispatched: false })
  expect(approvalCenter.ask).toHaveBeenCalledTimes(3)
})

test('an ambiguous selector cannot prompt for consent or write', async () => {
  const { execute, run } = fixture()
  const ask = vi.spyOn(previewGrants, 'authorize')
  execute.mockResolvedValueOnce({ reason: 'ambiguous_target' })
  const result = await run({ action: 'selectOption', option: 'pt' })
  expect(result).toMatchObject({ state: 'ambiguous_target', dispatched: false })
  expect(ask).not.toHaveBeenCalled()
  expect(execute).toHaveBeenCalledOnce()
})
