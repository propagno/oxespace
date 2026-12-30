import { expect, it, vi } from 'vitest'
import { McpStartBusy, McpStartQueue, remoteStartKey } from '../../electron/main/services/mcp-start-queue'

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

it('coordinates only the same remote endpoint and does not retain URL credentials or query values', () => {
  const endpoint = remoteStartKey('https://user:secret@EXAMPLE.org:443/api/../mcp?key=private#fragment')
  expect(endpoint).toBe('https://example.org/mcp')
  expect(remoteStartKey('https://example.org/mcp?other=1')).toBe(endpoint)
  expect(remoteStartKey('https://example.org/another')).not.toBe(endpoint)
  expect(remoteStartKey('https://example.org:8080/mcp')).not.toBe(endpoint)
  expect(remoteStartKey('broken')).toBeUndefined()
})

it('drains eligible destinations past a blocked probe, releasing an endpoint after failure or cancellation', async () => {
  const queue = new McpStartQueue()
  const controllers = Array.from({ length: 5 }, () => new AbortController())
  const starts: number[] = []
  const release: Array<() => void> = []
  const run = (i: number, key: string, probe = false) => queue.run(controllers[i].signal, probe, async () => {
    starts.push(i)
    await new Promise<void>(resolve => { release[i] = resolve })
    if (!i) throw Error('first failed')
    return i
  }, key)
  const first = run(0, 'one')
  const second = run(1, 'one', true)
  const cancelled = run(2, 'one')
  const independent = run(3, 'two', true)
  const direct = run(4, 'three')
  controllers[2].abort(false)
  await expect(cancelled).rejects.toThrow('MCP startup aborted')
  expect(starts).toEqual([0, 3, 4])
  queue.promote(controllers[1].signal)
  release[0]()
  await expect(first).rejects.toThrow('first failed')
  expect(starts).toEqual([0, 3, 4, 1])
  for (const index of [1, 3, 4]) release[index]()
  expect(await Promise.all([second, independent, direct])).toEqual([1, 3, 4])
})
