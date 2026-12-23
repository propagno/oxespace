// OXE-549 · After a burst of answers the Thread render worker is replaced by a fresh one, warmed in the background:
// nothing asked for is lost or answered twice across the swap. Behavioural, over the frozen OXE-125 worker stub.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  noteThreadViewShown,
  RECYCLE_IDLE_MS,
  RECYCLE_MIN_INTERVAL_MS,
  RECYCLE_MIN_WORK_CHARS,
  requestThreadTree,
  resetThreadRenderClientForTest
} from '../src/components/Threads/threadRenderClient'
import { installStubWorker, StubWorker } from './oxe160/oxe125/render-worker-stub'

const workers = (): StubWorker[] => StubWorker.all.filter(worker => /threadRender/.test(worker.url))
const tree = (label: string) => ({ type: 'root', children: [{ type: 'text', value: label }] })
const BIG = (tag: string): string => `${tag}\n\n${'x'.repeat(RECYCLE_MIN_WORK_CHARS + 1)}`
const lastPostedId = (worker: StubWorker): number => worker.posted[worker.posted.length - 1].id

beforeEach(() => {
  vi.useFakeTimers()
  installStubWorker()
  resetThreadRenderClientForTest()
})
afterEach(() => { resetThreadRenderClientForTest(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('OXE-549 · recycling the render worker', () => {
  it('a fresh worker takes over after a burst; an answer in flight on the old one is answered once, the next goes to the new one', () => {
    const a = vi.fn(), b = vi.fn(), c = vi.fn()
    requestThreadTree(BIG('a'), a)
    const [first] = workers()
    first.reply({ id: lastPostedId(first), tree: tree('a') })
    expect(a).toHaveBeenCalledTimes(1)
    const terminate = vi.spyOn(first, 'terminate')

    vi.advanceTimersByTime(RECYCLE_IDLE_MS)
    expect(workers()).toHaveLength(2)
    const second = workers()[1]
    expect(second.posted).toEqual([{ id: 0, text: '' }])

    // Asked for while the fresh one boots: still the old worker's.
    requestThreadTree('# during', b)
    const duringId = lastPostedId(first)
    expect(first.posted[first.posted.length - 1]).toMatchObject({ text: '# during' })
    second.reply({ id: 0, tree: tree('ping') })
    // Ready, but the old one has an answer in flight: no swap yet.
    expect(terminate).not.toHaveBeenCalled()
    first.reply({ id: duringId, tree: tree('during') })
    expect(b).toHaveBeenCalledTimes(1)
    expect(terminate).toHaveBeenCalledTimes(1)
    // A late echo from the old worker changes nothing.
    first.reply({ id: duringId, tree: tree('during again') })
    expect(b).toHaveBeenCalledTimes(1)

    requestThreadTree('# after', c)
    expect(second.posted[second.posted.length - 1]).toMatchObject({ text: '# after' })
    expect(first.posted.some(message => message.text === '# after')).toBe(false)
    second.reply({ id: lastPostedId(second), tree: tree('after') })
    expect(c).toHaveBeenCalledTimes(1)
    expect(c).toHaveBeenCalledWith(tree('after'))
  })

  it('at most one recycle per RECYCLE_MIN_INTERVAL_MS', () => {
    requestThreadTree(BIG('a'), () => undefined)
    workers()[0].reply({ id: lastPostedId(workers()[0]), tree: tree('a') })
    vi.advanceTimersByTime(RECYCLE_IDLE_MS)
    workers()[1].reply({ id: 0, tree: tree('ping') })
    expect(workers()).toHaveLength(2)
    // A second big burst right away on the new worker.
    requestThreadTree(BIG('b'), () => undefined)
    workers()[1].reply({ id: lastPostedId(workers()[1]), tree: tree('b') })
    vi.advanceTimersByTime(RECYCLE_IDLE_MS)
    expect(workers()).toHaveLength(2)
    vi.advanceTimersByTime(RECYCLE_MIN_INTERVAL_MS - RECYCLE_IDLE_MS)
    expect(workers()).toHaveLength(3)
  })

  it('small answers never make the worker churn', () => {
    for (let i = 0; i < 20; i++) {
      requestThreadTree(`# reply ${i}`, () => undefined)
      workers()[0].reply({ id: lastPostedId(workers()[0]), tree: tree(String(i)) })
      vi.advanceTimersByTime(RECYCLE_IDLE_MS * 2)
    }
    expect(workers()).toHaveLength(1)
  })

  it('OxeChat hidden: no recycle, and the release ends the worker', () => {
    requestThreadTree(BIG('a'), () => undefined)
    const [first] = workers()
    first.reply({ id: lastPostedId(first), tree: tree('a') })
    const terminate = vi.spyOn(first, 'terminate')
    noteThreadViewShown(false)
    vi.advanceTimersByTime(RECYCLE_IDLE_MS * 3)
    expect(workers()).toHaveLength(1)
    vi.advanceTimersByTime(60_000)
    expect(terminate).toHaveBeenCalledTimes(1)
  })
})
