import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { syncThreadChanges } from '../../src/app/threadChangeSync'
import { useThreadStore } from '../../src/store/thread.store'
import type { ConversationThread } from '../../shared/types/thread'

const row = (id: string) => ({ id, title: id, status: 'running', updatedAt: 1 } as ConversationThread)
const initial = useThreadStore.getState()
let notify: (event: { threadId: string; status?: string }) => void
let stop: () => void
const list = vi.fn(async (ids: string[]): Promise<ConversationThread[]> => ids.map(id => ({ ...row(id), status: 'idle' as const })))
const read = vi.fn()
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('oxe', { thread: { read, list, onChanged: (fn: typeof notify) => { notify = fn } } })
  useThreadStore.setState({ selectedId: 'a', secondaryId: 'b', threads: ['a','b','c','d'].map(row),
    snapshot: null, snapshotCache: { c: { thread: row('c'), events: [] } }, snapshotCacheOrder: ['c'] })
  stop = syncThreadChanges()
})
afterEach(() => {
  stop()
  useThreadStore.setState(initial, true)
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.clearAllMocks()
})

it('coalesces hidden updates into one catalog query and drops obsolete cached windows', async () => {
  for (const threadId of ['c','d','c']) notify({ threadId, status: 'idle' })
  await vi.advanceTimersByTimeAsync(55)
  expect(list).toHaveBeenCalledExactlyOnceWith(['c', 'd'])
  expect(read).not.toHaveBeenCalled()
  expect(useThreadStore.getState().snapshotCache.c).toBeUndefined()
  expect(useThreadStore.getState().threads[2].status).toBe('idle')
})

it('does not wait on another pane for approval, serializes trailing work and stops on disposal', async () => {
  const pending = Promise.withResolvers<void>()
  const refresh = vi.fn(async (id: string) => { if (id === 'a') await pending.promise })
  useThreadStore.setState({ refresh })
  notify({ threadId: 'a' })
  await vi.advanceTimersByTimeAsync(55)
  notify({ threadId: 'b', status: 'approval' })
  expect(refresh.mock.calls).toEqual([['a'], ['b']])
  for (let i = 0; i < 50; i++) notify({ threadId: 'a' })
  await vi.advanceTimersByTimeAsync(55)
  expect(refresh).toHaveBeenCalledTimes(2)
  pending.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(refresh.mock.calls).toEqual([['a'], ['b'], ['a']])
  notify({ threadId: 'b' })
  stop()
  await vi.advanceTimersByTimeAsync(100)
  expect(refresh).toHaveBeenCalledTimes(3)
})

it('loads an approval from a hidden conversation for the global notice and clears it after resolution', async () => {
  const pending = { ...row('d'), status: 'approval' as const }
  list.mockResolvedValueOnce([pending])
  const request = { id: 'approval-1', kind: 'approval', state: 'pending' }
  read.mockResolvedValueOnce({ thread: pending, events: [{ type: 'request', request }], pendingRequests: [request] })
  notify({ threadId: 'd', status: 'approval' })
  await vi.advanceTimersByTimeAsync(0)
  expect(read).toHaveBeenCalledExactlyOnceWith('d')
  expect(useThreadStore.getState().snapshotCache.d.pendingRequests).toEqual([request])
  expect(useThreadStore.getState().selectedId).toBe('a')
  notify({ threadId: 'd', status: 'idle' })
  await vi.advanceTimersByTimeAsync(55)
  expect(useThreadStore.getState().snapshotCache.d).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(1)
})

it('ignores an obsolete summary after selection or a rename', async () => {
  const request = useThreadStore.getState().refreshSummaries(['c', 'd'])
  useThreadStore.setState(state => ({ selectedId: 'c', threads: state.threads.map(t => t.id === 'd' ? { ...t, title: 'new' } : t) }))
  await request
  expect(useThreadStore.getState().snapshotCache.c).toBeDefined()
  expect(useThreadStore.getState().threads[3].title).toBe('new')
})
