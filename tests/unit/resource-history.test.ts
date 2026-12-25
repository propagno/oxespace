import { expect, it } from 'vitest'
import type { ResourceGroup, ResourceSnapshot } from '../../shared/types/resources'
import { appendMemoryPoint, memoryPeak, primaryMemory, SAMPLE_MS, type MemoryPoint } from '../../src/components/Background/resourceHistory'

function group(pid: number, memoryBytes: number): ResourceGroup {
  return {
    kind: 'agent', provider: 'Codex', threadId: 'sensitive-thread', rootPid: pid, pids: [pid],
    processes: 1, cpuPercent: 0, readBps: 0, writeBps: 0, memoryBytes
  }
}

function snapshot(at: number, groups = [group(1, 100)]): ResourceSnapshot {
  return {
    at, groups, processes: groups.length, memoryBytes: groups.reduce((sum, item) => sum + item.memoryBytes, 0),
    partial: false, warming: false, systemMemory: 2000, availableMemory: 800, cpuPercent: 0,
    readBps: 0, writeBps: 0, ioAvailable: false
  }
}

const noJob = () => undefined

it('keeps RSS independent of private RAM, commit and proportional memory', () => {
  const win = { ...snapshot(60_000), privateResidentBytes: 60, privateCommitBytes: 150 }
  const linux = { ...win, pssBytes: 70, pssSampledAt: 55_000, pssProcesses: 1 }
  expect(primaryMemory(win, 'win32')).toEqual({ metric: 'privateRam', bytes: 60 })
  expect(primaryMemory(linux, 'linux')).toEqual({ metric: 'pss', bytes: 70 })
  for (const sample of [win, { ...linux, partial: true }, { ...linux, pssSampledAt: 1 }, { ...linux, pssProcesses: 0 }]) {
    expect(primaryMemory(sample, 'linux')).toEqual({ metric: 'ram', bytes: 100 })
  }
  expect(primaryMemory({ ...win, partial: true }, 'win32')).toEqual({ metric: 'ram', bytes: 100 })
  expect(primaryMemory({ ...win, privateResidentBytes: 0 }, 'win32').bytes).toBe(0)
  expect(primaryMemory({ ...win, privateResidentBytes: undefined }, 'win32').bytes).toBe(100)
  expect(appendMemoryPoint([], linux, noJob)[0].bytes).toBe(100)
})

it('retains only five top contributors and a byte-exact remainder when the peak processes exit', () => {
  const job: ResourceGroup = { ...group(7, 70), kind: 'job', provider: undefined, jobId: 'sensitive-job', workspaceId: 'sensitive-project' }
  const groups = [
    group(1, 10), group(2, 20), group(3, 30), group(4, 40), group(5, 50),
    { ...group(6, 60), provider: 'sensitive-provider' }, job, { ...job, rootPid: 8, pids: [8], jobId: 'external', memoryBytes: 80 }
  ]
  const first = appendMemoryPoint([], snapshot(10_000, groups), (_, id) => id === job.jobId ? 'npm run typecheck' : 'npm run build && echo sensitive')
  const next = appendMemoryPoint(first, snapshot(15_000), noJob)
  const { peak, gap } = memoryPeak(next, 15_000)
  expect(gap).toBe(false)
  expect(peak?.at).toBe(10_000)
  expect(peak?.available).toBe(800)
  expect(peak?.top.map(g => g.bytes)).toEqual([80, 70, 60, 50, 40])
  expect(peak?.top.map(g => g.job)).toEqual([undefined, 'typecheck', undefined, undefined, undefined])
  expect(peak?.top[3].provider).toBe('codex')
  expect(peak?.remaining).toBe(60)
  expect(peak?.bytes).toBe(360)
  expect(groups[0].memoryBytes).toBe(10)
  expect(JSON.stringify(next)).not.toMatch(/sensitive|pid|command|npm|external/i)
})

it('limits details by time and count, ignores warmups, replaces cached timestamps and records gaps', () => {
  let points: MemoryPoint[] = []
  for (let i = 1; i <= 180; i++) points = appendMemoryPoint(points, snapshot(i * 100), noJob)
  expect(points).toHaveLength(120)
  expect(points[0].at).toBe(6100)
  points = appendMemoryPoint(points, { ...snapshot(18_000, [group(2, 400)]), partial: true }, noJob)
  expect(points.filter(p => p.at === 18_000)).toHaveLength(1)
  points = appendMemoryPoint(points, { ...snapshot(23_000), warming: true }, noJob)
  expect(points.at(-1)?.at).toBe(18_000)
  points = appendMemoryPoint(points, snapshot(28_000), noJob)
  expect(memoryPeak(points, 28_000)).toMatchObject({ peak: { bytes: 400, partial: true }, gap: true })
  points = appendMemoryPoint(points, snapshot(28_000 + 120 * SAMPLE_MS), noJob)
  expect(points).toHaveLength(1)
  expect(memoryPeak(points, points[0].at).peak?.bytes).toBe(100)
})
