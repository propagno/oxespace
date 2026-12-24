// OXE-549 · The Thread render worker (a second V8 isolate, ~25 MB of renderer memory) is given back when OxeChat stays
// hidden, and warms again when it is shown. Behavioural, over the frozen OXE-125 worker stub.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  noteThreadViewShown,
  RELEASE_HIDDEN_MS,
  requestThreadTree,
  resetThreadRenderClientForTest
} from '../src/components/Threads/threadRenderClient'
import { installStubWorker, StubWorker } from './oxe160/oxe125/render-worker-stub'

const workers = (): StubWorker[] => StubWorker.all.filter(worker => /threadRender/.test(worker.url))

beforeEach(() => {
  vi.useFakeTimers()
  installStubWorker()
  resetThreadRenderClientForTest()
})
afterEach(() => { resetThreadRenderClientForTest(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('OXE-549 · the render worker follows OxeChat', () => {
  it('OxeChat hidden for RELEASE_HIDDEN_MS ends the worker; shown again before that keeps it', () => {
    requestThreadTree('# one', () => undefined)
    expect(workers()).toHaveLength(1)
    const terminate = vi.spyOn(workers()[0], 'terminate')
    noteThreadViewShown(false)
    vi.advanceTimersByTime(RELEASE_HIDDEN_MS - 1)
    noteThreadViewShown(true)
    vi.advanceTimersByTime(RELEASE_HIDDEN_MS * 2)
    expect(terminate).not.toHaveBeenCalled()
    noteThreadViewShown(false)
    vi.advanceTimersByTime(RELEASE_HIDDEN_MS)
    expect(terminate).toHaveBeenCalledTimes(1)
  })

  it('an answer still waiting when the worker ends is parsed on the main thread, and a hidden view starts no worker', () => {
    const results: unknown[] = []
    requestThreadTree('first', () => undefined)
    requestThreadTree('**waiting**', tree => results.push(tree))
    // The worker is up (it answered its first request), so nothing parses this one at boot: it waits for the worker.
    workers()[0].reply({ id: workers()[0].posted[0].id, tree: { type: 'root', children: [] } })
    vi.advanceTimersByTime(100)
    expect(results).toHaveLength(0)
    noteThreadViewShown(false)
    vi.advanceTimersByTime(RELEASE_HIDDEN_MS)
    expect(results).toHaveLength(1)
    // Hidden: a new answer (a background conversation streaming) is parsed here, no worker is started for it.
    const late: unknown[] = []
    requestThreadTree('*late*', tree => late.push(tree))
    expect(late).toHaveLength(1)
    expect(workers()).toHaveLength(1)
  })

  it('shown again after a release, the worker warms as on the first open: no worker until an answer past the budget needs one', () => {
    requestThreadTree('# one', () => undefined)
    noteThreadViewShown(false)
    vi.advanceTimersByTime(RELEASE_HIDDEN_MS)
    expect(workers()).toHaveLength(1)
    noteThreadViewShown(true)
    // OXE-511: warming starts no worker on a timer (its start grew the main process inside the gate recheck).
    vi.advanceTimersByTime(60_000)
    expect(workers()).toHaveLength(1)
    requestThreadTree('word '.repeat(7_000), () => undefined)
    expect(workers()).toHaveLength(2)
  })

  it('a session that never shows OxeChat never starts the worker', () => {
    noteThreadViewShown(false)
    vi.advanceTimersByTime(RELEASE_HIDDEN_MS * 2)
    expect(workers()).toHaveLength(0)
  })
})
