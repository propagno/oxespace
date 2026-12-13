// node scripts/chat-perf-report.mjs reports/chat-samples.json [baseline.json]
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const budgets = new Map([['enter-user', 100], ['typing', 50], ['ipc-item-frame', 50]])

export function summarize(sample) {
  if (sample.unit !== 'ms' || !Number.isSafeInteger(sample.runs) || sample.runs < 1 ||
    !Array.isArray(sample.metrics)) throw Error('Invalid benchmark metadata')
  const rows = new Map()
  for (const { label, times } of sample.metrics) {
    if (!/^[a-z-]+$/.test(label) || rows.has(label) || !Array.isArray(times) || !times.length ||
      times.some(v => !Number.isFinite(v) || v < 0)) throw Error('Invalid timing series')
    const sorted = [...times].sort((a, b) => a - b)
    const at = q => sorted[Math.ceil(q * sorted.length) - 1]
    rows.set(label, { n: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) })
  }
  for (const label of budgets.keys()) {
    if (rows.get(label)?.n !== sample.runs * (label === 'ipc-item-frame' ? 20 : 1)) throw Error('Incomplete series ' + label)
  }
  return rows
}

export function report(sample, baseline) {
  if (baseline && ['probe', 'platform', 'arch', 'unit', 'warmups', 'runs'].some(k => baseline[k] !== sample[k])) {
    throw Error('Incompatible benchmark conditions')
  }
  const before = baseline && summarize(baseline)
  const lines = ['| Metric (ms) | n | p50 | p95 | p99 | Max | Δ p95 (ms) | p95 target |',
    '|---|---:|---:|---:|---:|---:|---:|---:|']
  for (const [label, { n, p50, p95, p99, max }] of summarize(sample)) {
    const previous = before?.get(label)
    const delta = previous ? (p95 - previous.p95).toFixed(1) : '—'
    const target = budgets.get(label)
    const note = target ? (p95 > target ? 'above ' : '≤ ') + target : '—'
    lines.push(['', label, n, ...[p50, p95, p99, max].map(v => v.toFixed(1)), delta, note, ''].join(' | '))
  }
  return lines.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = path => JSON.parse(readFileSync(path, 'utf8'))
  console.log(report(read(process.argv[2]), process.argv[3] && read(process.argv[3])))
}
