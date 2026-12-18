import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ThreadSnapshot } from '../../shared/types/thread'
import { ThreadMessageRow } from '../../src/components/Threads/ThreadMessageRow'
import { ThreadMarkdown } from '../../src/components/Threads/ThreadMarkdown'
import { getCachedThreadTree, MARKDOWN_CACHE_BYTES, markdownCacheMetrics, noteThreadViewShown, RELEASE_HIDDEN_MS, requestThreadTree, resetThreadRenderClientForTest } from '../../src/components/Threads/threadRenderClient'
import { observeThreadTiming, threadTiming } from '../../src/lib/threadTiming'
import { cacheThreadSnapshot, INACTIVE_SNAPSHOT_BYTES, retainThreadSnapshots, snapshotCacheMetrics } from '../../src/store/threadSnapshotCache'
import { installStubWorker, renderWorker } from '../oxe160/oxe125/render-worker-stub'

afterEach(() => {
  cleanup()
  resetThreadRenderClientForTest()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function snapshot(id: string, text = 'Hello'): ThreadSnapshot {
  return { thread: { id, provider: 'claude' } as ThreadSnapshot['thread'], events: [{ id, type: 'message', role: 'assistant', text }] }
}

describe('OxeChat renderer budgets', () => {
  it('budgets only inactive histories and keeps the split panes, including after trimming', () => {
    const large = 'x'.repeat(INACTIVE_SNAPSHOT_BYTES / 3)
    const pinned = ['a', 'b']
    const snapshots = { a: snapshot('a', large), b: snapshot('b', large), c: snapshot('c', large) }
    const cache = cacheThreadSnapshot({ snapshots, order: ['a', 'b', 'c'], pinned }, snapshot('d', large))
    expect(cache.order).toEqual(['d', 'a', 'b'])
    expect(snapshotCacheMetrics().estimatedIdleBytes).toBeLessThan(INACTIVE_SNAPSHOT_BYTES)
    const trimmed = retainThreadSnapshots({ ...cache, pinned }, new Set(cache.order), INACTIVE_SNAPSHOT_BYTES / 4)
    expect(trimmed.order).toEqual(['a', 'b'])
    expect(trimmed.snapshots.b).toBe(snapshots.b)
    expect(snapshotCacheMetrics().estimatedIdleBytes).toBe(0)
  })

  it('evicts the least recently used trees by estimated bytes and releases idle trees on hide', () => {
    vi.useFakeTimers()
    installStubWorker()
    function load(text: string): void {
      requestThreadTree(text, () => undefined)
      const worker = renderWorker()!
      worker.reply({ id: worker.posted.at(-1)!.id, tree: { type: 'root', children: [{ type: 'text', value: text.repeat(3_000_000) }] } })
    }
    load('a')
    load('b')
    expect(getCachedThreadTree('a')).toBeDefined()
    load('c')
    expect(getCachedThreadTree('b')).toBeUndefined()
    expect(markdownCacheMetrics().estimatedBytes).toBeLessThanOrEqual(MARKDOWN_CACHE_BYTES)
    expect(markdownCacheMetrics().evictions).toBe(1)
    const trim = vi.fn()
    noteThreadViewShown(false, trim)
    noteThreadViewShown(true)
    vi.advanceTimersByTime(RELEASE_HIDDEN_MS)
    expect(trim).not.toHaveBeenCalled()
    expect(getCachedThreadTree('a')).toBeDefined()
    noteThreadViewShown(false, trim)
    vi.advanceTimersByTime(RELEASE_HIDDEN_MS)
    expect(trim).toHaveBeenCalledOnce()
    expect(markdownCacheMetrics()).toMatchObject({ estimatedBytes: 0, entries: 0, evictions: 3 })
  })

  it('delivers a non-cacheable settled answer without a second worker request', () => {
    installStubWorker()
    const view = render(<ThreadMarkdown text="answer" streaming />)
    view.rerender(<ThreadMarkdown text="answer" />)
    const worker = renderWorker()!
    const request = worker.posted.find(post => post.text === 'answer')!
    worker.reply({ id: request.id, tree: { type: 'root', children: [{ type: 'text', value: 'settled answer' }], sizeHint: 'x'.repeat(MARKDOWN_CACHE_BYTES) } })
    expect(view.container.textContent).toContain('settled answer')
    expect(worker.posted.filter(post => post.text === 'answer')).toHaveLength(1)
    expect(markdownCacheMetrics().rejected).toBe(1)
    expect(getCachedThreadTree('answer')).toBeUndefined()
  })

  it('skips committed cards on unrelated snapshots and updates a changed message', () => {
    const stop = observeThreadTiming(() => undefined)
    try {
      const data = snapshot('a')
      const props = { event: data.events[0], turnEvents: data.events, snapshot: data, copied: false, running: true, pending: false,
        quickReplies: [], action: vi.fn(), onCopy: vi.fn(), onQuickReply: vi.fn() } as Parameters<typeof ThreadMessageRow>[0]
      const view = render(<ThreadMessageRow {...props} />)
      expect(threadTiming?.rowCommits().assistant).toBe(1)
      for (let i = 0; i < 25; i++) {
        view.rerender(<ThreadMessageRow {...props} snapshot={{ ...data, events: [...data.events, ...snapshot(String(i)).events] }} />)
      }
      expect(threadTiming?.rowCommits().assistant).toBe(1)
      view.rerender(<ThreadMessageRow {...props} event={{ ...props.event, text: 'changed' }} />)
      expect(view.container.textContent).toContain('changed')
      expect(threadTiming?.rowCommits().assistant).toBe(2)
    } finally { stop() }
  })
})
