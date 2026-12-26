import { describe, expect, it } from 'vitest'
import { idleCoverage, idlePoint, idleWindow } from '../../e2e/helpers/resource-idle-window'
import type { ResourceSnapshot } from '../../shared/types/resources'

const totals = { processes: 1, memoryBytes: 1024, cpuPercent: 1, readBps: 0, writeBps: 0 }
const ids = ['private-id']
function sample(at: number): ResourceSnapshot {
  return { ...totals, at, partial: false, warming: false, ioAvailable: false, availableMemory: 4 * 1024 ** 3,
    systemMemory: 8 * 1024 ** 3, groups: [{ ...totals, kind: 'agent', rootPid: 4567, pids: [4567],
      threadId: ids[0], idleReason: 'recent', provider: 'private-name' }] }
}

describe('agent idle window', () => {
  it('requires explicit opt-in and matches the control duration to the real default', () => {
    expect(idleWindow(undefined)).toBeUndefined()
    expect(idleWindow('default')).toEqual({ ttl: 15, duration: 17 * 60_000 })
    expect(idleWindow('control')).toEqual({ ttl: 0, duration: 17 * 60_000 })
    expect(idleWindow('short')).toEqual({ ttl: 5, duration: 7 * 60_000 })
    expect(idleWindow('short-control')).toEqual({ ttl: 0, duration: 7 * 60_000 })
    expect(idleWindow('owner-control')).toEqual({ ttl: 0, duration: 2 * 60_000 })
    expect(() => idleWindow('1')).toThrow()
  })
  it('allows only numeric ownership and counters, and preserves absent private metrics', () => {
    const point = idlePoint(sample(50), ids)
    expect(point.groups[0]).toMatchObject({ conversation: 0, reason: 'recent', memoryBytes: 1024 })
    expect(JSON.stringify(point)).not.toMatch(/4567|private-name|private-id|privateResidentBytes|pssBytes/)
    const snap = sample(60)
    snap.groups.push(snap.groups[0])
    expect(() => idlePoint(snap, ids)).toThrow('Repeated')
  })
  it('retains aggregated roles without per-process data', () => {
    const snap = sample(500)
    snap.groups[0].agentRoles = [{ ...totals, role: 'mcpRelay' }]
    const point = idlePoint(snap, ids)
    expect(point.groups[0].agentRoles).toEqual([{ role: 'mcpRelay', processes: 1, memoryBytes: 1024 }])
    expect(JSON.stringify(point)).not.toMatch(/4567|private-name|private-id|readBps/)
  })

  it('rejects stale data and counts each complete sample only once', () => {
    const coverage = idleCoverage(1000, 1)
    expect(coverage.accept(idlePoint(sample(999), ids), 1000)).toBe(false)
    for (const at of [2000, 7000, 12000, 17000]) {
      const point = idlePoint(sample(at), ids)
      expect(coverage.accept(point, at)).toBe(true)
      expect(coverage.accept(point, at)).toBe(false)
    }
    const snap = sample(22000)
    snap.groups[0].kind = 'app'
    coverage.accept(idlePoint(snap, ids), snap.at)
    expect(coverage.finish(23000)).toEqual({ valid: 5, remaining: 0 })
  })
  it('never infers suspension from a missing owner, partial coverage or interrupted sampling', () => {
    const coverage = idleCoverage(0, 1)
    const snap = sample(5000)
    snap.partial = true
    coverage.accept(idlePoint(snap, ids), snap.at)
    expect(() => coverage.finish(10000)).toThrow('coverage')
    expect(() => coverage.accept(idlePoint(sample(32000), ids), 32000)).toThrow('interrupted')
    const other = idleCoverage(0, 1)
    other.accept(idlePoint(sample(5000), []), 5000)
    expect(() => other.finish(5000)).toThrow('owners')
    expect(() => other.accept({ ...idlePoint(sample(6000), ids), availableMemory: 1 }, 6000)).toThrow('Low memory')
  })
})
