import { describe, expect, it } from 'vitest'
import { conversationProviders, idleCoverage, idlePoint, idleWindow, roleCosts } from '../../e2e/helpers/resource-idle-window'
import type { ResourceSnapshot } from '../../shared/types/resources'

const totals = { processes: 1, memoryBytes: 1024, cpuPercent: 1, readBps: 0, writeBps: 0 }
const ids = ['private-id']
function sample(at: number): ResourceSnapshot {
  return { ...totals, at, partial: false, warming: false, ioAvailable: false, availableMemory: 4 * 1024 ** 3,
    systemMemory: 8 * 1024 ** 3, groups: [{ ...totals, kind: 'agent', rootPid: 4567, pids: [4567],
      threadId: ids[0], idleReason: 'recent', provider: 'private-name' }] }
}

describe('agent idle window', () => {
  it('requires explicit mixed batches with equal numbers of each provider', () => {
    expect(conversationProviders('codex', 2)).toEqual(['codex', 'codex'])
    expect(conversationProviders('codex-claude', 4)).toEqual(['codex', 'claude', 'codex', 'claude'])
    expect(() => conversationProviders('codex-claude', 1)).toThrow('both providers')
    expect(() => conversationProviders('codex-claude', 3)).toThrow('batch size')
  })
  it('requires both owners together in a complete sample', () => {
    const names = [...ids, 'other']
    const coverage = idleCoverage(0, 2)
    const second = sample(10000)
    second.groups[0].threadId = names[1]
    coverage.accept(idlePoint(sample(5000), names), 5000)
    coverage.accept(idlePoint(second, names), 10000)
    expect(() => coverage.finish(10000)).toThrow('owners')
    const both = sample(15000)
    both.groups.push({ ...second.groups[0], rootPid: 8910, pids: [8910] })
    both.processes = 2
    coverage.accept(idlePoint(both, names), 15000)
    expect(coverage.finish(15000)).toEqual({ valid: 3, remaining: 2 })
  })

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

  it('reports observed role peaks per conversation with no per-PID estimates or inherited counters', () => {
    const group = { ...totals, kind: 'agent', conversation: 0, threadId: ids[0] }
    const row = { ...totals, role: 'mcpOxeSpace' as const, processes: 2, privateResidentBytes: 700, pid: 4567 }
    const points = [
      { at: 10, partial: false, warming: false, groups: [
        { ...group, agentRoles: [row] },
        { ...group, conversation: 1, agentRoles: [row] },
        { ...group, conversation: undefined, agentRoles: [{ ...row, memoryBytes: 9000 }] }
      ] },
      { at: 20, partial: false, warming: false, groups: [
        { ...group, agentRoles: [{ ...row, memoryBytes: 2048, privateResidentBytes: undefined }] },
        { ...group, conversation: 1 }
      ] },
      { at: 30, partial: true, warming: false, groups: [{ ...group, agentRoles: [{ ...row, memoryBytes: 5000 }] }] }
    ]
    const costs = roleCosts(points)
    expect(costs).toEqual({ complete: 2, missingRoles: 1, peaks: [
      { conversation: 0, at: 20, role: 'mcpOxeSpace', processes: 2, memoryBytes: 2048 },
      { conversation: 1, at: 10, role: 'mcpOxeSpace', processes: 2, memoryBytes: 1024, privateResidentBytes: 700 }
    ] })
    expect(JSON.stringify(costs)).not.toMatch(/4567|private-id|readBps/)
    expect(roleCosts([{ at: 40, partial: false, warming: false, groups: [] }])).toEqual({
      complete: 1, missingRoles: 0, peaks: []
    })
  })

  it('keeps two agent roots from the same thread distinct without recording their PIDs', () => {
    const snap = sample(100)
    const owner = snap.groups[0]
    owner.agentRoles = [{ ...totals, role: 'mcpPlaywright' }]
    snap.groups.push({ ...owner, rootPid: 9876, pids: [9876] })
    snap.processes = 2
    const roots = new Map<number, number>()
    const first = idlePoint(snap, ids, roots)
    snap.groups.reverse()
    const second = idlePoint({ ...snap, at: 200 }, ids, roots)
    expect(second.groups.map(g => g.instance)).toEqual([1, 0])
    const summary = roleCosts([first, second])
    expect(summary.peaks.map(p => p.instance)).toEqual([0, 1])
    expect(JSON.stringify([first, second, summary])).not.toMatch(/4567|9876|private-id|private-name/)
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
