// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { resourceSnapshot } from '../../../electron/main/services/diagnostics/resource-monitor'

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
  expect(read).toHaveBeenCalledTimes(1)
  expect(a).toMatchObject({ warming: true, partial: false, processes: 2, cpuPercent: 6, memoryBytes: 1000 })
  expect(a.groups.flatMap(g => g.pids)).not.toContain(external)
  vi.advanceTimersByTime(5000)
  expect(await resourceSnapshot([])).toMatchObject({ warming: false, ioAvailable: true })
  read.mockRejectedValue(new Error('offline'))
  vi.advanceTimersByTime(5000)
  expect(await resourceSnapshot([])).toMatchObject({ partial: true, processes: 1, memoryBytes: 9216, ioAvailable: false })
  vi.advanceTimersByTime(5000)
  expect(await resourceSnapshot([])).toMatchObject({ warming: false, partial: true, cpuPercent: 7, ioAvailable: false })
})
