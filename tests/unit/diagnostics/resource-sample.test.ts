import { observedAt } from '../../../src/components/Background/commandObservations'
import { expect, it } from 'vitest'
import { validResourceSample } from '../../../src/components/Background/useResources'
import type { ResourceSnapshot } from '../../../shared/types/resources'

it('rejects partial IPC payloads before formatting the status bar or expanding groups', () => {
  const sample: ResourceSnapshot = {
    processes: 1, cpuPercent: 0, memoryBytes: 50, readBps: 0, writeBps: 0, systemMemory: 500, availableMemory: 400,
    partial: true, warming: true, at: 1, ioAvailable: false, groups: []
  }
  expect(validResourceSample(sample)).toBe(true)
  const proportional = { ...sample, pssProcesses: 1, pssBytes: 0, pssSampledAt: 1, swapPssBytes: 0 }
  expect(validResourceSample(proportional)).toBe(true)
  for (const invalid of [{ pssProcesses: 0 }, { pssProcesses: 2 }, { pssBytes: NaN },
    { pssSampledAt: 2 }, { pssSampledAt: undefined }, { swapPssBytes: -1 }]) {
    expect(validResourceSample({ ...proportional, ...invalid })).toBe(false)
  }
  expect(validResourceSample({ ...sample, privateCommitBytes: -1 })).toBe(false)
  expect(validResourceSample({ ...sample, privateResidentBytes: NaN })).toBe(false)
  expect(validResourceSample({} as ResourceSnapshot)).toBe(false)
  expect(validResourceSample({ ...sample, cpuPercent: NaN })).toBe(false)
  expect(validResourceSample({ ...sample, groups: [{}] } as ResourceSnapshot)).toBe(false)
})

it('corroborates a running report only for a fresh, unambiguous sample from that thread', () => {
  const now = 100_000
  const report = { pid: 87, start: 20, state: 'running' as const }
  const totals = { processes: 1, cpuPercent: 0, memoryBytes: 50, readBps: 0, writeBps: 0 }
  const group = { ...totals, kind: 'agent' as const, pids: [87], rootPid: 87, threadId: 'thread' }
  const sample = { ...totals, at: now, systemMemory: 500, availableMemory: 400,
    warming: false, partial: false, ioAvailable: false, groups: [group] }
  expect(observedAt(report, 'thread', sample, now)).toBe(now)
  for (const update of [{ at: now - 10001 }, { at: now + 1 }, { partial: true }, { warming: true },
    { groups: [group, { ...group, threadId: 'other' }] }]) {
    expect(observedAt(report, 'thread', { ...sample, ...update }, now)).toBeUndefined()
  }
  expect(observedAt(report, 'other', sample, now)).toBeUndefined()
  expect(observedAt({ ...report, start: now + 1 }, 'thread', sample, now)).toBeUndefined()
})
