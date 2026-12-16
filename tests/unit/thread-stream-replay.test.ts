// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { DELTA_LIVE_MS, DELTA_PERSIST_MS, ThreadDeltaStream } from '../../electron/main/services/conversation/thread-delta-stream'
import { applyTails, extendTail, type LiveTails } from '../../src/store/threadLiveStream'
import type { ThreadSnapshot, ThreadStreamChunk } from '../../shared/types/thread'

const batch = vi.hoisted(() => vi.fn())
vi.mock('../../electron/main/services/conversation/rust-chat', () => ({
  rustChatEnabled: (operation: string) => operation === 'events',
  rustChat: batch
}))

afterEach(() => {
  vi.useRealTimers()
  batch.mockReset()
})

function burst() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const sent: ThreadStreamChunk[][] = []
  const persisted = vi.fn()
  const stream = new ThreadDeltaStream(persisted, () => 0)
  stream.setLive((_id, chunks) => sent.push(chunks))
  const push = (id: string, text: string) => stream.push('thread', { type: 'delta', id, text }, 7)
  for (let i = 0; i < 10; i++) push('a', '🚀')
  for (let i = 0; i < 12; i++) push('b', 'ç')
  for (let i = 0; i < 10; i++) push('a', 'x')
  return { sent, persisted, stream, push }
}

const merged = (): ThreadStreamChunk[] => [
  { id: 'a', at: 0, text: '🚀'.repeat(10) },
  { id: 'b', at: 0, text: 'ç'.repeat(12) },
  { id: 'a', at: 20, text: 'x'.repeat(10) }
]

it.each([
  ['valid', merged()],
  ['truncated', merged().slice(0, 2)],
  ['reordered', merged().reverse()],
  ['changed text', merged().map((row, i) => i === 1 ? { ...row, text: 'y'.repeat(12) } : row)],
  ['wrong identity', merged().map((row, i) => i === 1 ? { ...row, id: 'other' } : row)],
  ['wrong UTF-16 offset', merged().map((row, i) => i === 2 ? { ...row, at: 10 } : row)],
  ['duplicate row', [merged()[0], merged()[0], merged()[2]]],
  ['unavailable', undefined]
] as const)('preserves ordered text through frame, persistence and replay when the daemon result is %s', async (_, result) => {
  batch.mockResolvedValueOnce(result)
  const { sent, persisted, push } = burst()
  // Let the speculative call finish before another delta reaches the same frame.
  await vi.advanceTimersByTimeAsync(0)
  expect(batch).toHaveBeenCalledWith('events', expect.any(Array))
  expect(batch.mock.calls[0][1]).toHaveLength(32)
  push('a', '!')
  await vi.advanceTimersByTimeAsync(DELTA_LIVE_MS)
  const expected = merged()
  expected[2].text += '!'
  expect(sent).toEqual([expected])
  const a = expected[0].text + expected[2].text
  const b = expected[1].text
  expect(persisted.mock.calls).toEqual([
    ['thread', { type: 'delta', id: 'a', text: a }, 7],
    ['thread', { type: 'delta', id: 'b', text: b }, 7]
  ])

  const tails: LiveTails = new Map()
  for (const chunk of [...sent[0], ...sent[0]]) extendTail(tails, chunk)
  const read = (first: string, second: string): ThreadSnapshot => ({
    thread: { id: 'thread', status: 'running' } as ThreadSnapshot['thread'],
    events: [
      { type: 'message', role: 'assistant', id: 'a', text: first },
      { type: 'message', role: 'assistant', id: 'b', text: second }
    ]
  })
  expect(applyTails(read('', ''), tails).snapshot).toEqual(read(a, b))
  expect(applyTails(read(a, b), tails).settled.sort()).toEqual(['a', 'b'])
  await vi.advanceTimersByTimeAsync(DELTA_PERSIST_MS)
  expect(sent).toHaveLength(1)
  expect(persisted).toHaveBeenCalledTimes(2)
})

it('ignores an in-flight reply after discard even when the thread ID is immediately reused', async () => {
  let resolve!: (chunks: ThreadStreamChunk[]) => void
  batch.mockReturnValueOnce(new Promise<ThreadStreamChunk[]>(done => { resolve = done }))
  const { stream, sent, persisted } = burst()
  await vi.advanceTimersByTimeAsync(0)
  expect(batch).toHaveBeenCalledOnce()
  stream.discard('thread')
  stream.push('thread', { type: 'delta', id: 'a', text: 'new' }, 8)
  resolve(merged())
  await vi.advanceTimersByTimeAsync(DELTA_PERSIST_MS)
  expect(sent).toEqual([[{ id: 'a', at: 0, text: 'new' }]])
  expect(persisted.mock.calls).toEqual([['thread', { type: 'delta', id: 'a', text: 'new' }, 8]])
})

it('preserves UTF-16 lengths, clipped text and gaps on the contiguous path', () => {
  const stream = new ThreadDeltaStream(vi.fn(), () => 0)
  const owner = {}
  const delta = { type: 'delta', id: 'a', offset: 0, text: '🚀' } as const
  expect(stream.ordered(owner, { ...delta, originalLength: 1 }, 0)).toEqual({ ...delta, originalLength: 2 })
  expect(stream.ordered(owner, { ...delta, originalLength: 9 }, 0)?.originalLength).toBe(9)
  expect(stream.ordered(owner, { ...delta, text: '' }, 0)).toBeUndefined()
  expect(stream.ordered(owner, { ...delta, offset: 2, text: 'ç' }, 0)).toBeUndefined()
  expect(stream.ordered(owner, delta, 0)).toEqual({ ...delta, text: '🚀ç', originalLength: 3 })
  expect(stream.ordered(owner, delta, 3)).toBeUndefined()
})

it('avoids speculative IPC for alternating message IDs without changing the frame', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const stream = new ThreadDeltaStream(vi.fn(), () => 0, () => 'owner-1')
  const sent = vi.fn()
  stream.setLive(sent)
  const expected = Array.from({ length: 32 }, (_, i) => ({ id: String(i % 2), at: Math.floor(i / 2), text: 'ç' }))
  for (const { id, text } of expected) stream.push('thread', { type: 'delta', id, text })
  await vi.advanceTimersByTimeAsync(DELTA_LIVE_MS)
  expect(batch).not.toHaveBeenCalled()
  expect(sent).toHaveBeenCalledWith('thread', expected, 'owner-1')
})
