// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { ScheduleStore } from '../../electron/main/services/schedules/schedule-store'
import { Scheduler, type SchedulerDeps } from '../../electron/main/services/schedules/scheduler'
import { EventTriggerDispatcher } from '../../electron/main/services/schedules/event-triggers'
import { SCHEDULE_LIMITS, type ScheduleInput } from '../../shared/schedule'

const origin = new Date(2026, 1, 3, 10).getTime()
const input: ScheduleInput = {
  name: 'Review', projectId: 'p1', rootPath: '/test', provider: 'claude',
  access: 'read-only', prompt: 'Review', rule: { kind: 'event', eventType: 'ci-failed' }
}
let db: AppDatabase
const schedulers: Scheduler[] = []
afterEach(() => {
  for (const scheduler of schedulers.splice(0)) scheduler.stop()
  db.close()
  vi.useRealTimers()
})

function setup(start: SchedulerDeps['start']) {
  db = openInMemoryDatabase()
  const store = new ScheduleStore(db)
  let now = origin
  const interrupt = vi.fn(async () => undefined)
  const create = () => {
    const scheduler = new Scheduler({
      store, now: () => now, lifecycle: 'managed', start, interrupt, busy: async () => false, knownProject: () => true
    })
    schedulers.push(scheduler)
    return scheduler
  }
  return { scheduler: create(), create, store, interrupt, at: (value: number) => { now = value } }
}

describe('schedule admission and recovery', () => {
  it('claims a CI event before the executor responds', async () => {
    const start = vi.fn(async () => ({ threadId: 'one' }))
    const { scheduler, store } = setup(start)
    scheduler.save(input)
    const dispatcher = new EventTriggerDispatcher({ scheduler, store, now: () => origin })
    const dispatch = () => dispatcher.dispatch({ eventType: 'ci-failed', eventKey: 'ci-failed:1234' })
    const decisions = (await Promise.all(Array.from({ length: 10 }, dispatch))).flat()
    expect(start).toHaveBeenCalledOnce()
    expect(decisions.filter(item => item.accepted)).toHaveLength(1)
    expect(decisions.find(item => !item.accepted)?.reason).toBe('duplicate')
  })

  it('requires review requests to the viewer and ignores PR title changes', async () => {
    const start = vi.fn(async () => ({ threadId: 'one' }))
    const { scheduler, store } = setup(start)
    scheduler.save({ ...input, rule: { kind: 'event', eventType: 'pr-review-requested' } })
    const pr = { number: 12, headRefName: 'feature', title: 'test', headRefOid: 'a'.repeat(40), requestedForViewer: false }
    const dispatcher = new EventTriggerDispatcher({ scheduler, store, provider: { listReviewRequestedPrs: async () => [pr] } })
    expect(await dispatcher.pollOnce()).toEqual([])
    pr.requestedForViewer = true
    expect((await dispatcher.pollOnce())[0].accepted).toBe(true)
    pr.title = 'another title'
    expect((await dispatcher.pollOnce())[0].reason).toBe('duplicate')
    expect(start).toHaveBeenCalledOnce()
  })

  it('rejects impossible cron dates but permits the next leap year', () => {
    const { scheduler } = setup(async () => ({ threadId: 'one' }))
    const save = (expression: string) => scheduler.save({ ...input, rule: { kind: 'cron', expression } })
    expect(() => save('0 9 31 2 *')).toThrow()
    expect(save('0 9 29 2 *').nextRunAt).toBe(new Date(2028, 1, 29, 9).getTime())
  })

  it('reserves a due date once under saturation and drains it only once', async () => {
    const start = vi.fn(async () => ({ threadId: 'one' }))
    const { scheduler, at, store } = setup(start)
    scheduler.setMaxConcurrent(1)
    const blocker = await scheduler.runNow(scheduler.save(input).id)
    const due = origin + 3600000
    const timed = scheduler.save({ ...input, rule: { kind: 'once', at: due } })
    at(due)
    for (let i = 0; i < 65; i++) await scheduler.tick()
    expect(scheduler.runs(timed.id).map(run => run.outcome)).toEqual(['queued'])
    expect(store.get(timed.id)?.nextRunAt).toBeNull()
    scheduler.setPaused(true)
    await scheduler.completeRun(blocker.id)
    expect(start).toHaveBeenCalledOnce()
    scheduler.setPaused(false)
    await scheduler.tick()
    expect(start).toHaveBeenCalledTimes(2)
    expect(scheduler.runs(timed.id).map(run => run.outcome)).toEqual(['running'])
  })

  it('keeps daily quota after discards and history pruning, and resets at local midnight', async () => {
    const start = vi.fn(async () => ({ threadId: 'one' }))
    const { scheduler, store, at } = setup(start)
    const id = scheduler.save(input).id
    const dispatcher = new EventTriggerDispatcher({ scheduler, store, now: () => origin })
    for (let i = 0; i < 65; i++) {
      const [decision] = await dispatcher.dispatch({ eventType: 'ci-failed', eventKey: 'ci:' + i })
      if (decision.run) {
        await scheduler.completeRun(decision.run.id)
        await scheduler.discardRun(decision.run.id)
      }
    }
    expect(start).toHaveBeenCalledTimes(SCHEDULE_LIMITS.runsPerDay)
    expect(scheduler.runs(id)).toHaveLength(SCHEDULE_LIMITS.history)
    await expect(scheduler.runNow(id)).rejects.toMatchObject({ code: 'limit' })
    at(new Date(2026, 1, 4).getTime())
    await expect(scheduler.runNow(id)).resolves.toMatchObject({ outcome: 'running' })
  })

  it('marks uncertain rows interrupted on restart, retaining thread and event identity without replay', async () => {
    const start = vi.fn(async () => ({ threadId: 'one' }))
    const { scheduler, store, create } = setup(start)
    const id = scheduler.save(input).id
    scheduler.setMaxConcurrent(1)
    const first = await scheduler.triggerEventRun(id, { eventKey: 'ci:1' })
    await scheduler.completeRun(first.id, { status: 'waiting_approval' })
    await scheduler.triggerEventRun(id, { eventKey: 'ci:2' })
    scheduler.stop()
    const restored = create()
    restored.start()
    await restored.tick()
    expect(restored.runs(id).map(row => row.errorCode)).toEqual(['INTERRUPTED', 'INTERRUPTED'])
    expect(store.getRun(first.id)?.threadId).toBe('one')
    expect(store.hasEventKey(id, 'ci:2')).toBe(true)
    expect(start).toHaveBeenCalledOnce()
  })

  it('counts startup against the deadline and ignores late start and completion signals', async () => {
    vi.useFakeTimers()
    const { scheduler, store, interrupt } = setup(async () => {
      await new Promise(resolve => setTimeout(resolve, 3000))
      return { threadId: 'late' }
    })
    const id = scheduler.save({ ...input, timeoutMs: 1500 }).id
    const pending = scheduler.runNow(id)
    await vi.advanceTimersByTimeAsync(1600)
    const run = await pending
    expect(run.outcome).toBe('timed_out')
    await vi.advanceTimersByTimeAsync(2000)
    expect(interrupt).toHaveBeenCalledWith('late')
    await scheduler.completeRun(run.id)
    expect(store.getRun(run.id)?.outcome).toBe('timed_out')
  })
})
