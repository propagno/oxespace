import assert from 'node:assert/strict'
import { test } from 'node:test'
import { report, summarize } from './chat-perf-report.mjs'

const sample = {
  unit: 'ms', runs: 2, platform: 'win32', arch: 'x64', warmups: 1,
  metrics: [
    { label: 'enter-user', times: [100, 1] },
    { label: 'typing', times: [10, 52] },
    { label: 'ipc-item-frame', times: [...Array(38).fill(3), 20, 90] }
  ]
}

test('computes nearest rank without sorting the input or dropping tails', () => {
  assert.deepEqual(summarize(sample).get('ipc-item-frame'), { n: 40, p50: 3, p95: 3, p99: 90, max: 90 })
  assert.match(report(sample, sample), /0\.0 \| above 50/)
  assert.deepEqual(sample.metrics[0].times, [100, 1])
})

test('rejects missing frames, invalid timing, duplicate metrics and mismatched hosts', () => {
  assert.throws(() => summarize({ ...sample, runs: 3 }), /Incomplete/)
  assert.throws(() => summarize({ ...sample, metrics: [{ label: 'typing', times: [NaN] }] }), /Invalid/)
  assert.throws(() => summarize({ ...sample, metrics: [...sample.metrics, sample.metrics[0]] }), /Invalid/)
  assert.throws(() => report(sample, { ...sample, probe: 2 }), /Incompatible/)
  assert.throws(() => report(sample, { ...sample, arch: 'arm64' }), /Incompatible/)
})
