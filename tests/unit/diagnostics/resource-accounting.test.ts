import { describe, expect, it } from 'vitest'
import { accountResources, type Root, type Sample } from '../../../electron/main/services/diagnostics/resource-accounting'

function proc(pid: number, ppid: number, started = 5, appInstance = false): Sample {
  return { pid, ppid, started, appInstance, memoryBytes: 512, cpuPercent: 2, readBytes: 200, writtenBytes: 400 }
}
function frame(at: number, ...items: Sample[]) {
  return { at, samples: new Map(items.map(p => [p.pid, p])) }
}
const agent: Root = { kind: 'agent', rootPid: 4, threadId: 'chat' }
const roots = new Map<number, Root>([
  [2, { kind: 'app', rootPid: 2 }], [3, { kind: 'daemon', rootPid: 3 }],
  [4, agent], [6, { kind: 'job', rootPid: 6, jobId: 'job' }]
])

describe('resource attribution', () => {
  it('includes the daemon once and attributes overlapping process trees to the nearest owner', () => {
    const now = frame(5000, proc(7, 6), proc(6, 4), proc(5, 4), proc(4, 2), proc(2, 0), proc(3, 2), proc(99, 0))
    const result = accountResources(now, undefined, roots, new Map([[7, agent], [6, agent]]), 10000, 3000, false)
    expect(result).toMatchObject({ processes: 6, memoryBytes: 3072, cpuPercent: 12, warming: true })
    expect(result.groups.find(g => g.kind === 'agent')).toMatchObject({ processes: 2, threadId: 'chat' })
    expect(result.groups.find(g => g.kind === 'job')?.pids).toEqual([7, 6])
    expect(JSON.stringify(result)).not.toContain('99')
  })
  it('keeps a nested test instance separate, excludes independent apps and handles orphaned job members', () => {
    const now = frame(5000, proc(2, 0), proc(4, 2), proc(10, 4, 6, true), proc(11, 10, 7, true), proc(12, 0, 8, true), proc(13, 0))
    const result = accountResources(now, undefined, roots, new Map([[13, agent]]), 1, 1, false)
    expect(result.processes).toBe(5)
    expect(result.groups.find(g => g.kind === 'instance')?.pids).toEqual([10, 11])
    expect(result.groups.find(g => g.kind === 'agent')?.pids).toEqual([4, 13])
  })
  it('attributes private memory once, keeping missing counters distinct from zero', () => {
    const measured = (pid: number, parent: number) => ({
      ...proc(pid, parent), privateResidentBytes: 0, privateCommitBytes: 100
    })
    const complete = frame(1, measured(4, 2), measured(6, 4), measured(7, 6), proc(99, 0))
    const result = accountResources(complete, undefined, roots, new Map([[7, agent]]), 1, 1, false)
    expect(result).toMatchObject({ processes: 3, privateResidentBytes: 0, privateCommitBytes: 300 })
    expect(result.groups.find(g => g.kind === 'job')?.privateCommitBytes).toBe(200)
    const mixed = frame(1, measured(4, 2), { ...proc(5, 4), privateCommitBytes: 40 }, measured(6, 4))
    const partial = accountResources(mixed, undefined, roots, new Map(), 1, 1, false)
    expect(partial.privateResidentBytes).toBeUndefined()
    expect(partial.privateCommitBytes).toBe(240)
    expect(partial.groups.find(g => g.kind === 'agent')?.privateResidentBytes).toBeUndefined()
    expect(partial.groups.find(g => g.kind === 'job')?.privateResidentBytes).toBe(0)
  })
  it('rejects reused parents, cycles and stale I/O counters', () => {
    const old = frame(1000, proc(2, 0, 1), { ...proc(4, 2), readBytes: 100, writtenBytes: 200 })
    const now = frame(3000, proc(2, 0), proc(4, 2), proc(8, 2, 2), proc(10, 11), proc(11, 10))
    const result = accountResources(now, old, roots, new Map(), 1, 1, true)
    expect(result).toMatchObject({ processes: 2, readBps: 50, writeBps: 100, partial: true, warming: false })
  })

  it('counts proportional memory once per owner and keeps RSS unchanged with mixed coverage', () => {
    const row = (pid: number, ppid: number, time = 45000): Sample => ({
      ...proc(pid, ppid), pssRequested: true, pssSampledAt: time, pssBytes: 100, swapPssBytes: 0, privateResidentBytes: 80
    })
    const account = (...samples: Sample[]) => accountResources(frame(50000, ...samples), undefined, roots, new Map(), 1, 1, false)
    const full = account(row(4, 2), row(6, 4, 42000), row(7, 6), row(99, 0))
    expect(full).toMatchObject({ processes: 3, pssProcesses: 3, memoryBytes: 1536, pssBytes: 300,
      pssSampledAt: 42000, swapPssBytes: 0, privateResidentBytes: 240 })
    expect(full.groups.find(g => g.kind === 'job')).toMatchObject({ pssProcesses: 2, pssBytes: 200 })
    for (const invalid of [proc(4, 2), row(4, 2, 19000), row(4, 2, 50001), { ...row(4, 2), pssBytes: -1 }]) {
      const partial = account(invalid, row(6, 4))
      expect(partial.pssProcesses).toBe(1)
      expect(partial.pssBytes).toBeUndefined()
      expect(partial.privateResidentBytes).toBeUndefined()
      expect(partial.swapPssBytes).toBeUndefined()
      expect(partial.groups.find(g => g.kind === 'job')?.pssBytes).toBe(100)
    }
    expect(account({ ...proc(4, 2), pssRequested: true }).pssProcesses).toBe(0)
    expect(account(proc(4, 2)).pssProcesses).toBeUndefined()
    const noSwap = account({ ...row(4, 2), swapPssBytes: undefined, pssBytes: 0 })
    expect(noSwap.pssBytes).toBe(0)
    expect(noSwap.swapPssBytes).toBeUndefined()
  })
})
