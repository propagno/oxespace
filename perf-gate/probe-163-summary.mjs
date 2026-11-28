// PERF-163 probe table. Reads the `[PROBE] <metric> {json}` lines of e2e/perf/probe-163.ts from one OS's perf-gate
// results folder (rounds/<side>-r<n>-probe.log, heads.json for the refs) and prints, per measured value, each side's
// median over every sample (all rounds pooled), p90 and p95 when there are at least 5 samples, the number of samples,
// Δ C − B of the medians, and the paired per-round Δ (median and range of the round medians' differences).
// Below the table: process memory by process, the renderer CPU profile's top functions (summed over the rounds) for
// the terminal flood and the streamed turn, the end-of-turn scroll jumps with what changed size, and probe errors.
// Usage: node perf-gate/probe-163-summary.mjs <results folder> <label> [--json <out.json>]
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [dir, label = ''] = process.argv.slice(2)
const option = name => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null
const jsonOut = option('--json')
const heads = existsSync(join(dir, 'heads.json')) ? JSON.parse(readFileSync(join(dir, 'heads.json'), 'utf8')) : []
const refName = side => heads.find(h => h.side === side)?.ref ?? side
const roundsDir = existsSync(join(dir, 'rounds')) ? join(dir, 'rounds') : dir

/** records[side] = [{ metric, round, data }] */
const records = {}
for (const file of existsSync(roundsDir) ? readdirSync(roundsDir) : []) {
  const m = file.match(/^([A-Z]|[a-z]+)-r(\d+)-probe\.log$/) ?? file.match(/^probe-([A-Za-z]+)\.log$/)
  if (!m) continue
  const side = m[1]
  const round = Number(m[2] ?? 1)
  for (const line of readFileSync(join(roundsDir, file), 'utf8').split(/\r?\n/)) {
    const at = line.indexOf('[PROBE] ')
    if (at < 0) continue
    const rest = line.slice(at + 8)
    const brace = rest.indexOf(' {')
    if (brace < 0) continue
    try { (records[side] ??= []).push({ metric: rest.slice(0, brace).trim(), round, data: JSON.parse(rest.slice(brace + 1)) }) } catch { /* partial line */ }
  }
}
const sides = Object.keys(records).sort()
const BASE = sides.includes('B') ? 'B' : sides[0]
const CAND = sides.includes('C') ? 'C' : sides[sides.length - 1]

const median = xs => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN }
const quantile = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))] : NaN }
function raw(data, path) {
  let v = data
  for (const key of path.split('.')) v = v == null ? undefined : v[key]
  return v
}
function pick(data, path) {
  if (path.startsWith('len:')) { const v = raw(data, path.slice(4)); return Array.isArray(v) ? v.length : NaN }
  if (path.startsWith('med:')) { const v = raw(data, path.slice(4)); return Array.isArray(v) ? median(v.filter(Number.isFinite)) : NaN }
  if (path.startsWith('sum:')) {
    const [objectPath, prefix = ''] = path.slice(4).split('|')
    const v = raw(data, objectPath)
    if (!v || typeof v !== 'object') return NaN
    const hits = Object.entries(v).filter(([k, x]) => k.startsWith(prefix) && Number.isFinite(x))
    return hits.length ? hits.reduce((a, [, x]) => a + x, 0) : NaN
  }
  const v = raw(data, path)
  return typeof v === 'number' ? v : NaN
}
function samples(side, metric, path, filter) {
  const out = []
  for (const r of records[side] ?? []) {
    if (r.metric !== metric || r.data.error) continue
    if (filter && !filter(r.data)) continue
    if (path === 'pool:samples') { for (const x of r.data.samples ?? []) if (Number.isFinite(x)) out.push({ round: r.round, v: x }); continue }
    const v = pick(r.data, path)
    if (Number.isFinite(v)) out.push({ round: r.round, v })
  }
  return out
}

// [section, row label, metric, path, unit, filter?]
const ROWS = []
const row = (section, name, metric, path, unit = 'ms', filter) => ROWS.push({ section, name, metric, path, unit, filter })
// Start
row('Start', 'Fresh profile: process → interactive (oxe:interactive)', 'start: fresh', 'interactiveMs')
row('Start', 'Fresh profile: process → first paint', 'start: fresh', 'firstPaintMs')
row('Start', 'Fresh profile: process → first contentful paint', 'start: fresh', 'firstContentfulPaintMs')
row('Start', 'Fresh profile: process → largest contentful paint', 'start: fresh', 'largestContentfulPaintMs')
row('Start', 'Fresh profile: runner spawn → main process start', 'start: fresh', 'spawnToProcessMs')
row('Start', 'Restored profile (warm): process → interactive', 'start: restored', 'interactiveMs')
row('Start', 'Restored profile (warm): process → first contentful paint', 'start: restored', 'firstContentfulPaintMs')
row('Start', 'Restored profile (warm): process → workspace grid', 'start: restored', 'restoredGridMs')
row('Start', 'Restored profile (warm): process → 4 terminals running', 'start: restored', 'restoredTerminalsRunningMs')
// Workspace
for (const n of [1, 4, 8]) {
  row('Workspace', `Open ${n} pane(s): Launch → grid with every pane`, `workspace open: ${n} panes`, 'gridMs')
  row('Workspace', `Open ${n} pane(s): Launch → every PTY running`, `workspace open: ${n} panes`, 'readyMs')
  row('Workspace', `Open ${n} pane(s): long tasks during open (total)`, `workspace open: ${n} panes`, 'longTasks.totalMs')
}
// Terminal
row('Terminal', 'Key echo, idle (pooled keys)', 'terminal: key echo idle', 'pool:samples')
row('Terminal', 'Flood 16 MiB: throughput', 'terminal: flood 16 MiB', 'mibPerSecond', 'MiB/s')
row('Terminal', 'Flood 16 MiB: command → last byte in renderer', 'terminal: flood 16 MiB', 'doneMs')
row('Terminal', 'Flood 16 MiB: frame interval p95', 'terminal: flood 16 MiB', 'frames.p95')
row('Terminal', 'Flood 16 MiB: longest frame', 'terminal: flood 16 MiB', 'frames.max')
row('Terminal', 'Flood 16 MiB: frames over 50 ms', 'terminal: flood 16 MiB', 'frames.over50', 'n')
row('Terminal', 'Flood 16 MiB: renderer long tasks (total)', 'terminal: flood 16 MiB', 'longTasks.totalMs')
row('Terminal', 'Flood 16 MiB: longest renderer long task', 'terminal: flood 16 MiB', 'longTasks.maxMs')
row('Terminal', 'Flood 16 MiB: main process CPU', 'terminal: flood 16 MiB', 'cpuPercent.Browser', '%')
row('Terminal', 'Flood 16 MiB: renderer CPU', 'terminal: flood 16 MiB', 'cpuPercent.Tab', '%')
row('Terminal', 'Flood 16 MiB: utility processes CPU (pty host + others)', 'terminal: flood 16 MiB', 'sum:cpuPercent|Utility', '%')
row('Terminal', 'Flood 16 MiB: GPU process CPU', 'terminal: flood 16 MiB', 'cpuPercent.GPU', '%')
row('Terminal', 'Flood 16 MiB: main event-loop delay p95 (net)', 'terminal: flood 16 MiB', 'mainLoop.p95')
row('Terminal', 'Flood 16 MiB: main event-loop delay max (net)', 'terminal: flood 16 MiB', 'mainLoop.max')
row('Terminal', 'Key echo under a 24 MiB flood (median per round)', 'terminal: key echo under load', 'median')
row('Terminal', 'Key echo under a 24 MiB flood (p95 per round)', 'terminal: key echo under load', 'p95')
row('Terminal', 'Key echo under a 24 MiB flood (max per round)', 'terminal: key echo under load', 'max')
row('Terminal', 'Flood 24 MiB with typing: throughput', 'terminal: key echo under load', 'mibPerSecond', 'MiB/s')
row('Terminal', 'Pane focus switch (median per round)', 'terminal: pane focus switch', 'median')
row('Terminal', 'Resize, window narrows: resize event → xterm reflowed', 'terminal: resize reflow', 'shrink.median')
row('Terminal', 'Resize, window widens: resize event → xterm reflowed', 'terminal: resize reflow', 'grow.median')
row('Terminal', 'Memory, 2 panes before output (working set, all processes)', 'memory: terminal scrollback', 'before.totalMb', 'MB')
row('Terminal', 'Memory after 40 MiB of output (working set, all processes)', 'memory: terminal scrollback', 'afterFlood40.totalMb', 'MB')
row('Terminal', 'Renderer JS heap after 40 MiB of output', 'memory: terminal scrollback', 'afterFlood40.rendererHeapMb', 'MB')
// OxeChat
for (const id of ['probe-30', 'probe-500', 'probe-2000', 'probe-2000-full']) {
  const n = id.replace('probe-', '').replace('-full', ' (one 2,000-event window)')
  row('OxeChat open', `${n} events, cold: click → last answer painted`, `chat open: ${id} cold`, 'contentMs')
  row('OxeChat open', `${n} events, cold: click → interactive (last long task ended)`, `chat open: ${id} cold`, 'interactiveMs')
  row('OxeChat open', `${n} events, cold: renderer heap growth`, `chat open: ${id} cold`, 'rendererHeapGrowthMb', 'MB')
  row('OxeChat open', `${n} events, warm: click → last answer painted`, `chat open: ${id} warm`, 'contentMs')
}
const turn = (name, path, unit = 'ms') => row('OxeChat turn', name, 'chat turn: first', path, unit) // first turn only; second below
turn('Enter → request reaches main (thread:send)', 'enterToIpcMs')
turn('Enter → prompt shown in the conversation', 'enterToUserVisibleMs')
turn('Enter → first token painted (150 ms tool lead + 6 tools + approval in between)', 'enterToFirstTokenMs')
turn('First token: emitted in main → painted', 'firstTokenLagMs')
turn('Streamed token: emitted → painted (median of 4 markers)', 'med:tokenLagMs')
turn('Last token: emitted → painted', 'lastTokenLagMs')
turn('Tool row: emitted → painted (median of 2)', 'med:toolRowLagMs')
turn('Approval: emitted → painted', 'approvalLagMs')
turn('Turn finished → DOM quiet', 'finishToQuietMs')
turn('Renderer long tasks while streaming (total)', 'streamingLongTasks.totalMs')
turn('Longest renderer long task while streaming', 'streamingLongTasks.maxMs')
turn('Renderer long tasks in the 1 s after the finish (total)', 'finishLongTasks.totalMs')
turn('Frame interval p95 over the turn', 'frames.p95')
turn('Longest frame over the turn', 'frames.max')
turn('Cumulative layout shift over the turn', 'layoutShift.cls', 'CLS')
turn('Frames away from the bottom while following', 'len:scrollAway', 'n')
row('OxeChat turn', 'Second turn: streamed token emitted → painted', 'chat turn: second', 'med:tokenLagMs')
row('OxeChat turn', 'Second turn: renderer long tasks while streaming (total)', 'chat turn: second', 'streamingLongTasks.totalMs')
row('OxeChat turn', 'Second turn: frames away from the bottom', 'chat turn: second', 'len:scrollAway', 'n')
row('OxeChat turn', 'thread-jitter replica: frames away from the bottom when a turn finishes', 'chat jitter: turn finishes', 'framesAway', 'n')
row('OxeChat turn', 'thread-jitter replica: largest distance from the bottom', 'chat jitter: turn finishes', 'maxDistance', 'px')
// Transitions
for (const kind of ['code→chat', 'chat→chat', 'chat→code', 'workspace→workspace']) {
  row('Transitions', `${kind}: input → target painted (median of 25 round trips)`, `transition: ${kind}`, 'median')
  row('Transitions', `${kind}: p95 of 25 round trips`, `transition: ${kind}`, 'p95')
  row('Transitions', `${kind}: first transition of the session`, `transition: ${kind}`, 'first')
  row('Transitions', `${kind}: terminal mounts over 25 round trips`, `transition: ${kind}`, 'terminalMounts', 'n')
  row('Transitions', `${kind}: full thread reads over 25 round trips`, `transition: ${kind}`, 'fullThreadReads', 'n')
}
// Memory
row('Memory', 'Idle after a fresh start, 4 terminals (working set, all processes)', 'memory: idle after fresh start', 'totalMb', 'MB')
row('Memory', 'Idle after a fresh start: main', 'memory: idle after fresh start', 'byType.Browser', 'MB')
row('Memory', 'Idle after a fresh start: renderer', 'memory: idle after fresh start', 'byType.Tab', 'MB')
row('Memory', 'Idle after a fresh start: GPU', 'memory: idle after fresh start', 'byType.GPU', 'MB')
row('Memory', 'Idle after a fresh start: utility processes', 'memory: idle after fresh start', 'sum:byType|Utility', 'MB')
row('Memory', 'Idle after a fresh start (private bytes, Windows only)', 'memory: idle after fresh start', 'totalPrivateMb', 'MB')
row('Memory', 'Idle after a restored start, 4 terminals (working set)', 'memory: idle after restored start', 'totalMb', 'MB')
row('Memory', 'Round trips: start (working set)', 'memory: round trips', 'rt0.totalMb', 'MB')
row('Memory', 'Round trips: after 25 (working set)', 'memory: round trips', 'rt25.totalMb', 'MB')
row('Memory', 'Round trips: renderer heap after 25', 'memory: round trips', 'rt25.rendererHeapMb', 'MB')
row('Memory', 'Growth per round trip, rt5 → rt25 (working set)', 'memory: round trips', 'growthPerRoundTrip.totalMb', 'MB')
row('Memory', 'Growth per round trip, rt5 → rt25 (renderer heap)', 'memory: round trips', 'growthPerRoundTrip.rendererHeapMb', 'MB')
row('Memory', 'Growth per round trip, rt5 → rt25 (main heap)', 'memory: round trips', 'growthPerRoundTrip.mainHeapMb', 'MB')

const fmt = x => !Number.isFinite(x) ? 'n/a' : Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(2)
const signed = x => (Number.isFinite(x) && x > 0 ? '+' : '') + fmt(x)
const out = []
const table = []
out.push(`### PERF-163 probes · ${label}`, '')
out.push(`Sides: ${sides.map(s => `${s} = \`${refName(s)}\``).join(' · ')}. Values: median over every sample of every round (p90/p95 when n ≥ 5); Δ = ${refName(CAND)} − ${refName(BASE)} of the medians; paired Δ = median [min, max] of the per-round differences.`, '')
let section = ''
for (const r of ROWS) {
  if (r.section !== section) {
    section = r.section
    out.push('', `#### ${section}`, '', `| Metric | unit | ${sides.map(s => `${refName(s)} median (p90/p95, n)`).join(' | ')} | Δ ${refName(CAND)} − ${refName(BASE)} | paired Δ per round |`, `|---|---|${sides.map(() => '---:').join('|')}|---:|---:|`)
  }
  const per = Object.fromEntries(sides.map(s => [s, samples(s, r.metric, r.path, r.filter)]))
  const stats = Object.fromEntries(sides.map(s => { const v = per[s].map(x => x.v); return [s, { n: v.length, median: median(v), p90: quantile(v, 0.9), p95: quantile(v, 0.95) }] }))
  const roundMedians = s => { const by = {}; for (const x of per[s]) (by[x.round] ??= []).push(x.v); return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, median(v)])) }
  const rb = roundMedians(BASE), rc = roundMedians(CAND)
  const paired = Object.keys(rc).filter(k => k in rb).map(k => rc[k] - rb[k])
  const delta = stats[CAND]?.median - stats[BASE]?.median
  const cell = s => { const x = stats[s]; return x.n ? `${fmt(x.median)}${x.n >= 5 ? ` (${fmt(x.p90)}/${fmt(x.p95)}, ${x.n})` : ` (n=${x.n})`}` : 'n/a' }
  const pairedText = paired.length ? `${signed(median(paired))} [${signed(Math.min(...paired))}, ${signed(Math.max(...paired))}] (${paired.length})` : 'n/a'
  out.push(`| ${r.name} | ${r.unit} | ${sides.map(cell).join(' | ')} | ${signed(delta)}${Number.isFinite(delta) && stats[BASE].median ? ` (${signed(delta / stats[BASE].median * 100)}%)` : ''} | ${pairedText} |`)
  table.push({ section: r.section, metric: r.name, unit: r.unit, stats, delta, paired })
}

// Process memory by process (median working set), for the idle and round-trip samples.
out.push('', '#### Memory by process (median working set MB; Windows private bytes in parentheses)', '')
for (const [metric, path] of [['memory: idle after fresh start', ''], ['memory: round trips', 'rt25'], ['memory: terminal scrollback', 'afterFlood40']]) {
  const keys = new Set()
  for (const s of sides) for (const r of records[s] ?? []) if (r.metric === metric && !r.data.error) Object.keys((path ? r.data[path] : r.data)?.byType ?? {}).forEach(k => keys.add(k))
  if (!keys.size) continue
  out.push(`- ${metric}${path ? ` (${path})` : ''}: ` + [...keys].sort().map(k => `${k} ${sides.map(s => {
    const ws = (records[s] ?? []).filter(r => r.metric === metric && !r.data.error).map(r => (path ? r.data[path] : r.data)?.byType?.[k]).filter(Number.isFinite)
    const pv = (records[s] ?? []).filter(r => r.metric === metric && !r.data.error).map(r => (path ? r.data[path] : r.data)?.privateByType?.[k]).filter(x => Number.isFinite(x) && x > 0)
    return `${s} ${fmt(median(ws))}${pv.length ? ` (${fmt(median(pv))})` : ''}`
  }).join(' / ')}`).join(' · '))
}

// Renderer CPU profile: top self time, summed over the rounds.
for (const metric of ['terminal: flood 16 MiB', 'chat turn: first']) {
  out.push('', `#### Renderer CPU profile, ${metric} (self time ms summed over rounds; total profiled ms)`, '')
  for (const s of sides) {
    const fns = new Map(), files = new Map()
    let total = 0
    for (const r of records[s] ?? []) {
      if (r.metric !== metric || !r.data.profile) continue
      total += r.data.profile.totalMs
      for (const [k, v] of r.data.profile.topFunctions) fns.set(k, (fns.get(k) ?? 0) + v)
      for (const [k, v] of r.data.profile.topFiles) files.set(k, (files.get(k) ?? 0) + v)
    }
    const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `\`${k}\` ${v}`).join(', ')
    out.push(`- ${refName(s)} (total ${total} ms): files ${top(files, 6)}`, `  - functions ${top(fns, 10)}`)
  }
}

// Scroll jumps with attribution.
out.push('', '#### Frames away from the bottom (first two per side, with what changed size that frame)', '')
for (const s of sides) {
  const jumps = []
  for (const r of records[s] ?? []) {
    if (r.metric === 'chat jitter: turn finishes') for (const a of r.data.away ?? []) jumps.push(`r${r.round} jitter#${r.data.repeat} ${a.distance}px [${(a.changed ?? []).join(' ')}] dom{${(a.dom ?? []).slice(0, 5).join(' ')}}`)
    if (r.metric.startsWith('chat turn:')) for (const a of r.data.scrollAway ?? []) jumps.push(`r${r.round} ${r.metric} +${a.at}ms ${a.distance}px [${(a.changed ?? []).join(' ')}]`)
  }
  out.push(`- ${refName(s)}: ${jumps.length} frame(s)${jumps.length ? '; ' + jumps.slice(0, 4).join(' ; ') : ''}`)
}

// Errors.
const errors = []
for (const s of sides) for (const r of records[s] ?? []) if (r.data.error) errors.push(`${s} r${r.round} ${r.metric}: ${r.data.error}`)
out.push('', `#### Probe errors (${errors.length})`, '', ...(errors.length ? errors.slice(0, 40).map(e => `- ${e}`) : ['- none']))
console.log(out.join('\n'))
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ label, heads, table, records }, null, 1))
