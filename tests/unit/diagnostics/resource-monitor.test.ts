// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { resourceSnapshot } from '../../../electron/main/services/diagnostics/resource-monitor'

const add = vi.hoisted(() => vi.fn())
vi.mock('../../../electron/main/services/perf/perf-journal', () => ({ perfJournal: () => ({ add }) }))
const read = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ app: { getAppMetrics: () => [
  { pid: process.pid, creationTime: 1, cpu: { percentCPUUsage: 7 }, memory: { workingSetSize: 9 } }
] } }))
vi.mock('../../../electron/main/services/terminal/daemon-pty', () => ({
  getActivePtyDaemonClient: () => ({ getResourceUsage: read })
}))
afterEach(() => vi.useRealTimers())

it('shares a measurement, excludes unrelated processes, and marks loss of the daemon', async () => {
  vi.useFakeTimers()
  const daemonPid = process.pid + 10
  const external = process.pid + 11
  read.mockResolvedValue({
    daemonPid, groups: [], samples: [process.pid, daemonPid, external].map(pid => ({
      pid, ppid: 0, started: 1, cpuPercent: 3, memoryBytes: 500, readBytes: 0, writtenBytes: 0
    }))
  })
  const [a, b] = await Promise.all([resourceSnapshot([]), resourceSnapshot([])])
  expect(a).toBe(b)
  expect(add.mock.calls.map(([phase]) => phase)).toEqual(['resources:prepare', 'resources:rpc', 'resources:account'])
  for (const [, duration] of add.mock.calls) expect(duration).toBeGreaterThanOrEqual(0)
  expect(read).toHaveBeenCalledTimes(1)
  expect(a).toMatchObject({ warming: true, partial: false, processes: 2, cpuPercent: 6, memoryBytes: 1000 })
  expect(a.groups.flatMap(g => g.pids)).not.toContain(external)
  vi.advanceTimersByTime(5000)
  expect(await resourceSnapshot([])).toMatchObject({ warming: false, ioAvailable: true })
  add.mockClear()
  const timings = { queueUs: 50, prepareUs: 100, collectUs: 200, enrichUs: 30 }
  read.mockResolvedValueOnce({ daemonPid, groups: [], samples: [], timings })
  vi.advanceTimersByTime(5000)
  await resourceSnapshot([])
  expect(add).toHaveBeenCalledWith('resources:daemon-queue', 0.05)
  expect(add).toHaveBeenCalledWith('resources:daemon-prepare', 0.1)
  expect(add).toHaveBeenCalledWith('resources:daemon-collect', 0.2)
  expect(add).toHaveBeenCalledWith('resources:daemon-enrich', 0.03)
  expect(add).toHaveBeenCalledWith('resources:rpc-other', expect.any(Number))
  add.mockClear()
  read.mockResolvedValueOnce({ daemonPid, groups: [], samples: [], timings: { ...timings, queueUs: -1 } })
  vi.advanceTimersByTime(5000)
  await resourceSnapshot([])
  expect(add.mock.calls.map(([phase]) => phase)).toEqual(['resources:prepare', 'resources:rpc', 'resources:account'])
  add.mockClear()
  read.mockRejectedValue(new Error('offline'))
  vi.advanceTimersByTime(5000)
  expect(await resourceSnapshot([])).toMatchObject({ partial: true, processes: 1, memoryBytes: 9216, ioAvailable: false })
  expect(add.mock.calls.map(([phase]) => phase)).toEqual(['resources:prepare', 'resources:rpc-failed', 'resources:account'])
  vi.advanceTimersByTime(5000)
  expect(await resourceSnapshot([])).toMatchObject({ warming: false, partial: true, cpuPercent: 7, ioAvailable: false })
})

it('identifies only live daemon terminals missing a pane and keeps each process in one group', async () => {
  vi.useFakeTimers()
  vi.advanceTimersByTime(60000)
  const daemonPid = process.pid + 1
  const ids = Array.from({ length: 20 }, (_, i) => daemonPid + i * 2 + 1)
  const sample = (pid: number, ppid = 0) => ({
    pid, ppid, started: 100, cpuPercent: 1, memoryBytes: 500, readBytes: 0, writtenBytes: 0
  })
  const groups = ids.map((pid, i) => ({
    groupId: 'terminal:secret-' + i, rootPid: pid, kind: 'terminal', pids: [pid, pid + 1],
    label: i === 2 ? '/private/custom' : '/private/claude', processCount: 2
  }))
  const extra = daemonPid + 100
  read.mockResolvedValue({
    daemonPid,
    groups: [...groups, { ...groups[0], rootPid: extra, pids: [extra + 1] }],
    samples: [sample(process.pid), sample(daemonPid), sample(extra + 1), sample(extra + 2),
      ...ids.flatMap(pid => [sample(pid, daemonPid), sample(pid + 1, pid)])]
  })
  const panes = ids.slice(0, 2).map(pid => ({ pid, contextId: 'pane:' + pid }))
  const result = await resourceSnapshot(panes)
  const detached = result.groups.filter(group => group.detachedTerminal)
  expect(detached).toHaveLength(18)
  expect(detached.every(group => group.processes === 2 && group.memoryBytes === 1000)).toBe(true)
  expect(detached.find(group => group.rootPid === ids[3])).toMatchObject({ provider: 'claude', detachedTerminal: { startedAt: 100000 } })
  expect(JSON.stringify(result)).not.toMatch(/private|secret-/)
  expect(result.groups.filter(group => group.paneId)).toHaveLength(2)
  expect(result.processes).toBe(43)
  vi.advanceTimersByTime(5000)
  const restored = await resourceSnapshot([...panes, { pid: ids[2], contextId: 'pane:restored' }])
  expect(restored.groups.filter(group => group.detachedTerminal)).toHaveLength(17)
  expect(restored.processes).toBe(result.processes)
})
