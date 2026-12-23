import { describe, it, expect, vi, afterEach } from 'vitest'
import type { WebContents } from 'electron'
import { PreviewOperations } from '../../electron/main/services/browser-preview/preview-operations'
import { PreviewGrants } from '../../electron/main/services/browser-preview/preview-grants'
import {
  enabledActions,
  legacyActions,
  previewSchema,
  validatePreview
} from '../../electron/main/services/browser-preview/preview-contract'
import type { PreviewRequest } from '../../electron/main/services/browser-preview/preview-automation'

const url = 'http://127.0.0.1:4173/test'
const setup = () => {
  const ops = new PreviewOperations()
  const guest = { getURL: () => url, isDestroyed: () => false } as WebContents
  const scope = {
    guest,
    tabId: 'one',
    sessionId: 'test',
    windowId: 1,
    execution: { kind: 'pane' as const, id: 'agent' }
  }
  const targetToken = ops.bind(scope)
  const input: PreviewRequest = {
    action: 'mediaSeek',
    expectedUrl: url,
    ref: 'e1',
    operationId: 'seek-1',
    targetToken,
    seconds: 12.5
  }
  return { ops, scope, input }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})
describe('Browser public contracts', () => {
  it.each([1, 4, 8, 16])('bounds dispatch across %i logical clients without cross-talk', async (clients) => {
    for (const shared of [false, true]) {
      const ops = new PreviewOperations()
      const common = setup().scope.guest
      const contexts = Array.from({ length: clients }, (_, i) => {
        const { scope } = setup()
        scope.execution.id = 'client-' + i
        if (shared) scope.guest = common
        else scope.sessionId = 'session-' + i
        return scope
      })
      const served = Array<number>(clients).fill(0)
      let rejected = 0
      // Rotate arrival order. No implicit retries or queue when a guest is occupied.
      for (let offset = 0, batch = 0; offset < 100; offset += clients, batch++) {
        const ids = Array.from({ length: Math.min(clients, 100 - offset) }, (_, j) => (batch + j) % clients)
        const results = await Promise.allSettled(
          ids.map((id) => {
            const scope = contexts[id]
            return ops.dispatch(
              scope.guest,
              async () => {
                const token = ops.bind(scope)
                await Promise.resolve()
                ops.check(scope, token)
                if (clients > 1) expect(() => ops.check(contexts[(id + 1) % clients], token)).toThrow(/stale_target/)
                return scope.execution.id
              },
              1000
            )
          })
        )
        results.forEach((result, j) => {
          const id = ids[j]
          if (shared && j > 0) {
            expect(result.status).toBe('rejected')
            if (result.status === 'rejected') expect(result.reason.message).toMatch(/busy/)
            rejected++
          } else {
            expect(result).toEqual({ status: 'fulfilled', value: 'client-' + id })
            served[id]++
          }
          expect(ops.busy(contexts[id].guest)).toBe(false)
        })
      }
      expect(rejected).toBe(shared ? 100 - Math.ceil(100 / clients) : 0)
      expect(Math.max(...served) - Math.min(...served)).toBeLessThanOrEqual(1)
    }
  })

  it('isolates 16 concurrent owners including duplicate requests and cancellation', async () => {
    const ops = new PreviewOperations()
    const contexts = Array.from({ length: 16 }, (_, i) => {
      const { scope, input } = setup()
      scope.execution.id = 'agent-' + i
      input.targetToken = ops.bind(scope)
      return { scope, input }
    })
    const run = vi.fn()
    await Promise.all(
      contexts.map(async ({ scope, input }, i) => {
        const tasks = Array.from({ length: 10 }, () =>
          ops.once(scope, input, async () => {
            run()
            await Promise.resolve()
            ops.check(scope, input.targetToken)
            return i
          })
        )
        expect(() => ops.check(scope, contexts[(i + 1) % 16].input.targetToken)).toThrow(/stale_target/)
        if (i % 2 === 0) ops.invalidate(scope.guest)
        for (const task of tasks) {
          if (i % 2 === 0) await expect(task).rejects.toThrow(/stale_target/)
          else await expect(task).resolves.toBe(i)
        }
      })
    )
    expect(run).toHaveBeenCalledTimes(16)
  })
  it('polls a pending result without replay and rejects an old receipt on a new target', async () => {
    const { ops, scope, input } = setup()
    const finish = Promise.withResolvers<string>()
    const run = vi.fn(() => finish.promise)
    const task = ops.once(scope, input, run)
    const poll: PreviewRequest = {
      action: 'operationResult',
      operationId: input.operationId,
      targetToken: input.targetToken,
      expectedUrl: url
    }
    await expect(ops.poll(scope, poll)).resolves.toMatchObject({ state: 'pending' })
    await expect(ops.poll({ ...scope, execution: { ...scope.execution } }, poll)).rejects.toThrow(/stale_target/)
    finish.resolve('verified')
    await task
    await expect(ops.poll(scope, poll)).resolves.toBe('verified')
    await expect(ops.poll(scope, { ...poll, targetToken: ops.bind(scope) })).rejects.toThrow(/stale_target/)
    expect(run).toHaveBeenCalledTimes(1)
  })
  it('allows deferred waits only with scoped role and name', () => {
    vi.stubEnv('OXESPACE_BROWSER_AUTOMATION', '1')
    const { operationId, targetToken, expectedUrl } = setup().input
    const args = {
      action: 'waitFor',
      operationId,
      targetToken,
      expectedUrl,
      role: 'button',
      name: 'Salvar',
      condition: 'enabled',
      defer: true
    }
    validatePreview(args)
    expect(() => validatePreview({ ...args, role: 'button >> input' })).toThrow()
    expect(() => validatePreview({ ...args, defer: 'yes' })).toThrow()
    expect(() => validatePreview({ ...setup().input, defer: true })).toThrow()
  })
  it('advertises and accepts the full Browser contract without a feature flag', () => {
    vi.stubEnv('OXESPACE_BROWSER_AUTOMATION', undefined)
    const actions = previewSchema().action.enum
    expect(actions).toEqual([
      ...legacyActions, 'mediaState', 'mediaPlay', 'mediaPause', 'mediaSeek',
      'operationResult', 'locate', 'waitFor', 'selectOption', 'scrollElement', 'drag'
    ])
    expect(previewSchema()).toHaveProperty('operationId')
    for (const action of legacyActions) validatePreview({ action })
    validatePreview({ ...setup().input })
  })
  it.each(['0', 'off', '', 'unknown'])('keeps the original 17 actions with override %j', (value) => {
    vi.stubEnv('OXESPACE_BROWSER_AUTOMATION', value)
    expect(previewSchema().action.enum).toEqual(legacyActions)
    expect(legacyActions).toHaveLength(17)
    expect(previewSchema()).not.toHaveProperty('operationId')
    for (const action of legacyActions) validatePreview({ action })
    expect(() => validatePreview({ ...setup().input })).toThrow()
  })
  it('supports independent rollout of media and can disable it', () => {
    const { input } = setup()
    vi.stubEnv('OXESPACE_BROWSER_AUTOMATION', 'media')
    expect(enabledActions()).toEqual(['mediaState', 'mediaPlay', 'mediaPause', 'mediaSeek'])
    validatePreview({ ...input })
    vi.stubEnv('OXESPACE_BROWSER_AUTOMATION', '1')
    expect(enabledActions()).toContain('drag')
    vi.stubEnv('OXESPACE_BROWSER_AUTOMATION', 'off')
    expect(() => validatePreview({ ...input })).toThrow()
  })
  it.each([
    { seconds: -1 },
    { seconds: Infinity },
    { seconds: NaN },
    { ref: 'html' },
    { role: 'video' },
    { targetToken: '' },
    { operationId: ' ' },
    { frameUrl: url },
    { script: 'secret' },
    { workspaceRoot: 'hidden' }
  ])('rejects malformed input %j', (patch) => {
    vi.stubEnv('OXESPACE_BROWSER_AUTOMATION', '1')
    expect(() => validatePreview({ ...setup().input, ...patch })).toThrow()
  })
})
describe('Browser operation leases', () => {
  it('invalidates targets across executions, tabs, windows, sessions and document revisions', () => {
    const { ops, scope, input } = setup()
    for (const other of [
      { execution: { ...scope.execution } },
      { tabId: 'two' },
      { windowId: 2 },
      { sessionId: 'other' }
    ]) {
      expect(() => ops.check({ ...scope, ...other }, input.targetToken)).toThrow('stale_target')
    }
    const signal = ops.signal(scope.guest)
    ops.invalidate(scope.guest)
    expect(signal.aborted).toBe(true)
    expect(() => ops.check(scope, input.targetToken)).toThrow('stale_target')
  })
  it('expires grants to inspect a target, even if no other inspection took place', () => {
    vi.useFakeTimers()
    const { ops, scope, input } = setup()
    vi.advanceTimersByTime(300_001)
    expect(() => ops.check(scope, input.targetToken)).toThrow()
  })
  it('executes 10 duplicate requests exactly once, without leaking a previous response', async () => {
    const { ops, scope, input } = setup()
    const dispatch = vi.fn(async () => true)
    await Promise.all(Array.from({ length: 10 }, () => ops.once(scope, input, dispatch)))
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(() => ops.once(scope, { ...input, seconds: 1 }, dispatch)).toThrow('operationId')
    ops.invalidate(scope.guest)
    expect(() => ops.once(scope, input, dispatch)).toThrow('stale_target')
  })
  it('keeps a timed-out guest isolated until its pending operation actually settles', async () => {
    vi.useFakeTimers()
    const {
      ops,
      scope: { guest }
    } = setup()
    let finish!: () => void
    const run = ops.dispatch(
      guest,
      () =>
        new Promise<void>((r) => {
          finish = r
        }),
      500
    )
    const rejection = expect(run).rejects.toThrow('unknown_outcome')
    await vi.advanceTimersByTimeAsync(501)
    await rejection
    await expect(ops.dispatch(guest, async () => true, 10)).rejects.toThrow('busy')
    finish()
    await Promise.resolve()
    expect(ops.busy(guest)).toBe(false)
  })
  it.each([1, 4, 8, 16])('bounds work with %i concurrent clients', async (n) => {
    const {
      ops,
      scope: { guest }
    } = setup()
    for (let i = 0; i < 100; i++) {
      const group = await Promise.allSettled(Array.from({ length: n }, () => ops.dispatch(guest, async () => i, 500)))
      expect(group.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      expect(ops.busy(guest)).toBe(false)
    }
  })
  it('keeps a grant from authorizing a different pane or action class in the workspace', async () => {
    const grants = new PreviewGrants()
    const ask = vi.fn(async () => true)
    const request = { previewSessionId: 'test', url, action: 'mediaPlay', principal: 'p1', ask }
    await grants.authorize(request)
    await grants.authorize(request)
    expect(ask).toHaveBeenCalledTimes(1)
    await grants.authorize({ ...request, principal: 'p2' })
    await grants.authorize(request)
    await grants.authorize({ ...request, confirmOnce: true })
    expect(ask).toHaveBeenCalledTimes(3)
  })
})
