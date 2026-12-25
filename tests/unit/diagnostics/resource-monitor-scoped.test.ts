// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { resourceSnapshot } from '../../../electron/main/services/diagnostics/resource-monitor'
import { backgroundRoots, type Sample } from '../../../electron/main/services/diagnostics/resource-accounting'

const read = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ app: { getAppMetrics: () => [
  { pid: process.pid, creationTime: 1, cpu: { percentCPUUsage: 7 }, memory: { workingSetSize: 9 } }
] } }))
vi.mock('../../../electron/main/services/terminal/daemon-pty', () => ({
  getActivePtyDaemonClient: () => ({ getResourceUsage: read })
}))
vi.mock('../../../electron/main/services/conversation/rust-chat', () => ({
  rustChatEnabled: (operation: string) => operation === 'resources'
}))
const registered = vi.hoisted(() => ({
  current: { rootPid: process.pid + 4, provider: 'codex', contextId: 'thread:test', startedAt: 1000 }
}))
vi.mock('../../../electron/main/services/diagnostics/agent-process-registry', () => ({
  managedAgentProcessRegistry: {
    listManaged: () => [registered.current],
    get: (pid: number) => pid === registered.current.rootPid ? registered.current : undefined
  }
}))

it('sends only roots and gives the same attribution for filtered and legacy samples', async () => {
  vi.useFakeTimers()
  const app = process.pid
  const shell = app + 2
  const job = app + 3
  const agent = app + 4
  const daemonPid = app + 1
  const sample = (pid: number, ppid = 0): Sample => ({
    pid, ppid, started: 1, cpuPercent: 2, memoryBytes: 100, readBytes: 20, writtenBytes: 10, appInstance: false
  })
  const owned = [sample(app), sample(daemonPid), sample(shell), sample(job), sample(agent), sample(agent + 1, agent)]
  const panes = [{ pid: shell, contextId: 'pane:screen' }]
  backgroundRoots.set(job, { kind: 'job', rootPid: job, jobId: 'job-test' })
  try {
    // Legacy daemon returns the OS inventory even if handed rootPids.
    read.mockResolvedValueOnce({ daemonPid, groups: [], samples: [...owned, sample(app + 50)] })
    const legacy = await resourceSnapshot(panes)
    expect(read).toHaveBeenCalledWith([app, shell, job, agent])
    expect(legacy).toMatchObject({ processes: 6, memoryBytes: 600, cpuPercent: 12, partial: false })
    expect(legacy.groups[0]).toMatchObject({ kind: 'agent', provider: 'codex', threadId: 'test', processes: 2 })
    expect(legacy.groups.some(g => g.kind === 'job' && g.jobId === 'job-test')).toBe(true)
    vi.advanceTimersByTime(5000)
    read.mockResolvedValueOnce({ daemonPid, groups: [], samples: owned })
    const scoped = await resourceSnapshot(panes)
    expect(scoped).toEqual({ ...legacy, at: legacy.at + 5000, ioAvailable: true, warming: false,
      availableMemory: scoped.availableMemory })
    vi.advanceTimersByTime(5000)
    read.mockRejectedValueOnce(new Error('offline'))
    expect(await resourceSnapshot(panes)).toMatchObject({ processes: 1, memoryBytes: 9216, partial: true, ioAvailable: false })
  } finally {
    backgroundRoots.delete(job)
    vi.useRealTimers()
  }
})

it('does not charge a recycled PID to a previous conversation or background job during a read', async () => {
  vi.useFakeTimers()
  const app = process.pid
  const daemonPid = app + 1
  const job = app + 2
  const initial = registered.current
  const sample = (pid: number, ppid: number): Sample => ({
    pid, ppid, started: 2, cpuPercent: 0, memoryBytes: 512, readBytes: 0, writtenBytes: 0, appInstance: false
  })
  const frame = {
    daemonPid, groups: [],
    samples: [sample(app, 0), sample(daemonPid, app), sample(initial.rootPid, app), sample(job, app)]
  }
  backgroundRoots.set(job, { kind: 'job', rootPid: job, jobId: 'before' })
  try {
    vi.advanceTimersByTime(60_000)
    read.mockImplementationOnce(async () => {
      registered.current = { ...initial, contextId: 'thread:replacement', startedAt: 2000 }
      backgroundRoots.set(job, { kind: 'job', rootPid: job, jobId: 'after' })
      return frame
    })
    const changed = await resourceSnapshot([])
    expect(changed).toMatchObject({ partial: true, processes: 4, memoryBytes: 2048 })
    expect(changed.groups.some(g => g.threadId || g.jobId)).toBe(false)
    vi.advanceTimersByTime(5000)
    read.mockResolvedValueOnce(frame)
    const next = await resourceSnapshot([])
    expect(next.partial).toBe(false)
    expect(next.groups.find(g => g.kind === 'job')?.jobId).toBe('after')
    expect(next.groups.find(g => g.kind === 'agent')?.threadId).toBe('replacement')
  } finally {
    registered.current = initial
    backgroundRoots.delete(job)
    vi.useRealTimers()
  }
})
