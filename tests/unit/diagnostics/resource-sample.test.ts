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
