// OXE-549 · The Thread render worker gives its young generation back once a burst of answers is over.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createIdleCollector, IDLE_COLLECT_MS } from '../src/workers/renderWorkerIdleCollect'

afterEach(() => { vi.useRealTimers() })

describe('OXE-549 · idle collection in the render worker', () => {
  it('one memory-reducing collection IDLE_COLLECT_MS after the last answer of a burst, not one per answer', () => {
    vi.useFakeTimers()
    const gc = vi.fn()
    const idle = createIdleCollector({ gc })
    for (let i = 0; i < 5; i++) { idle.noteWork(); vi.advanceTimersByTime(IDLE_COLLECT_MS - 100) }
    expect(gc).not.toHaveBeenCalled()
    vi.advanceTimersByTime(100)
    expect(gc).toHaveBeenCalledTimes(1)
    expect(gc).toHaveBeenCalledWith({ type: 'major', execution: 'sync', flavor: 'last-resort' })
    vi.advanceTimersByTime(IDLE_COLLECT_MS * 10)
    expect(gc).toHaveBeenCalledTimes(1)
    idle.noteWork()
    vi.advanceTimersByTime(IDLE_COLLECT_MS)
    expect(gc).toHaveBeenCalledTimes(2)
  })

  it('a V8 that refuses the options still collects, and a window without gc schedules nothing', () => {
    vi.useFakeTimers()
    const calls: unknown[] = []
    const strict = vi.fn((options?: unknown) => { calls.push(options); if (options) throw new Error('unknown option') })
    const idle = createIdleCollector({ gc: strict })
    idle.noteWork()
    vi.advanceTimersByTime(IDLE_COLLECT_MS)
    expect(calls).toEqual([{ type: 'major', execution: 'sync', flavor: 'last-resort' }, undefined])
    const setTimer = vi.fn(setTimeout)
    const none = createIdleCollector({ gc: undefined, setTimer: setTimer as never })
    none.noteWork()
    expect(setTimer).not.toHaveBeenCalled()
  })

  it('dispose cancels a pending collection', () => {
    vi.useFakeTimers()
    const gc = vi.fn()
    const idle = createIdleCollector({ gc })
    idle.noteWork()
    idle.dispose()
    vi.advanceTimersByTime(IDLE_COLLECT_MS * 2)
    expect(gc).not.toHaveBeenCalled()
  })
})
