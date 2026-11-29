/**
 * PERF PROBE (OXE-516): background polls in long real use, with fakes for what CI cannot have. Opt-in: it runs only
 * when manual-ops.yml asks for this one spec (SPEC=e2e/acceptance/PERF-background-polls.spec.ts) or with
 * OXESPACE_PERF_POLLS=1; the nightly suite and the impacted-spec runs skip it. Report only: no number fails it.
 *
 * - A stub `gh` first on PATH (the runner's real gh taken off it) answers after GH_DELAY_MS, every HANG_EVERY-th
 *   `gh pr view` hangs HANG_MS, and it logs every call.
 * - A Codex home with CODEX_EXEC rollouts of 4 MB whose token_count events carry `rate_limits: null` (exec sessions)
 *   and one older rollout with the limits: the credits source at its worst. No Claude sign-in; no network anywhere.
 * - Four workspaces on four repositories (one on a branch, one detached), a conversation open on the first.
 * Each round: active (input every 5 s), pressure (the spec polls every channel for every root every 2 s, as several
 * windows and conversations would), idle (no input), hidden (window hidden), shown again.
 *
 * Output: `[POLLS] <section> | <metric> | <value>` lines, `[POLLS-RAW]` JSON, results under test-results/perf-polls/.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { LOOP_RESOLUTION_MS, loopReadingMs, type LoopRawNs } from '../../shared/perfLoop'
import { launchForPerf } from '../helpers/perf-launch'
import { modeButton } from '../helpers/modes'

const OPTED_IN = process.env.SPEC === 'e2e/acceptance/PERF-background-polls.spec.ts' || process.env.OXESPACE_PERF_POLLS === '1'
const RESULTS = join(process.cwd(), 'test-results', 'perf-polls', 'results.txt')
const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i
const ROUNDS = Number(process.env.POLLS_ROUNDS ?? (process.platform === 'win32' ? 3 : 1))
const GH_DELAY_MS = 3_000
const HANG_EVERY = 5
const HANG_MS = 40_000
const CODEX_EXEC = 20
const PHASE = { active: 45_000, pressure: 50_000, idle: 130_000, idleCountFrom: 70_000, hidden: 90_000 }
const POLLED = ['git:get-branch', 'github:get-cli-status', 'github:get-pull-request-status', 'agent-credits:get'] as const
const REPOS = ['alpha', 'bravo', 'charlie', 'delta']

const lines: string[] = []
const raw: Record<string, unknown> = {}
function out(section: string, metric: string, value: number | string, unit = ''): void {
  const line = `[POLLS] ${section} | ${metric} | ${typeof value === 'number' ? Math.round(value * 10) / 10 : value}${unit ? ` ${unit}` : ''}`
  lines.push(line); console.log(line)
}
function flushResults(): void {
  mkdirSync(dirname(RESULTS), { recursive: true })
  writeFileSync(RESULTS, [...lines, `[POLLS-RAW] ${JSON.stringify(raw)}`].join('\n') + '\n')
  console.log(`[POLLS-RAW] ${JSON.stringify(raw)}`)
}

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=perf', '-c', 'user.email=perf@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

function buildRepos(root: string): string[] {
  return REPOS.map((name, index) => {
    const repo = join(root, `${name}-repo`)
    mkdirSync(repo, { recursive: true })
    git(repo, 'init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'README.md'), `# ${name}\n`)
    git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'one')
    writeFileSync(join(repo, 'a.txt'), 'two\n')
    git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'two')
    git(repo, 'remote', 'add', 'origin', `https://github.com/oxe-perf-stub/${name}.git`)
    if (index === 2) git(repo, 'checkout', '-q', '-b', 'feature/perf')
    if (index === 3) git(repo, 'checkout', '-q', '--detach')
    return repo
  })
}

/** The stub gh: a Node script behind gh.cmd (Windows) or an executable `gh` (POSIX). */
function installStubGh(dir: string): string {
  mkdirSync(dir, { recursive: true })
  const log = join(dir, 'gh-calls.log')
  writeFileSync(join(dir, 'gh-stub.cjs'), `
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const args = process.argv.slice(2)
const key = args.slice(0, 2).join(' ')
appendFileSync(${JSON.stringify(log)}, Date.now() + '\\t' + args.join(' ') + '\\n')
let count = 0
const counter = join(__dirname, 'pr-view.count')
if (key === 'pr view') { try { count = Number(readFileSync(counter, 'utf8')) || 0 } catch {} ; writeFileSync(counter, String(count + 1)) }
const hang = key === 'pr view' && (count + 1) % ${HANG_EVERY} === 0
const delay = args[0] === '--version' ? ${Math.round(GH_DELAY_MS / 3)} : hang ? ${HANG_MS} : ${GH_DELAY_MS}
const pr = { number: 7, title: 'Perf stub PR', state: 'OPEN', isDraft: false, url: 'https://github.com/oxe-perf-stub/alpha/pull/7', headRefName: 'main', baseRefName: 'main', mergeable: 'MERGEABLE', reviewDecision: null, autoMergeRequest: null, statusCheckRollup: [{ name: 'build', workflowName: 'CI', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: null }] }
setTimeout(() => {
  if (args[0] === '--version') process.stdout.write('gh version 2.62.0 (perf stub)\\n')
  else if (key === 'auth status') process.stderr.write('github.com\\n  Logged in to github.com account perf-stub\\n')
  else if (key === 'api user') process.stdout.write('perf-stub\\n')
  else if (key === 'pr view') process.stdout.write(JSON.stringify(pr))
  else if (key === 'repo view') process.stdout.write(JSON.stringify({ name: 'alpha', owner: { login: 'oxe-perf-stub' }, url: 'https://github.com/oxe-perf-stub/alpha', isPrivate: false, defaultBranchRef: { name: 'main' } }))
  else process.stdout.write('[]')
  process.exit(0)
}, delay)
`)
  if (process.platform === 'win32') writeFileSync(join(dir, 'gh.cmd'), `@"${process.execPath}" "%~dp0gh-stub.cjs" %*\r\n`)
  else { writeFileSync(join(dir, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/gh-stub.cjs" "$@"\n`); chmodSync(join(dir, 'gh'), 0o755) }
  return log
}

/** Codex sessions at their worst for the credits reader: many recent 4 MB exec rollouts without limits, one with. */
function seedCodex(home: string): void {
  const now = Date.now()
  const nullLine = JSON.stringify({ timestamp: '2026-11-28T00:00:00Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 1234, output_tokens: 567 } }, rate_limits: null } }) + '\n'
  const body = nullLine.repeat(Math.ceil(4 * 1024 * 1024 / nullLine.length))
  for (let i = 0; i < CODEX_EXEC; i++) {
    const at = new Date(now - i * 3_600_000)
    const dir = join(home, 'sessions', String(at.getFullYear()), String(at.getMonth() + 1).padStart(2, '0'), String(at.getDate()).padStart(2, '0'))
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `rollout-exec-${i}.jsonl`)
    writeFileSync(file, body)
    utimesSync(file, at, at)
  }
  const old = new Date(now - 2 * 86_400_000)
  const dir = join(home, 'sessions', String(old.getFullYear()), String(old.getMonth() + 1).padStart(2, '0'), String(old.getDate()).padStart(2, '0'))
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'rollout-interactive.jsonl')
  writeFileSync(file, JSON.stringify({ payload: { type: 'token_count', rate_limits: { plan_type: 'plus', primary: { used_percent: 40, window_minutes: 300, resets_in_seconds: 9_000 }, secondary: { used_percent: 22, window_minutes: 10_080, resets_in_seconds: 400_000 } } } }) + '\n')
  utimesSync(file, old, old)
}

function cleanEnv(root: string, dbPath: string, stubDir: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !INHERITED.test(key)) env[key] = value
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'PATH'
  // The runner's real gh never runs: the stub's folder comes first, and on Windows (where gh.exe would be found before a
  // gh.cmd) every folder holding a gh.exe leaves PATH.
  const kept = (env[pathKey] ?? '').split(delimiter).filter(entry => entry && !(process.platform === 'win32' && existsSync(join(entry, 'gh.exe'))))
  return { ...env, [pathKey]: [stubDir, ...kept].join(delimiter), OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: dbPath,
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'), CODEX_HOME: join(root, 'codex-home'), GIT_CEILING_DIRECTORIES: root, GH_CONFIG_DIR: join(root, 'gh-config') }
}

async function killApp(app: ElectronApplication): Promise<void> {
  const pid = app.process().pid
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 15_000))])
  if (!pid) return
  try { process.kill(pid, 0) } catch { return }
  try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ }
}

/** Wraps every IPC handler in main (Electron keeps them in ipcMain._invokeHandlers) to count and time each request. */
async function installIpcProbe(app: ElectronApplication): Promise<boolean> {
  return await app.evaluate(({ ipcMain }) => {
    type Stat = { n: number; slow: number; max: number; sum: number }
    const scope = globalThis as unknown as { __polls?: { stats: Map<string, Stat> } }
    if (scope.__polls) return true
    const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, ((...args: unknown[]) => unknown) & { __probed?: boolean }> })._invokeHandlers
    if (!handlers || typeof handlers.entries !== 'function') return false
    const stats = new Map<string, Stat>()
    const wrapAll = (): void => {
      for (const [channel, handler] of [...handlers.entries()]) {
        if (handler.__probed) continue
        const wrapped = Object.assign(async (...args: unknown[]) => {
          const start = performance.now()
          try { return await handler(...args) } finally {
            const took = performance.now() - start
            const stat = stats.get(channel) ?? { n: 0, slow: 0, max: 0, sum: 0 }
            stat.n += 1; stat.sum += took; stat.max = Math.max(stat.max, took); if (took >= 1_000) stat.slow += 1
            stats.set(channel, stat)
          }
        }, { __probed: true })
        handlers.set(channel, wrapped)
      }
    }
    wrapAll()
    setInterval(wrapAll, 2_000).unref?.()
    scope.__polls = { stats }
    return true
  })
}
async function readIpc(app: ElectronApplication): Promise<Record<string, { n: number; slow: number; max: number; sum: number }>> {
  return await app.evaluate(() => {
    const scope = globalThis as unknown as { __polls?: { stats: Map<string, { n: number; slow: number; max: number; sum: number }> } }
    const read = Object.fromEntries(scope.__polls?.stats ?? [])
    scope.__polls?.stats.clear()
    return read
  })
}
async function startLoop(app: ElectronApplication): Promise<void> {
  await app.evaluate((_e, resolution) => {
    const hooks = (process as unknown as { getBuiltinModule: (id: string) => typeof import('node:perf_hooks') }).getBuiltinModule('node:perf_hooks')
    const scope = globalThis as unknown as { __pollsLoop?: ReturnType<typeof hooks.monitorEventLoopDelay> }
    scope.__pollsLoop ??= hooks.monitorEventLoopDelay({ resolution })
    scope.__pollsLoop.reset(); scope.__pollsLoop.enable()
  }, LOOP_RESOLUTION_MS)
}
async function readLoop(app: ElectronApplication): Promise<{ p50: number; p95: number; max: number }> {
  const loop: LoopRawNs = await app.evaluate(() => {
    const h = (globalThis as unknown as { __pollsLoop: { percentile: (p: number) => number; max: number; reset: () => void } }).__pollsLoop
    const value = { p50: h.percentile(50), p95: h.percentile(95), max: h.max }
    h.reset()
    return value
  })
  return loopReadingMs(loop)
}
async function longTasks(page: Page): Promise<{ count: number; max: number }> {
  return await page.evaluate(() => {
    const scope = window as unknown as { __pollsLong?: number[] }
    if (!scope.__pollsLong) {
      scope.__pollsLong = []
      try { new PerformanceObserver(list => { for (const e of list.getEntries()) scope.__pollsLong!.push(e.duration) }).observe({ type: 'longtask' }) } catch { /* unsupported */ }
    }
    const taken = scope.__pollsLong.splice(0)
    return { count: taken.length, max: taken.length ? Math.max(...taken) : 0 }
  })
}
const ghCalls = (log: string): string[] => { try { return readFileSync(log, 'utf8').split('\n').filter(Boolean) } catch { return [] } }

/** Records one phase: app-made IPC calls per minute per polled channel, slow requests, main loop, renderer long tasks. */
async function phase(app: ElectronApplication, page: Page, log: string, round: number, name: string, ms: number, during?: () => Promise<void>, countFrom = 0): Promise<void> {
  const section = `round ${round} · ${name}`
  await readIpc(app); await startLoop(app); await longTasks(page)
  const ghBefore = ghCalls(log).length
  const end = Date.now() + ms
  if (countFrom > 0) {
    await page.waitForTimeout(countFrom)
    await readIpc(app)
  }
  const counted = ms - countFrom
  if (during) await during()
  const left = end - Date.now()
  if (left > 0) await page.waitForTimeout(left)
  const ipc = await readIpc(app)
  const loop = await readLoop(app)
  const tasks = await longTasks(page)
  const minutes = counted / 60_000
  for (const channel of POLLED) {
    const stat = ipc[channel] ?? { n: 0, slow: 0, max: 0, sum: 0 }
    out(section, `${channel} calls/h`, stat.n / minutes * 60)
    out(section, `${channel} ≥1 s`, stat.slow, 'count')
    out(section, `${channel} max`, stat.max, 'ms')
  }
  const all = Object.values(ipc)
  out(section, 'all IPC requests ≥1 s', all.reduce((sum, stat) => sum + stat.slow, 0), 'count')
  out(section, 'all IPC requests/min', all.reduce((sum, stat) => sum + stat.n, 0) / minutes)
  out(section, 'gh processes/min', (ghCalls(log).length - ghBefore) / (ms / 60_000))
  out(section, 'main loop p95', loop.p95, 'ms'); out(section, 'main loop max', loop.max, 'ms')
  out(section, 'renderer long tasks', tasks.count, 'count'); out(section, 'renderer longest task', tasks.max, 'ms')
  raw[section] = { ipc, loop, tasks }
}

/** What several windows and conversations ask: every channel, every root, every 2 s; round trips from the renderer. */
async function pressure(page: Page, roots: string[], ms: number): Promise<Record<string, number[]>> {
  return await page.evaluate(async ({ roots, ms }) => {
    const times: Record<string, number[]> = {}
    const time = async (label: string, call: () => Promise<unknown>): Promise<void> => {
      const start = performance.now()
      try { await call() } catch { /* timed anyway */ }
      ;(times[label] ??= []).push(performance.now() - start)
    }
    const end = Date.now() + ms
    const all: Array<Promise<void>> = []
    while (Date.now() < end) {
      const asks: Array<Promise<void>> = []
      for (const rootPath of roots) {
        // As the app's own polls ask (OXE-516 `poll`; a build without it ignores the field and waits).
        const input = { workspaceId: 'perf', rootPath, poll: true }
        asks.push(time('git:get-branch', () => window.oxe.git.getBranch(input)))
        asks.push(time('github:get-cli-status', () => window.oxe.github.getCliStatus(input)))
        asks.push(time('github:get-pull-request-status', () => window.oxe.github.getPullRequestStatus(input)))
      }
      for (const provider of ['claude', 'codex', 'antigravity'] as const) asks.push(time('agent-credits:get', () => window.oxe.agentCredits.get({ provider, force: false })))
      all.push(...asks)
      // A wave every 2-4 s: the next waits up to 2 s for this one, as a poll's await would, then 2 s more.
      await Promise.race([Promise.all(asks), new Promise(resolve => setTimeout(resolve, 2_000))])
      await new Promise(resolve => setTimeout(resolve, 2_000))
    }
    // A slow answer is timed until it settles (a hung gh up to 45 s), so none is left out.
    await Promise.race([Promise.allSettled(all), new Promise(resolve => setTimeout(resolve, 45_000))])
    return times
  }, { roots, ms })
}

/**
 * Minimizes (or restores) the window. A CI desktop may not tell the page it is hidden (run 46207699960 read
 * `visible` after hide()), so when it does not, the page's visibility is set the way Chromium sets it: the same
 * properties and the same `visibilitychange` event the app's polls read. Returns what the page reports.
 */
async function setWindowShown(app: ElectronApplication, page: Page, shown: boolean): Promise<string> {
  await app.evaluate(({ BrowserWindow }, shown) => { for (const win of BrowserWindow.getAllWindows()) { if (shown) { win.restore(); win.show() } else win.minimize() } }, shown)
  await page.waitForTimeout(800)
  return await page.evaluate((shown) => {
    const doc = document as unknown as Record<string, unknown>
    if (shown) {
      if (Object.prototype.hasOwnProperty.call(doc, 'visibilityState')) { delete doc.visibilityState; delete doc.hidden; document.dispatchEvent(new Event('visibilitychange')) }
      return document.visibilityState
    }
    if (document.visibilityState === 'hidden') return 'hidden (window minimized)'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))
    return 'hidden (set on the page: the minimized window still read visible)'
  }, shown)
}

test.describe.serial('PERF background polls (probe)', () => {
  test.skip(!OPTED_IN, 'opt-in probe (manual-ops acceptance of this spec, or OXESPACE_PERF_POLLS=1)')

  test('background polls stay off the IPC and main loop under slow sources', async () => {
    test.setTimeout(40 * 60_000)
    const link = join(process.cwd(), 'e2e', 'out')
    if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
    const root = mkdtempSync(join(tmpdir(), 'oxe-polls-'))
    const dbPath = join(root, 'oxespace.sqlite3')
    const stubDir = join(root, 'stub-bin')
    const log = installStubGh(stubDir)
    const env = cleanEnv(root, dbPath, stubDir)
    mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.GH_CONFIG_DIR, { recursive: true })
    seedCodex(env.CODEX_HOME)
    const repos = buildRepos(root)
    out('setup', 'stub gh', `delay ${GH_DELAY_MS} ms, every ${HANG_EVERY}th pr view hangs ${HANG_MS} ms`)
    out('setup', 'codex rollouts', `${CODEX_EXEC} × 4 MB without limits + 1 with`)
    try {
      // First run: the four workspaces, through the wizard.
      let workspaceId = ''
      {
        const app = await launchForPerf(env)
        const page = await app.firstWindow()
        await page.getByTestId('btn-new-workspace').waitFor({ timeout: 60_000 })
        for (const repo of [...repos].reverse()) {
          await page.getByTestId('btn-new-workspace').click()
          await page.getByTestId('wizard-dir-input').fill(repo)
          await page.getByTestId('wizard-layout-card-1').click()
          await page.getByTestId('wizard-launch-btn').click()
          await expect(page.locator('.workspace-host:not(.workspace-host-hidden)').getByTestId('terminal-pane')).toHaveCount(1, { timeout: 60_000 })
        }
        workspaceId = await page.evaluate(async (name) => (await window.oxe.workspace.list()).find(w => w.rootPath.replace(/\\/g, '/').endsWith(name))?.id ?? '', 'alpha-repo')
        await killApp(app)
      }
      expect(workspaceId).not.toBe('')
      const electronBinary = (await import('electron') as unknown as { default: string }).default
      execFileSync(electronBinary, [join(process.cwd(), 'scripts', 'memory-footprint-seed.mjs'), dbPath, workspaceId, repos[0], '2', '30', '5'], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit' })

      for (let round = 1; round <= ROUNDS; round++) {
        const start = Date.now()
        const app = await launchForPerf(env)
        const page = await app.firstWindow()
        try {
          // A later round opens on the conversation view the last one left.
          await modeButton(page, 'thread').waitFor({ state: 'visible', timeout: 90_000 })
          out(`round ${round} · boot`, 'launch → mode switch visible', Date.now() - start, 'ms')
          if (!await installIpcProbe(app)) { out(`round ${round}`, 'IPC probe', 'not measured: no ipcMain._invokeHandlers'); }
          // The conversation of the first repository, so its pull request bar polls.
          await modeButton(page, 'thread').click()
          await page.getByText('Long conversation 1', { exact: true }).first().click({ timeout: 20_000 })
          await page.waitForTimeout(3_000)
          const firstCalls = ghCalls(log).length
          out(`round ${round} · boot`, 'gh processes until the conversation is open', firstCalls)

          await phase(app, page, log, round, 'active (input every 5 s)', PHASE.active, async () => {
            const until = Date.now() + PHASE.active - 1_000
            while (Date.now() < until) { await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' }))); await page.waitForTimeout(5_000) }
          })
          let times: Record<string, number[]> = {}
          await phase(app, page, log, round, 'pressure (every channel × root every 2 s)', PHASE.pressure, async () => { times = await pressure(page, repos, PHASE.pressure - 2_000) })
          for (const [label, values] of Object.entries(times)) {
            const sorted = [...values].sort((a, b) => a - b)
            out(`round ${round} · pressure round trips`, `${label} p50`, sorted[Math.floor(sorted.length / 2)] ?? 0, 'ms')
            out(`round ${round} · pressure round trips`, `${label} max`, sorted[sorted.length - 1] ?? 0, 'ms')
            out(`round ${round} · pressure round trips`, `${label} ≥1 s`, values.filter(v => v >= 1_000).length, `of ${values.length}`)
          }
          raw[`round ${round} · pressure round trips`] = times
          await phase(app, page, log, round, `idle (no input; counted after ${PHASE.idleCountFrom / 1000} s)`, PHASE.idle, undefined, PHASE.idleCountFrom)
          out(`round ${round} · hidden`, 'document.visibilityState', await setWindowShown(app, page, false))
          await phase(app, page, log, round, 'hidden (window hidden)', PHASE.hidden)
          await readIpc(app)
          out(`round ${round} · shown again`, 'document.visibilityState', await setWindowShown(app, page, true))
          await page.waitForTimeout(11_000)
          const back = await readIpc(app)
          out(`round ${round} · shown again`, 'git:get-branch calls in the first 11 s', back['git:get-branch']?.n ?? 0, 'count')
          out(`round ${round} · shown again`, 'github:get-pull-request-status calls in the first 11 s', back['github:get-pull-request-status']?.n ?? 0, 'count')
        } finally {
          await killApp(app)
        }
      }
    } finally {
      flushResults()
      try { rmSync(root, { recursive: true, force: true, maxRetries: 3 }) } catch { /* the runner is discarded */ }
    }
  })
})
