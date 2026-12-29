import { expect, it, vi } from 'vitest'
import { McpStartBusy, McpStartQueue } from '../../electron/main/services/mcp-start-queue'

it('caps pending handshakes, expires them without launching and releases slots on failure', async () => {
  vi.useFakeTimers()
  const queue = new McpStartQueue()
  const release: (() => void)[] = []
  const slow = () => new Promise<void>(resolve => release.push(resolve))
  const start = vi.fn(async () => 'ready')
  const signal = () => new AbortController().signal
  try {
    const probes = [queue.run(signal(), true, slow), queue.run(signal(), true, slow)]
    const queued = Array.from({ length: 31 }, () => queue.run(signal(), true, start))
    await expect(queue.run(signal(), true, start)).rejects.toThrow('queue full')
    const direct = queue.run(signal(), false, slow)
    const timed = Promise.allSettled([...queued, queue.run(signal(), false, start)])
    await expect(queue.run(signal(), false, start)).rejects.toThrow('queue full')
    expect(release).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(30_000)
    for (const result of await timed) expect(result).toMatchObject({ status: 'rejected', reason: expect.any(McpStartBusy) })
    expect(vi.getTimerCount()).toBe(0)
    const failed = queue.run(signal(), false, async () => { throw new Error('handshake failed') })
    const next = queue.run(signal(), false, start)
    release[2]()
    await expect(failed).rejects.toThrow('handshake failed')
    await expect(next).resolves.toBe('ready')
    release[0]()
    release[1]()
    await Promise.all([...probes, direct])
    expect(start).toHaveBeenCalledTimes(1)
  } finally { vi.useRealTimers() }
})
