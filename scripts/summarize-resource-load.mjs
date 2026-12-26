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

// These buckets partition the agent trees. A daemon without this optional
// diagnostic, or a frame with mixed coverage, cannot establish a zero.
function agentBreakdown(frames) {
  const complete = []
  let agentFrames = 0
  const roles = new Set()
  for (const frame of frames) {
    const agents = frame.groups.filter(g => g.kind === 'agent')
    if (!agents.length) continue
    agentFrames++
    if (agents.some(g => !g.agentRoles)) continue
    const groups = []
    for (const agent of agents) {
      const parts = agent.agentRoles
      if (!Array.isArray(parts) || !parts.length || new Set(parts.map(p => p.role)).size !== parts.length ||
        parts.some(p => !Number.isSafeInteger(p.processes) || p.processes < 1)) throw Error('Invalid agent roles')
      for (const field of ['processes', 'memoryBytes', 'privateResidentBytes', 'pssBytes']) {
        const missing = parts.some(p => p[field] === undefined)
        if (missing && agent[field] === undefined) continue
        if (parts.some(p => !Number.isSafeInteger(p[field]) || p[field] < 0) ||
          parts.reduce((n, p) => n + p[field], 0) !== agent[field]) throw Error('Agent role totals disagree')
      }
      for (const part of parts) {
        roles.add(part.role)
        groups.push(part)
      }
    }
    complete.push({ groups })
  }
  if (!complete.length) return { agentFrames, covered: 0, byRole: null }
  const byRole = Object.fromEntries([...roles].sort().map(role =>
    [role, groupStats(complete, p => p.role === role)]))
  return { agentFrames, covered: complete.length, byRole }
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
    agentBreakdown: agentBreakdown(frames),
    mcp: groupStats(frames, group => group.kind === 'mcp'),
    remaining: groupStats(frames, group => !['app', 'daemon', 'agent', 'mcp'].includes(group.kind))
  }
}

// RSS can count shared pages multiple times. Keep it separate from private
// memory and from Linux PSS, where only a fully covered frame is comparable.
function idleStats(samples) {
  const stats = summarize(samples)
  const frames = samples.filter(s => !s.partial && !s.warming)
  const pss = []
  const rss = []
  for (const s of frames) {
    if (s.memoryBytes !== undefined) {
      if (!Number.isSafeInteger(s.memoryBytes) || s.memoryBytes < 0 ||
        s.groups.reduce((n, g) => n + g.memoryBytes, 0) !== s.memoryBytes) throw Error('Invalid RSS')
      rss.push(s.memoryBytes / 2 ** 20)
    }
    if (s.pssBytes === undefined) continue
    if (s.pssProcesses !== s.processes || !Number.isSafeInteger(s.pssSampledAt) ||
      s.pssSampledAt > s.at || s.at - s.pssSampledAt > 30_000 ||
      !s.groups.every(g => Number.isSafeInteger(g.pssBytes) && g.pssBytes >= 0) ||
      s.groups.reduce((n, g) => n + g.pssBytes, 0) !== s.pssBytes) throw Error('Invalid PSS')
    pss.push(s.pssBytes / 2 ** 20)
  }
  return { ...stats, rssMiB: distribution(rss), pssMiB: distribution(pss) }
}

// Compare equal one-minute windows. The last begins after the idle limit
// plus one full sweep. Keep the middle of the run available for diagnosis.
export function summarizeIdle(records) {
  const header = records[0], end = records.at(-1)
  if (header?.event !== 'start' || end?.event !== 'end') throw Error('Incomplete idle window')
  const { count, start, duration, ttl } = header
  if (!Number.isSafeInteger(start) || ![1, 2, 4, 8].includes(count) ||
    ![0, 5, 15].includes(ttl) || ![420_000, 1_020_000].includes(duration) ||
    (ttl && duration !== (ttl + 2) * 60_000)) throw Error('Invalid idle window')
  const samples = records.slice(1, -1)
  let last = start
  const observed = new Set()
  let remaining
  for (const sample of samples) {
    if (sample.event !== 'sample' || sample.at < start || sample.at > start + duration + 30_000) throw Error('Invalid idle sample')
    if (sample.partial || sample.warming) continue
    if (sample.at - last > 30_000) throw Error('Idle coverage interrupted')
    last = sample.at
    const owners = new Set()
    for (const group of sample.groups) {
      if (group.kind !== 'agent' || group.conversation === undefined) continue
      if (!Number.isInteger(group.conversation) || group.conversation < 0 || group.conversation >= count) throw Error('Invalid owner')
      observed.add(group.conversation)
      owners.add(group.conversation)
    }
    remaining = owners.size
  }
  const all = idleStats(samples)
  if (last < start + duration - 30_000 || all.usable !== end.valid || observed.size !== count ||
    all.usable < Math.ceil(duration / 5000 * 0.8)) throw Error('Insufficient idle observations')
  if (remaining !== end.remaining || end.remaining !== (ttl ? 0 : count) ||
    end.suspended !== (ttl ? count : 0)) throw Error('Suspension not confirmed')
  const first = idleStats(samples.filter(s => s.at < start + 60_000))
  const final = idleStats(samples.filter(s => s.at >= start + duration - 60_000 && s.at < start + duration))
  if (first.usable < 8 || final.usable < 8) throw Error('Insufficient edge coverage')
  return { count, ttl, duration, suspended: end.suspended, all, first, final }
}

if (process.argv[1] === import.meta.filename && process.argv[2] === '--idle') {
  const records = readFileSync(process.argv[3], 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line))
  console.log(JSON.stringify(summarizeIdle(records)))
} else if (process.argv[1] === import.meta.filename) {
  const rows = readFileSync(process.argv[2], 'utf8').split(/\r?\n/).filter(line => line.startsWith('{"provider":'))
  if (!rows.length) throw Error('No live resource runs found')
  for (const line of rows) {
    const { provider, count, samples, timings, visible } = JSON.parse(line)
    console.log(JSON.stringify({ provider, count, ...summarize(samples), timings, visible }))
  }
}
