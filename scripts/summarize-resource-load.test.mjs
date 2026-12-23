import test from 'node:test'
import assert from 'node:assert/strict'
import { summarize } from './summarize-resource-load.mjs'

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
