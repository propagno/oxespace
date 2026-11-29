/**
 * PERF PROBE (OXE-548): the main loop while the app logs a lot. Opt-in: it runs only when manual-ops.yml asks for this one
 * spec (SPEC=e2e/acceptance/PERF-main-io.spec.ts) or with OXESPACE_PERF_MAIN_IO=1. Report only: no number fails it.
 *
 * Seeded as a heavy user's week leaves it: runtime.{0,1,2}.jsonl and performance.{0,1,2}.jsonl near their 512 KiB cap
 * with six days of lines, and an incident journal of 490 kinds. Then, for HEAVY_MS, at once:
 *  - 200 lines a second into the app's own electron-log file (the main.log every service writes to);
 *  - 20 window requests a second that fail in their handler (each one an incident, so the journal is rewritten);
 *  - 20 "time to first answer" reports a second, each a distinct runtime event (a runtime.jsonl line);
 *  - and the app's own timers: the runtime log's minute window and prune, the performance journal's five-minute one.
 * Measured in the main process: the event-loop delay (monitorEventLoopDelay, p50 / p99 / max beyond its tick) and a
 * 10 ms ticker that counts the gaps ≥ 50 ms, ≥ 200 ms and ≥ 1 s (the long tasks the main loop had), with the longest.
 *
 * A second test (`-g "awaiting discovery"`) runs three agent panes whose session is not on disk yet, with their details
 * panel's poll (terminal:status every 2.5 s each), over an Antigravity home of 400 sessions and a 2 MB history: the
 * look the status runs for each of them.
 *
 * Output: `[MAINIO] <section> | <metric> | <value>` lines and `[MAINIO-RAW]` JSON, under test-results/perf-main-io/.
 */
import { test, type ElectronApplication } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { LOOP_RESOLUTION_MS, loopDelayMs } from '../../shared/perfLoop'
import { DIAGNOSTICS_INCIDENT_CODES } from '../../shared/types/diagnostics'
import { launchForPerf } from '../helpers/perf-launch'
import { modeButton } from '../helpers/modes'

const OPTED_IN = process.env.SPEC === 'e2e/acceptance/PERF-main-io.spec.ts' || process.env.OXESPACE_PERF_MAIN_IO === '1'
const RESULTS = join(process.cwd(), 'test-results', 'perf-main-io', 'results.txt')
const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i
const ROUNDS = Number(process.env.MAIN_IO_ROUNDS ?? (process.platform === 'win32' ? 2 : 1))
/** Long enough for six runtime windows (one a minute) and one performance window (five minutes). */
const HEAVY_MS = Number(process.env.MAIN_IO_HEAVY_MS ?? 6.5 * 60_000)
const QUIET_MS = 30_000
const FILE_BYTES = 512 * 1024
const DAY = 86_400_000

const lines: string[] = []
const raw: Record<string, unknown> = {}
function out(section: string, metric: string, value: number | string, unit = ''): void {
  const line = `[MAINIO] ${section} | ${metric} | ${typeof value === 'number' ? Math.round(value * 10) / 10 : value}${unit ? ` ${unit}` : ''}`
  lines.push(line); console.log(line)
}
function flushResults(): void {
  mkdirSync(dirname(RESULTS), { recursive: true })
  writeFileSync(RESULTS, [...lines, `[MAINIO-RAW] ${JSON.stringify(raw)}`].join('\n') + '\n')
  console.log(`[MAINIO-RAW] ${JSON.stringify(raw)}`)
}

/** One file of `prefix` with lines from `from` to now, just under the cap. */
function seedJsonl(path: string, from: number, line: (at: number, index: number) => object): void {
  const now = Date.now()
  const rows: string[] = []
  let bytes = 0, index = 0
  const target = FILE_BYTES - 8 * 1024
  const estimate = Buffer.byteLength(JSON.stringify(line(now, 0))) + 1
  const count = Math.floor(target / estimate)
  for (; index < count; index++) {
    const text = JSON.stringify(line(Math.round(from + (now - from) * index / count), index)) + '\n'
    if (bytes + Buffer.byteLength(text) > target) break
    rows.push(text); bytes += Buffer.byteLength(text)
  }
  writeFileSync(path, rows.join(''), { mode: 0o600 })
}

function seedDiagnostics(userData: string): void {
  const dir = join(userData, 'diagnostics')
  mkdirSync(dir, { recursive: true })
  const now = Date.now()
  for (let file = 0; file < 3; file++) {
    // .2 is the oldest: six days ago to four, .1 four to two, .0 the last two days.
    const from = now - (6 - 2 * file) * DAY
    const to = from + 2 * DAY - 60_000
    const span = (at: number) => Math.min(at, to)
    seedJsonl(join(dir, `runtime.${2 - file}.jsonl`), from, (at, index) => ({ at: span(at), run: '00000000-0000-4000-8000-000000000000', event: index % 3 ? 'process-start' : 'tool', pid: 1000 + index, pane: (index % 997).toString(16).padStart(16, '0'), state: 'running' }))
    seedJsonl(join(dir, `performance.${2 - file}.jsonl`), from, (at) => ({ at: span(at), run: 'abcdef12', from: span(at) - 300_000, stats: { 'ipc:all': { n: 900, sum: 4100, max: 210, b: [870, 20, 5, 3, 1, 1, 0, 0, 0] }, 'main:loop': { n: 15000, sum: 9000, max: 140, b: [14900, 60, 20, 15, 5, 0, 0, 0, 0] } } }))
  }
  const code = Object.keys(DIAGNOSTICS_INCIDENT_CODES).find(key => key === 'incident.ipc.handlerFailed') ?? Object.keys(DIAGNOSTICS_INCIDENT_CODES)[0]
  const area = (DIAGNOSTICS_INCIDENT_CODES as Record<string, string>)[code]
  const incidents = Array.from({ length: 490 }, (_, index) => ({
    id: `${index.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`, code, area, firstAt: now - 20 * DAY, lastAt: now - (index % 20) * DAY, count: 1 + index, subject: (0x10000000 + index).toString(16)
  }))
  writeFileSync(join(dir, 'incidents.json'), JSON.stringify({ version: 1, incidents }), { mode: 0o600 })
}

function cleanEnv(root: string, dbPath: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !INHERITED.test(key)) env[key] = value
  return { ...env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: dbPath,
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'), CODEX_HOME: join(root, 'codex-home'), GIT_CEILING_DIRECTORIES: root, GH_CONFIG_DIR: join(root, 'gh-config') }
}

async function killApp(app: ElectronApplication): Promise<void> {
  const pid = app.process().pid
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 15_000))])
  if (!pid) return
  try { process.kill(pid, 0) } catch { return }
  try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ }
}

/** The loop histogram and the 10 ms gap ticker, in the main process. */
async function startMeasure(app: ElectronApplication): Promise<void> {
  await app.evaluate((_e, resolution) => {
    const hooks = (process as unknown as { getBuiltinModule: (id: string) => typeof import('node:perf_hooks') }).getBuiltinModule('node:perf_hooks')
    type Scope = { __mainIo?: { loop: ReturnType<typeof hooks.monitorEventLoopDelay>; gaps: number[]; last: number; timer?: ReturnType<typeof setInterval> } }
    const scope = globalThis as unknown as Scope
    if (!scope.__mainIo) {
      const loop = hooks.monitorEventLoopDelay({ resolution })
      scope.__mainIo = { loop, gaps: [], last: performance.now() }
      const state = scope.__mainIo
      state.timer = setInterval(() => {
        const at = performance.now(), gap = at - state.last - 10
        if (gap >= 50) state.gaps.push(gap)
        state.last = at
      }, 10)
    }
    scope.__mainIo.loop.reset(); scope.__mainIo.loop.enable(); scope.__mainIo.gaps.length = 0; scope.__mainIo.last = performance.now()
  }, LOOP_RESOLUTION_MS)
}

async function readMeasure(app: ElectronApplication): Promise<{ p50: number; p99: number; max: number; gaps: number[] }> {
  const value = await app.evaluate(() => {
    const state = (globalThis as unknown as { __mainIo: { loop: { percentile: (p: number) => number; max: number; reset: () => void }; gaps: number[] } }).__mainIo
    const read = { p50: state.loop.percentile(50), p99: state.loop.percentile(99), max: state.loop.max, gaps: state.gaps.splice(0) }
    state.loop.reset()
    return read
  })
  return { p50: loopDelayMs(value.p50), p99: loopDelayMs(value.p99), max: loopDelayMs(value.max), gaps: value.gaps }
}

function report(section: string, measure: { p50: number; p99: number; max: number; gaps: number[] }): void {
  out(section, 'main loop p50', measure.p50, 'ms'); out(section, 'main loop p99', measure.p99, 'ms'); out(section, 'main loop max', measure.max, 'ms')
  out(section, 'main long tasks ≥ 50 ms', measure.gaps.filter(gap => gap >= 50).length, 'count')
  out(section, 'main long tasks ≥ 200 ms', measure.gaps.filter(gap => gap >= 200).length, 'count')
  out(section, 'main long tasks ≥ 1 s', measure.gaps.filter(gap => gap >= 1_000).length, 'count')
  out(section, 'main longest task', measure.gaps.length ? Math.max(...measure.gaps) : 0, 'ms')
  raw[section] = { ...measure, gaps: [...measure.gaps].sort((a, b) => b - a).slice(0, 40).map(gap => Math.round(gap)) }
}

/** 200 electron-log lines a second, through the app's own logger and its file transport. */
async function startLogging(app: ElectronApplication, repo: string): Promise<boolean> {
  return await app.evaluate((_e, root) => {
    const { createRequire } = (process as unknown as { getBuiltinModule: (id: string) => typeof import('node:module') }).getBuiltinModule('node:module')
    let log: { info: (...args: unknown[]) => void } | null = null
    try { log = createRequire(`${root}/package.json`)('electron-log/main') as { info: (...args: unknown[]) => void } } catch { return false }
    const scope = globalThis as unknown as { __mainIoLog?: ReturnType<typeof setInterval> }
    let index = 0
    scope.__mainIoLog = setInterval(() => { for (let i = 0; i < 20; i++) log!.info(`[perf-probe] heavy logging line ${index++} ${'x'.repeat(120)}`) }, 100)
    return true
  }, repo)
}

/** An `agy` that stays running (a pane whose agent is up), first on PATH. */
function installStubAgy(dir: string): string {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'agy.cjs'), "setInterval(() => process.stdout.write('.'), 5000)\n")
  if (process.platform === 'win32') writeFileSync(join(dir, 'agy.cmd'), `@"${process.execPath}" "${join(dir, 'agy.cjs')}" %*\r\n`)
  else { writeFileSync(join(dir, 'agy'), `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'agy.cjs')}" "$@"\n`); chmodSync(join(dir, 'agy'), 0o755) }
  return dir
}

/** 400 Antigravity sessions of another folder (none matches the panes), and a 2 MB history: what each look reads. */
function seedAntigravity(home: string, elsewhere: string): void {
  const now = Date.now()
  for (let index = 0; index < 400; index++) {
    const id = `11111111-2222-4333-8444-${index.toString(16).padStart(12, '0')}`
    const logs = join(home, 'brain', id, '.system_generated', 'logs')
    mkdirSync(logs, { recursive: true })
    const at = new Date(now - (index % 60) * 60_000)
    const rows = Array.from({ length: 60 }, (_, row) => JSON.stringify({ type: row ? 'MODEL_OUTPUT' : 'USER_INPUT', content: `step ${row} ${'y'.repeat(200)}`, created_at: at.toISOString(), cwd: elsewhere }))
    writeFileSync(join(logs, 'transcript.jsonl'), rows.join('\n') + '\n')
    utimesSync(join(logs, 'transcript.jsonl'), at, at); utimesSync(join(home, 'brain', id), at, at)
  }
  const history = Array.from({ length: 9000 }, (_, index) => JSON.stringify({ conversationId: `11111111-2222-4333-8444-${(index % 400).toString(16).padStart(12, '0')}`, display: `prompt ${index} ${'z'.repeat(160)}`, timestamp: now - index * 1000, workspace: elsewhere }))
  writeFileSync(join(home, 'history.jsonl'), history.join('\n') + '\n')
}

async function stopLogging(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => { clearInterval((globalThis as unknown as { __mainIoLog?: ReturnType<typeof setInterval> }).__mainIoLog) })
}

test.describe.serial('PERF main-process I/O (probe)', () => {
  test.skip(!OPTED_IN, 'opt-in probe (manual-ops acceptance of this spec, or OXESPACE_PERF_MAIN_IO=1)')

  test('the main loop under heavy logging', async () => {
    test.setTimeout((ROUNDS * (HEAVY_MS + QUIET_MS + 3 * 60_000)) + 5 * 60_000)
    const link = join(process.cwd(), 'e2e', 'out')
    if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
    out('setup', 'platform', `${process.platform} ${process.arch}`)
    out('setup', 'heavy phase', HEAVY_MS / 1000, 's')
    try {
      for (let round = 1; round <= ROUNDS; round++) {
        const root = mkdtempSync(join(tmpdir(), 'oxe-main-io-'))
        const dbPath = join(root, 'oxespace.sqlite3')
        const env = cleanEnv(root, dbPath)
        mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.GH_CONFIG_DIR, { recursive: true })
        seedDiagnostics(join(root, 'user-data'))
        const started = Date.now()
        const app = await launchForPerf(env)
        try {
          const page = await app.firstWindow()
          // A fresh profile opens on OxeCode with no workspace; either way the app is up.
          await modeButton(page, 'thread').or(page.getByTestId('btn-new-workspace')).first().waitFor({ state: 'visible', timeout: 90_000 })
          out(`round ${round} · boot`, 'launch → mode switch visible', Date.now() - started, 'ms')
          await startMeasure(app)
          await page.waitForTimeout(QUIET_MS)
          report(`round ${round} · quiet (${QUIET_MS / 1000} s)`, await readMeasure(app))

          const logging = await startLogging(app, process.cwd())
          out(`round ${round} · heavy`, 'electron-log lines', logging ? '200/s' : 'not reached (no electron-log/main)')
          const counts = await page.evaluate(async (ms) => {
            const until = Date.now() + ms
            let failed = 0, reported = 0, index = 0
            const tick = async (): Promise<void> => {
              const work: Array<Promise<unknown>> = []
              for (let i = 0; i < 2; i++) {
                work.push(window.oxe.fs.readFile({ workspaceId: `missing-${index % 7}`, rootPath: '/nowhere', relativePath: 'x.txt' }).catch(() => { failed++ }))
                work.push(Promise.resolve(window.oxe.diagnostics?.recordFirstAnswer?.({ durationMs: 1000 + index, kind: 'thread' })).then(() => { reported++ }, () => undefined))
                index++
              }
              await Promise.all(work)
            }
            while (Date.now() < until) { await tick(); await new Promise(resolve => setTimeout(resolve, 100)) }
            return { failed, reported }
          }, HEAVY_MS)
          await stopLogging(app)
          out(`round ${round} · heavy`, 'failing requests (incidents)', counts.failed, 'count')
          out(`round ${round} · heavy`, 'first-answer reports (runtime lines)', counts.reported, 'count')
          report(`round ${round} · heavy logging (${HEAVY_MS / 1000} s)`, await readMeasure(app))
        } finally {
          await killApp(app)
          try { rmSync(root, { recursive: true, force: true, maxRetries: 3 }) } catch { /* the runner is discarded */ }
        }
      }
    } finally {
      flushResults()
    }
  })

  test('the main loop with 3 agent panes awaiting discovery', async () => {
    test.setTimeout(12 * 60_000)
    const link = join(process.cwd(), 'e2e', 'out')
    if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
    const root = mkdtempSync(join(tmpdir(), 'oxe-main-io-agy-'))
    const dbPath = join(root, 'oxespace.sqlite3')
    const repo = join(root, 'repo'), elsewhere = join(root, 'elsewhere')
    mkdirSync(repo, { recursive: true }); mkdirSync(elsewhere, { recursive: true })
    const stub = installStubAgy(join(root, 'stub-bin'))
    const base = cleanEnv(root, dbPath)
    const pathKey = Object.keys(base).find(key => key.toLowerCase() === 'path') ?? 'PATH'
    const env = { ...base, [pathKey]: [stub, base[pathKey] ?? ''].join(delimiter), ANTIGRAVITY_HOME: join(root, 'agy-home') }
    mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.GH_CONFIG_DIR, { recursive: true })
    seedAntigravity(env.ANTIGRAVITY_HOME, elsewhere)
    out('discovery · setup', 'platform', `${process.platform} ${process.arch}`)
    out('discovery · setup', 'Antigravity home', '400 sessions of another folder, 2 MB history')
    const app = await launchForPerf(env)
    try {
      const page = await app.firstWindow()
      await modeButton(page, 'thread').or(page.getByTestId('btn-new-workspace')).first().waitFor({ state: 'visible', timeout: 90_000 })
      const panes = await page.evaluate(async (rootPath) => {
        const workspace = await window.oxe.workspace.create({ rootPath, layoutPreset: 4, autoStart: false })
        const ids = workspace.panes.slice(0, 3).map(pane => pane.id)
        for (const paneId of ids) await window.oxe.terminal.start({ workspaceId: workspace.id, paneId, cols: 100, rows: 24, agentCommand: 'agy' })
        return ids
      }, repo)
      await page.waitForTimeout(5_000)
      await startMeasure(app)
      await page.waitForTimeout(QUIET_MS)
      report('discovery · quiet, no status asked (30 s)', await readMeasure(app))
      const polled = await page.evaluate(async ({ ids, ms }) => {
        const times: number[] = []
        const sources: Record<string, number> = {}
        const until = Date.now() + ms
        while (Date.now() < until) {
          await Promise.all(ids.map(async paneId => {
            const start = performance.now()
            const status = await window.oxe.terminal.status(paneId)
            times.push(performance.now() - start)
            const source = status.agentSession?.source ?? 'none'
            sources[source] = (sources[source] ?? 0) + 1
          }))
          await new Promise(resolve => setTimeout(resolve, 2_500))
        }
        return { times, sources }
      }, { ids: panes, ms: 120_000 })
      const sorted = [...polled.times].sort((a, b) => a - b)
      out('discovery · details panels open (120 s)', 'terminal:status round trip p50', sorted[Math.floor(sorted.length / 2)] ?? 0, 'ms')
      out('discovery · details panels open (120 s)', 'terminal:status round trip max', sorted[sorted.length - 1] ?? 0, 'ms')
      out('discovery · details panels open (120 s)', 'statuses', `${polled.times.length} (${Object.entries(polled.sources).map(([key, count]) => `${key} ${count}`).join(', ')})`)
      report('discovery · details panels open (120 s)', await readMeasure(app))
    } finally {
      await killApp(app)
      flushResults()
      try { rmSync(root, { recursive: true, force: true, maxRetries: 3 }) } catch { /* the runner is discarded */ }
    }
  })
})
