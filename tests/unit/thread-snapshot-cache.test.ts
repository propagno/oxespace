import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThreadSnapshotCache } from '../../electron/main/services/conversation/thread-snapshot-cache'
import type { ThreadSnapshot } from '../../shared/types/thread'

const snapshot = (id: string): ThreadSnapshot => ({ thread: { id } as ThreadSnapshot['thread'], events: [] })

describe('ThreadSnapshotCache', () => {
  const held = new Set<string>()
  let cache: ThreadSnapshotCache
  beforeEach(() => { vi.useFakeTimers(); held.clear(); cache = new ThreadSnapshotCache(id => held.has(id)) })
  afterEach(() => { cache.close(); vi.useRealTimers() })

  it('drops a recently touched idle history on a pressured sweep but preserves active work', async () => {
    const pressure = await import('../../electron/main/services/resource-pressure')
    const low = vi.spyOn(pressure, 'lowHeadroom').mockReturnValue(true)
    try {
      held.add('active')
      for (const id of ['active', 'idle']) { cache.set(id, snapshot(id)); cache.touch(id); cache.trim() }
      vi.advanceTimersByTime(29_000)
      cache.touch('idle')
      expect(low).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1000)
      expect([...cache.keys()]).toEqual(['active'])
    } finally { low.mockRestore() }
  })

  it('keeps only the most recent idle conversation', () => {
    for (const id of ['a', 'b', 'c']) { cache.set(id, snapshot(id)); cache.touch(id); cache.trim() }
    expect([...cache.keys()]).toEqual(['c'])
  })

  it('never drops a conversation with work in flight', () => {
    held.add('a')
    for (const id of ['a', 'b', 'c']) { cache.set(id, snapshot(id)); cache.touch(id); cache.trim() }
    expect([...cache.keys()].sort()).toEqual(['a', 'c'])
  })

  it('releases an idle conversation after the idle time without another read', () => {
    cache.set('a', snapshot('a')); cache.touch('a'); cache.trim()
    vi.advanceTimersByTime(29_000)
    expect(cache.has('a')).toBe(true)
    vi.advanceTimersByTime(1_000)
    expect(cache.has('a')).toBe(false)
  })

  it('restarts idle time on read when memory is available', async () => {
    const pressure = await import('../../electron/main/services/resource-pressure')
    const low = vi.spyOn(pressure, 'lowHeadroom').mockReturnValue(false)
    try {
      cache.set('a', snapshot('a')); cache.touch('a'); cache.trim()
      vi.advanceTimersByTime(20_000)
      cache.touch('a')
      vi.advanceTimersByTime(20_000)
      cache.trim()
      expect(low).toHaveBeenCalledOnce()
      expect(cache.has('a')).toBe(true)
      vi.advanceTimersByTime(10_000)
      cache.trim()
      expect(cache.has('a')).toBe(false)
    } finally { low.mockRestore() }
  })

  it('stops its timer when closed', () => {
    cache.set('a', snapshot('a')); cache.trim()
    cache.close()
    expect(vi.getTimerCount()).toBe(0)
  })
})
