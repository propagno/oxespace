import test from 'node:test'
import assert from 'node:assert/strict'
import { summarize, summarizeIdle } from './summarize-resource-load.mjs'

function sample(at, app, agent) {
  return {
    at, processes: 2, privateResidentBytes: agent === undefined ? undefined : (app + agent) * 2 ** 20,
    groups: [
      { kind: 'app', processes: 1, privateResidentBytes: app * 2 ** 20 },
      { kind: 'agent', processes: 1, privateResidentBytes: agent === undefined ? undefined : agent * 2 ** 20 }
    ]
  }
}

test('keeps peaks in their own frame and counts missing private readings', () => {
  const result = summarize([sample(1, 1, 8), sample(2, 7, 0), sample(3, 2)])
  assert.deepEqual(result.total.privateMiB, { n: 2, median: 8, p95: 9, peak: 9 })
  assert.equal(result.appAndDaemon.privateMiB.n, 3)
  assert.equal(result.agentTrees.privateMiB.n, 2)
  assert.equal(result.privateCoverageComplete, false)
  assert.deepEqual(result.missingKinds, ['agent'])
})

test('rejects duplicated frames, inconsistent totals and unusable datasets', () => {
  const s = sample(1, 1, 2)
  assert.throws(() => summarize([s, s]), /order/)
  assert.throws(() => summarize([{ ...s, processes: 3 }]), /Process/)
  assert.throws(() => summarize([{ ...s, privateResidentBytes: 0 }]), /Private/)
  assert.throws(() => summarize([{ ...s, warming: true }, { ...s, at: 2, partial: true }]), /usable/)
})

test('reports excluded frames even when all usable private readings are complete', () => {
  const result = summarize([{ ...sample(1, 1), warming: true }, { ...sample(2, 2), partial: true }, sample(3, 1, 1)])
  assert.equal(result.warming, 1)
  assert.equal(result.partial, 1)
  assert.equal(result.missingPrivateIncludingWarmup, 2)
  assert.equal(result.privateCoverageComplete, true)
  assert.equal(result.usable, 1)
})

test('keeps agent hints exclusive, preserves missing counters and rejects duplicate roles', () => {
  const a = sample(1, 2, 3)
  const b = sample(2, 2, 3)
  const parts = [{ role: 'mcpRelay', processes: 1, memoryBytes: 5, privateResidentBytes: 3 * 2 ** 20 }]
  Object.assign(a.groups[1], { memoryBytes: 5, agentRoles: parts })
  const result = summarize([a, b])
  assert.equal(result.total.privateMiB.median, 5)
  assert.equal(result.agentBreakdown.covered, 1)
  assert.equal(result.agentBreakdown.agentFrames, 2)
  assert.equal(result.agentBreakdown.byRole.mcpRelay.privateMiB.median, 3)
  assert.equal(summarize([b]).agentBreakdown.byRole, null)
  delete parts[0].privateResidentBytes
  assert.throws(() => summarize([a]), /role totals/)
  delete a.privateResidentBytes
  delete a.groups[1].privateResidentBytes
  assert.equal(summarize([a]).agentBreakdown.byRole.mcpRelay.privateMiB, null)
  parts.push(parts[0])
  assert.throws(() => summarize([a]), /Invalid agent roles/)
})

function windowSamples(ttl = 5, minutes = ttl || 15) {
  const duration = (minutes + 2) * 60_000
  const rows = [{ event: 'start', count: 1, start: 0, ttl, duration }]
  for (let at = 0; at < duration; at += 5000) {
    const s = sample(at, 15, 23)
    s.groups[1].conversation = 0
    if (ttl && at >= duration - 80_000) {
      s.groups.pop()
      s.processes = 1
      s.privateResidentBytes = 15 * 2 ** 20
    }
    rows.push({ event: 'sample', ...s })
  }
  rows.push({ event: 'end', remaining: ttl ? 0 : 1, suspended: ttl ? 1 : 0, valid: duration / 5000 })
  return rows
}

test('compares like idle windows, including a control with suspension off', () => {
  const result = summarizeIdle(windowSamples())
  assert.equal(result.first.total.privateMiB.median, 38)
  assert.equal(result.final.total.privateMiB.median, 15)
  assert.equal(result.final.agentTrees.processes.peak, 0)
  assert.equal(summarizeIdle(windowSamples(0)).final.agentTrees.processes.median, 1)
  assert.equal(summarizeIdle(windowSamples(0, 5)).duration, result.duration)
  assert.throws(() => summarizeIdle(windowSamples(15, 5)), /Invalid idle window/)
})

test('separates RSS and PSS and rejects stale or incomplete Linux totals', () => {
  const rows = windowSamples()
  const s = rows[2]
  for (const g of s.groups) Object.assign(g, { memoryBytes: 32 * 2 ** 20, pssBytes: 23 * 2 ** 20 })
  Object.assign(s, { memoryBytes: 64 * 2 ** 20, pssBytes: 46 * 2 ** 20, pssSampledAt: s.at, pssProcesses: 2 })
  const { all, final } = summarizeIdle(rows)
  assert.equal(all.rssMiB.median, 64)
  assert.equal(all.pssMiB.median, 46)
  assert.equal(all.pssMiB.n, 1)
  assert.equal(final.pssMiB, null)
  s.pssProcesses = 1
  assert.throws(() => summarizeIdle(rows), /PSS/)
  s.pssProcesses = 2
  s.pssSampledAt -= 31_000
  assert.throws(() => summarizeIdle(rows), /PSS/)
})

test('does not qualify separate owner sightings as concurrent conversations', () => {
  const disjoint = windowSamples()
  disjoint[0].count = 2
  disjoint.at(-1).suspended = 2
  for (const row of disjoint.slice(1, -1)) {
    if (row.groups[1] && row.at > 60000) row.groups[1].conversation = 1
  }
  assert.throws(() => summarizeIdle(disjoint), /Insufficient/)
})

test('rejects missing owners, gaps, unfinished captures and failed suspensions', () => {
  const broken = windowSamples()
  broken.splice(20, 7)
  assert.throws(() => summarizeIdle(broken), /interrupted/)
  assert.throws(() => summarizeIdle(windowSamples().slice(0, -1)), /Incomplete/)
  const failed = windowSamples()
  failed.at(-1).suspended = 0
  assert.throws(() => summarizeIdle(failed), /confirmed/)
  for (const s of failed.slice(1, -1)) if (s.groups[1]) delete s.groups[1].conversation
  assert.throws(() => summarizeIdle(failed), /Insufficient/)
})
