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
  it.each(['revoke', 'endSession'] as const)('isolates pending prompts after %s on the same origin', async end => {
    const grants = new PreviewGrants()
    const answers: Array<(answer: boolean) => void> = []
    const ask = vi.fn(() => new Promise<boolean>(resolve => { answers.push(resolve) }))
    const input = { previewSessionId: 'one', principal: 'agent', action: 'click', url, ask }
    const first = grants.authorize(input)
    const joined = grants.authorize(input)
    grants[end]('one')
    const fresh = grants.authorize(input)
    expect(ask).toHaveBeenCalledTimes(2)
    answers[0](true)
    expect(await Promise.all([first, joined])).toEqual([false, false])
    const stillFresh = grants.authorize(input)
    expect(ask).toHaveBeenCalledTimes(2)
    answers[1](true)
    expect(await Promise.all([fresh, stillFresh])).toEqual([true, true])
  })

  it('does not follow a redirect approved after revocation', async () => {
    const grants = new PreviewGrants()
    let answer!: (value: boolean) => void
    const result = grants.checkNavigation({
      previewSessionId: 'one', from: url, to: 'https://example.org/', cause: 'redirect',
      ask: () => new Promise<boolean>(resolve => { answer = resolve })
    })
    grants.revoke('one')
    answer(true)
    await expect(result).resolves.toBe(false)
  })

  it('shares concurrent session requests, never one-time decisions',async()=>{
    const grants=new PreviewGrants()
    const ask=vi.fn(async()=>true)
    const input={previewSessionId:'a',principal:'t1',action:'click',url,ask}
    expect(await Promise.all([grants.authorize(input),grants.authorize(input)])).toEqual([true,true])
    expect(ask).toHaveBeenCalledTimes(1)
    await Promise.all([1,2].map(()=>grants.authorize({...input,confirmOnce:true})))
    expect(ask).toHaveBeenCalledTimes(3)
    await grants.authorize({...input,principal:'t2'})
    expect(ask).toHaveBeenCalledTimes(4)
  })

  it('coalesces only an explicit external session for the same execution and origin', async () => {
    const grants = new PreviewGrants()
    const ask = vi.fn(async () => 'session' as const)
    const input = { previewSessionId: 'a', principal: 't1', action: 'hover', url: 'https://example.org/', routineFullAccess: true, ask }
    expect(await Promise.all([grants.authorize(input), grants.authorize({ ...input, action: 'scroll' })])).toEqual([true, true])
    expect(ask).toHaveBeenCalledOnce()
    await grants.authorize({ ...input, principal: 't2' })
    await grants.authorize({ ...input, url: 'https://example.org:8443/' })
    await grants.authorize({ ...input, confirmOnce: true })
    expect(ask).toHaveBeenCalledTimes(4)
  })

  it('does not propagate a one-off approval to the next concurrent action', async () => {
    const grants = new PreviewGrants()
    const ask = vi.fn(async () => false as boolean | 'once').mockResolvedValueOnce('once')
    const input = { previewSessionId: 'a', principal: 't1', action: 'hover', url, ask }
    expect(await Promise.all([grants.authorize(input), grants.authorize({ ...input, action: 'scroll' })])).toEqual([true, false])
    expect(ask).toHaveBeenCalledTimes(2)
    expect(grants.list('a')).toEqual([])
  })

  it('shares a session across routine actions only, and ignores delayed answers after a refusal', async () => {
    const grants = new PreviewGrants()
    let decide!: (allowed: boolean) => void
    const ask = vi.fn(() => new Promise<boolean>(resolve => { decide = resolve }))
    const input = { previewSessionId:'owner', principal:'agent', action:'hover', url, ask }
    const hover = grants.authorize(input)
    const scroll = grants.authorize({...input,action:'scroll'})
    expect(ask).toHaveBeenCalledOnce()
    expect(await grants.authorize({...input,confirmOnce:true,ask:async()=>false})).toBe(false)
    decide(true)
    expect(await Promise.all([hover,scroll])).toEqual([false,false])
    expect(grants.list('owner')).toEqual([])
  })

  it('validates additive selectors, writes and their receipts',()=>{
    const {input}=setup()
    const common={targetToken:input.targetToken,expectedUrl:url,operationId:'submit'}
    const click={...common,action:'click',ref:'e1',expectRole:'heading',expectName:'OK',expectCondition:'visible'}
    expect(()=>validatePreview(click)).not.toThrow()
    expect(()=>validatePreview({...click,expectRole:undefined})).toThrow()
    expect(()=>validatePreview({...click,operationId:''})).toThrow()
    expect(()=>validatePreview({...common,action:'typeText',ref:'e2',text:'x'.repeat(129)})).toThrow()
    expect(()=>validatePreview({...common,action:'locate',by:'label',name:'Pesquisar'})).not.toThrow()
    expect(()=>validatePreview({...common,action:'locate',by:'label',name:'Email',role:'button'})).toThrow()
    expect(()=>validatePreview({...common,action:'diagnostics',text:'extra'})).toThrow()
  })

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

  it.each(['before', 'during'])('isolates 16 concurrent owners with duplicates and cancellation %s dispatch', async phase => {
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
            run(i)
            await Promise.resolve()
            ops.check(scope, input.targetToken)
            return i
          })
        )
        expect(() => ops.check(scope, contexts[(i + 1) % 16].input.targetToken)).toThrow(/stale_target/)
        if (phase === 'during') await Promise.resolve()
        if (i % 2 === 0) ops.invalidate(scope.guest)
        for (const task of tasks) {
          if (i % 2 === 0) await expect(task).rejects.toThrow(/stale_target/)
          else await expect(task).resolves.toBe(i)
        }
      })
    )
    const dispatched = contexts.map((_, i) => i).filter(i => phase === 'during' || i % 2 !== 0)
    expect(run.mock.calls).toEqual(dispatched.map(i => [i]))
  })
  it('polls a pending result without replay and rejects an old receipt on a new target', async () => {
    const { ops, scope, input } = setup()
    let finish!: (value: string) => void
    const pending = new Promise<string>(resolve => { finish = resolve })
    const run = vi.fn(() => pending)
    const task = ops.once(scope, input, run)
    const poll: PreviewRequest = {
      action: 'operationResult',
      operationId: input.operationId,
      targetToken: input.targetToken,
      expectedUrl: url
    }
    await expect(ops.poll(scope, poll)).resolves.toMatchObject({ state: 'pending' })
    await expect(ops.poll({ ...scope, execution: { ...scope.execution } }, poll)).rejects.toThrow(/stale_target/)
    finish('verified')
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
      'operationResult', 'locate', 'waitFor', 'selectOption', 'scrollElement', 'drag', 'focus', 'doubleClick', 'check', 'uncheck', 'typeText', 'diagnostics'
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
  it('drops a queued operation invalidated before its first dispatch', async () => {
    const { ops, scope, input } = setup()
    const run = vi.fn(async () => true)
    const pending = ops.once(scope, input, run)
    ops.invalidate(scope.guest)
    await expect(pending).rejects.toThrow('stale_target')
    expect(run).not.toHaveBeenCalled()
  })

  it.each(['pause', 'execution'])('releases the caller immediately on %s cancellation without replay', async source => {
    vi.useFakeTimers()
    const { ops, scope: { guest } } = setup()
    const life = new AbortController()
    let finish!: () => void
    const pending = ops.dispatch(guest, () => new Promise<void>(resolve => { finish = resolve }), 8000, life.signal)
    if (source === 'pause') ops.invalidate(guest)
    else life.abort()
    const outcome = pending.catch((error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(1)
    const result = await Promise.race([outcome, Promise.resolve('still waiting')])
    expect(ops.busy(guest)).toBe(true)
    finish()
    await outcome
    await Promise.resolve()
    expect(result).toMatch(/cancelled/)
    expect(vi.getTimerCount()).toBe(0)
    expect(ops.busy(guest)).toBe(false)
  })

  it('a late completion from a discarded document cannot unlock a new operation', async () => {
    vi.useFakeTimers()
    const { ops, scope: { guest } } = setup()
    let finishOld!: () => void
    let finishNew!: () => void
    const run = () => ops.dispatch(guest, () => new Promise<void>(resolve => { finishOld = resolve }), 10)
    const old = run().catch(() => undefined)
    await vi.advanceTimersByTimeAsync(11)
    await old
    ops.invalidate(guest, true)
    const next = ops.dispatch(guest, () => new Promise<void>(resolve => { finishNew = resolve }), 10).catch(() => undefined)
    await vi.advanceTimersByTimeAsync(11)
    await next
    finishOld()
    await Promise.resolve()
    expect(ops.busy(guest)).toBe(true)
    finishNew()
    await Promise.resolve()
    expect(ops.busy(guest)).toBe(false)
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
