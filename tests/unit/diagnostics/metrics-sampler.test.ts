import { channel } from 'node:diagnostics_channel'
import { expect, it, vi } from 'vitest'
import { createMetricsSampler } from '../../../electron/main/services/diagnostics/metrics-sampler'
import type { MetricsSources } from '../../../electron/main/services/diagnostics/metrics'
import { providerTotals } from '../../../src/components/Background/providerTotals'

const disk = { freeBytes: 42, diskTotalBytes: 100, databaseBytes: 40, logsBytes: 2 }

function setup() {
  const storage = vi.fn(async () => disk)
  const appMetrics = vi.fn(() => [])
  const sources: MetricsSources = {
    appMetrics, storage, clis: async () => [], accounts: () => [],
    connectivity: () => ({ state: 'online', checkedAt: 1 })
  }
  let now = 0
  return { read: createMetricsSampler(sources, () => now), setTime: (n: number) => { now = n }, storage, appMetrics }
}

it('joins overlapping windows, keeps CPU live and reads storage once per minute without new timers', async () => {
  const { read, storage, appMetrics, setTime } = setup()
  const events: unknown[] = []
  const note = (event: unknown) => { events.push(event) }
  const timing = channel('oxespace.diagnostics.sample')
  timing.subscribe(note)
  try {
    for (let i = 0; i < 30; i++) {
      setTime(i * 2000)
      const [a, b] = await Promise.all([read('watch'), read('watch')])
      expect(a).toBe(b)
      expect(a.at).toBe(i * 2000)
      expect(a.storage).toEqual(disk)
    }
    expect(appMetrics).toHaveBeenCalledTimes(30)
    expect(storage).toHaveBeenCalledOnce()
    setTime(60_000)
    await read('watch')
    expect(storage).toHaveBeenCalledTimes(2)
    expect(events).toContainEqual({ operation: 'watch', result: 'joined' })
    expect(events).toContainEqual({ operation: 'storage', result: 'cached' })
    expect(JSON.stringify(events)).not.toContain('logsBytes')
  } finally { timing.unsubscribe(note) }
})

it('refreshes explicit reads and retries failed scans or a reversed clock', async () => {
  const { read, storage, setTime } = setup()
  setTime(900)
  storage.mockRejectedValueOnce(new Error('fixture failure'))
  expect((await read('watch')).storage.freeBytes).toBeNull()
  expect((await read('watch')).storage).toEqual(disk)
  await read('explicit')
  setTime(800)
  await read('watch')
  expect(storage).toHaveBeenCalledTimes(4)
  setTime(90000)
  await Promise.all([read('watch'), read('explicit')])
  expect(storage).toHaveBeenCalledTimes(5)
})

it('aggregates provider ownership without assigning unknown processes or inferring private memory', () => {
  const group = {
    kind: 'agent' as const, processes: 1, cpuPercent: 2, memoryBytes: 500,
    readBps: 0, writeBps: 0, privateResidentBytes: 200
  }
  expect(providerTotals([
    { ...group, rootPid: 1, pids: [1], provider: 'Claude' },
    { ...group, rootPid: 2, pids: [2], provider: 'Codex' },
    { ...group, rootPid: 3, pids: [3], provider: 'Claude', privateResidentBytes: undefined },
    { ...group, rootPid: 4, pids: [4] }
  ])).toEqual([
    { name: 'Claude', processes: 2, cpu: 4, memory: 1000, privateRam: undefined },
    { name: 'Codex', processes: 1, cpu: 2, memory: 500, privateRam: 200 }
  ])
})
