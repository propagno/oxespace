import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { syncThreadChanges } from '../../src/app/threadChangeSync'
import { useThreadStore } from '../../src/store/thread.store'
import type { ConversationThread } from '../../shared/types/thread'

const row = (id: string) => ({ id, title: id, status: 'running', updatedAt: 1 } as ConversationThread)
const initial = useThreadStore.getState()
let notify: (event: { threadId: string; status?: string }) => void
let stop: () => void
const summaries = async (ids: string[]): Promise<ConversationThread[]> => ids.map(id => ({ ...row(id), status: 'idle' as const }))
const list = vi.fn(summaries)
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
  list.mockReset()
  read.mockReset()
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

it('reconciles only untouched rows when a full read arrives after completion, deletion and rename', async () => {
  const original = useThreadStore.getState().threads
  const pending = Promise.withResolvers<ConversationThread[]>()
  list.mockReturnValueOnce(pending.promise)
  const rename = Promise.withResolvers<void>()
  vi.stubGlobal('oxe', { thread: { list, read, command: () => rename.promise } })
  const slow = useThreadStore.getState().load()
  const saving = useThreadStore.getState().renameThread('b', 'my edit')
  list.mockResolvedValueOnce([{ ...row('c'), status: 'idle', lastTurnStatus: 'completed' }])
  await useThreadStore.getState().refreshSummaries(['c', 'd'])
  read.mockResolvedValueOnce({ thread: row('a'), events: [] })
  pending.resolve(original)
  await slow
  expect(useThreadStore.getState().threads.map(t => [t.id, t.title, t.status])).toEqual([
    ['a', 'a', 'running'], ['b', 'my edit', 'running'], ['c', 'c', 'idle']
  ])
  read.mockResolvedValueOnce({ thread: { ...row('b'), title: 'my edit' }, events: [] })
  rename.resolve()
  await saving
})

it.each(['select', 'refresh', 'openSecondary'] as const)('ignores late notFound on %s after reopening', async action => {
  const pending = Promise.withResolvers<never>()
  read.mockReturnValueOnce(pending.promise)
  const slow = useThreadStore.getState()[action]('d')
  const terminal = { ...row('d'), status: 'idle' as const, lastTurnStatus: 'completed' as const }
  useThreadStore.getState().adopt({ thread: terminal, events: [] })
  pending.reject(new Error('thread.notFound'))
  await slow
  expect(useThreadStore.getState().threads[0]).toEqual(terminal)
  expect(useThreadStore.getState().snapshot?.thread).toEqual(terminal)
})

it('cannot revive work across a host restart, even with a larger old revision', async () => {
  const state = useThreadStore.getState()
  const old = { thread: row('a'), events: [], sync: { epoch: 'old', revision: 100 } }
  state.adopt(old)
  const pending = Promise.withResolvers<typeof old>()
  read.mockReturnValueOnce(pending.promise)
  const slow = state.refresh('a')
  const completed = { ...row('a'), status: 'idle' as const, lastTurnStatus: 'completed' as const }
  state.updateSnapshot({ thread: completed, events: [], sync: { epoch: 'new', revision: 0 } })
  pending.resolve({ ...old, sync: { epoch: 'old', revision: 101 } })
  await slow
  expect(useThreadStore.getState().snapshot?.thread).toEqual(completed)
  expect(useThreadStore.getState().threads.find(t => t.id === 'a')).toEqual(completed)
})

it('matches the authoritative projection after 1,000 mutations with lost and repeated notifications', async () => {
  const ids = Array.from({ length: 100 }, (_, i) => String(i))
  const source = new Map(ids.map(id => [id, row(id)]))
  const current = () => Array.from(source.values())
  list.mockImplementation(async requested => requested ? requested.flatMap(id => source.get(id) ?? []) : current())
  read.mockImplementation(async (id: string) => ({ thread: source.get(id), events: [] }))
  useThreadStore.setState({ threads: current(), selectedId: '0', secondaryId: null })
  for (let round = 0; round < 10; round++) {
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]
      const status = (i + round) % 2 ? 'idle' : 'running'
      source.set(id, { ...row(id), title: 'round-' + round, status })
      if (i % 9 === 0) continue
      notify({ threadId: id })
      notify({ threadId: id })
    }
    await vi.advanceTimersByTimeAsync(55)
    await useThreadStore.getState().load()
    expect(useThreadStore.getState().threads).toEqual(current())
  }
  expect(list).toHaveBeenCalledTimes(30) // two filtered batches and one recovery per round
  expect(read).toHaveBeenCalledTimes(10)
})
