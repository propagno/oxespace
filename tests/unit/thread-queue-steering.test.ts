import { describe, expect, it, vi } from 'vitest'
import { drainQueue, steerQueued, type QueueHost } from '../../electron/main/services/conversation/thread-queue'
import type { AgentConversationAdapter, ThreadSnapshot } from '../../shared/types/thread'

function fixture(native = true) {
  const snapshot = {
    thread: { id: 't', generation: 1, queue: [
      { id: 'q', text: 'follow up', operationId: 'op', createdAt: 1, state: 'queued', ...(native ? { nativeId: 'n' } : {}) }
    ] },
    turns: [{ id: 'turn', status: 'running' }], events: []
  } as unknown as ThreadSnapshot
  const steer = vi.fn(async () => {})
  const remove = vi.fn(async () => {})
  const adapter = { steer, deleteQueued: remove } as unknown as AgentConversationAdapter
  const host = {
    read: () => snapshot, save: vi.fn(), transitionOperation: vi.fn(),
    isBusy: () => true, isStopping: () => false, adapter: () => adapter,
    blocksDrain: () => false, takeSendNowAfterStop: () => false, send: vi.fn()
  } as unknown as QueueHost
  return { snapshot, host, steer, remove, adapter, run: () => steerQueued({ ...host }, 't', 'q') }
}

describe('queued steering ownership', () => {
  it.each([false, true])('allows exactly one delivery for concurrent callers, native=%s', async native => {
    const f = fixture(native)
    const first = f.run()
    expect(f.snapshot.thread.queue?.[0]?.state).toBe('sending')
    const results = await Promise.allSettled([first, f.run()])
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected'])
    expect(f.steer).toHaveBeenCalledOnce()
    expect(f.remove).toHaveBeenCalledTimes(native ? 1 : 0)
    if (native) expect(f.remove.mock.invocationCallOrder[0]).toBeLessThan(f.steer.mock.invocationCallOrder[0]!)
    expect(f.snapshot.thread.queue).toEqual([])
    expect(f.snapshot.events).toMatchObject([{ id: 'q', turnId: 'turn', phase: 'steer' }])
  })

  it('keeps an unconfirmed native delete visible and never steers or starts a second copy', async () => {
    const f = fixture()
    f.remove.mockRejectedValueOnce(Error('no acknowledgement'))
    await expect(f.run()).rejects.toThrow('no acknowledgement')
    expect(f.snapshot.thread.queue?.[0]).toMatchObject({ nativeId: 'n', state: 'unknown', text: 'follow up' })
    expect(f.host.transitionOperation).toHaveBeenCalledWith('t', 'op', 'unknown', expect.any(String))
    await expect(f.run()).rejects.toThrow()
    await drainQueue(f.host, 't')
    expect(f.host.send).not.toHaveBeenCalled()
    expect(f.steer).not.toHaveBeenCalled()
    expect(f.snapshot.events).toEqual([])
  })

  it('refuses an adapter without native removal before sending', async () => {
    const f = fixture()
    delete f.adapter.deleteQueued
    await expect(f.run()).rejects.toThrow()
    expect(f.snapshot.thread.queue?.[0]?.state).toBe('queued')
    expect(f.steer).not.toHaveBeenCalled()
  })

  it('does not cross turns after removing the native copy', async () => {
    const f = fixture()
    f.remove.mockImplementationOnce(async () => { f.snapshot.turns![0]!.id = 'next' })
    await expect(f.run()).rejects.toThrow()
    expect(f.snapshot.thread.queue?.[0]?.nativeId).toBeUndefined()
    expect(f.snapshot.thread.queue?.[0]?.state).toBe('queued')
    expect(f.steer).not.toHaveBeenCalled()
  })

  it.each(['delete', 'steer'])('ignores a late %s acknowledgement after a generation change', async phase => {
    const f = fixture()
    const change = async () => {
      f.snapshot.thread.generation = 2
      f.snapshot.thread.queue![0]!.nativeId = 'replacement'
    }
    if (phase === 'delete') f.remove.mockImplementationOnce(change)
    else f.steer.mockImplementationOnce(change)
    await expect(f.run()).rejects.toThrow()
    expect(f.snapshot.thread.queue?.[0]?.nativeId).toBe('replacement')
    expect(f.snapshot.events).toEqual([])
    expect(f.host.transitionOperation).not.toHaveBeenCalled()
    expect(f.steer).toHaveBeenCalledTimes(phase === 'delete' ? 0 : 1)
  })

  it('does not retry a steer after losing its acknowledgement', async () => {
    const f = fixture()
    f.steer.mockRejectedValueOnce(Error('disconnected'))
    await expect(f.run()).rejects.toThrow('disconnected')
    expect(f.snapshot.thread.queue?.[0]?.nativeId).toBeUndefined()
    expect(f.snapshot.thread.queue?.[0]?.state).toBe('unknown')
    await drainQueue(f.host, 't')
    expect(f.host.send).not.toHaveBeenCalled()
  })
})
