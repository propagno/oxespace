import { readFileSync } from 'node:fs'

function distribution(values) {
  if (!values.length) return null
  const sorted = values.sort((a, b) => a - b)
  const n = sorted.length
  return {
    n, median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    p95: sorted[Math.ceil(n * .95) - 1], peak: sorted[n - 1]
  }
}

// Aggregate within the same frame first. Never add independent peaks or replace missing counters by zero.
function groupStats(frames, include) {
  const mib = [], pids = []
  for (const frame of frames) {
    const groups = frame.groups.filter(include)
    pids.push(groups.reduce((count, group) => count + group.processes, 0))
    if (groups.every(group => Number.isSafeInteger(group.privateResidentBytes))) {
      mib.push(groups.reduce((sum, group) => sum + group.privateResidentBytes, 0) / 2 ** 20)
    }
  }
  return { privateMiB: distribution(mib), processes: distribution(pids) }
}

export function summarize(samples) {
  for (const [i, s] of samples.entries()) {
    if (!Number.isFinite(s.at) || (i > 0 && s.at <= samples[i - 1].at)) throw Error('Invalid sample order')
  }
  const frames = samples.filter(s => !s.partial && !s.warming)
  const complete = frames.filter(s => Number.isSafeInteger(s.privateResidentBytes))
  const missingKinds = new Set()
  for (const sample of frames) {
    let sum = 0
    let missing = false
    for (const group of sample.groups) {
      if (!Number.isSafeInteger(group.privateResidentBytes)) {
        missingKinds.add(group.kind)
        missing = true
      } else sum += group.privateResidentBytes
    }
    if ((missing ? undefined : sum) !== sample.privateResidentBytes) throw Error('Private memory totals disagree')
    if (sample.groups.reduce((n, g) => n + g.processes, 0) !== sample.processes) throw Error('Process totals disagree')
  }
  if (!frames.length) throw Error('No usable resource snapshots')
  return {
    samples: samples.length, usable: frames.length, privateSamples: complete.length,
    warming: samples.filter(s => s.warming).length,
    partial: samples.filter(s => s.partial).length,
    missingPrivateIncludingWarmup: samples.filter(s => !Number.isSafeInteger(s.privateResidentBytes)).length,
    missingKinds: [...missingKinds], peakProcesses: Math.max(...frames.map(s => s.processes)),
    observedPrivatePeakMiB: complete.length ? Math.max(...complete.map(s => s.privateResidentBytes)) / 2 ** 20 : null,
    privateCoverageComplete: complete.length === frames.length,
    observedMs: frames.at(-1).at - frames[0].at,
    total: groupStats(frames, () => true),
    appAndDaemon: groupStats(frames, group => ['app', 'daemon'].includes(group.kind)),
    agentTrees: groupStats(frames, group => group.kind === 'agent'),
    mcp: groupStats(frames, group => group.kind === 'mcp'),
    remaining: groupStats(frames, group => !['app', 'daemon', 'agent', 'mcp'].includes(group.kind))
  }
}

if (process.argv[1] === import.meta.filename) {
  const rows = readFileSync(process.argv[2], 'utf8').split(/\r?\n/).filter(line => line.startsWith('{"provider":'))
  if (!rows.length) throw Error('No live resource runs found')
  for (const line of rows) {
    const { provider, count, samples, timings } = JSON.parse(line)
    console.log(JSON.stringify({ provider, count, ...summarize(samples), timings }))
  }
}
