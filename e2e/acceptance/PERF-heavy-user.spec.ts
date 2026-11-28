/**
 * PERF PROBE: heavy user, from startup to sustained use. Scratch branch only, never merged. It runs on CI through
 * manual-ops.yml `acceptance` (spec overlaid onto product_ref). Report only: nothing here fails on a number. A
 * measurement that cannot be taken prints "not measured" with its reason, and the run goes on.
 *
 * The profile: 8 workspaces, 18 real PTYs. The first workspace is a git repository of 5,000 files with 300 modified
 * and 100 untracked. The database holds 24 Threads of 1,000 events each (scripts/memory-footprint-seed.mjs, the real
 * schema). Everything lives in a temporary folder: no user data, no live-app variables.
 *
 * Output lines: `[HEAVY] <section> | <metric> | median=<v> p95=<v> max=<v> <unit> (n=<k>)`, plus raw `[HEAVY-RAW]` JSON.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { LOOP_RESOLUTION_MS, loopReadingMs, type LoopRawNs } from '../../shared/perfLoop'
import { armInputTimerUntil, readInputTimer } from '../helpers/input-timer'
import { launchForPerf } from '../helpers/perf-launch'
import { modeButton } from '../helpers/modes'

const RESULTS = process.env.OXESPACE_HEAVY_RESULTS || join(process.cwd(), 'test-results', 'perf-heavy', 'results.txt')
const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i
const REPO_FILES = Number(process.env.HEAVY_REPO_FILES ?? 5000)
const REPO_MODIFIED = 300
const REPO_UNTRACKED = 100
const THREADS = Number(process.env.HEAVY_THREADS ?? 24)
const EVENTS = Number(process.env.HEAVY_EVENTS ?? 1000)
const SOAK_CYCLES = Number(process.env.HEAVY_SOAK_CYCLES ?? 8)
const WORKSPACES: Array<{ name: string; panes: number }> = [
  { name: 'alpha-repo', panes: 4 }, { name: 'bravo-repo', panes: 2 }, { name: 'charlie-repo', panes: 2 }, { name: 'delta-repo', panes: 2 },
  { name: 'echo-repo', panes: 2 }, { name: 'foxtrot-repo', panes: 2 }, { name: 'golf-repo', panes: 2 }, { name: 'hotel-repo', panes: 2 }
]
const TOTAL_PANES = WORKSPACES.reduce((sum, w) => sum + w.panes, 0)

type Unit = 'ms' | 'MB' | 'MB/s' | 'count'
const samples = new Map<string, { section: string; metric: string; unit: Unit; values: number[] }>()
const notes: string[] = []
function add(section: string, metric: string, unit: Unit, value: number): void {
  if (!Number.isFinite(value)) return
  const key = `${section}|${metric}`
  if (!samples.has(key)) samples.set(key, { section, metric, unit, values: [] })
  samples.get(key)!.values.push(Math.round(value * 10) / 10)
}
function note(line: string): void { notes.push(line); console.log(`[HEAVY-NOTE] ${line}`) }
const q = (values: number[], p: number): number => { const s = [...values].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] }

async function attempt(section: string, metric: string, run: () => Promise<void>): Promise<void> {
  try { await run() } catch (error) { note(`${section} | ${metric} | not measured: ${error instanceof Error ? error.message.split('\n')[0].slice(0, 200) : String(error)}`) }
}

function cleanEnv(root: string, dbPath: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !INHERITED.test(key)) env[key] = value
  return { ...env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: dbPath,
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'), CODEX_HOME: join(root, 'codex-home'), GIT_CEILING_DIRECTORIES: root }
}

async function killApp(app: ElectronApplication): Promise<number> {
  const pid = app.process().pid
  const start = Date.now()
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 15_000))])
  const took = Date.now() - start
  if (pid) {
    try { process.kill(pid, 0) } catch { return took }
    try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ }
  }
  return took
}

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=perf', '-c', 'user.email=perf@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })

function buildBigRepo(repo: string): void {
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  const body = (i: number): string => `// heavyfile ${i}\n` + Array.from({ length: 60 }, (_, l) => `export function heavyFunction${i}_${l}(value: number): number { return value * ${l} + ${i} }`).join('\n') + '\n'
  for (let i = 0; i < REPO_FILES; i++) {
    const dir = join(repo, 'src', `dir-${String(i % 50).padStart(2, '0')}`)
    if (i < 50) mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `heavyfile-${String(i).padStart(4, '0')}.ts`), body(i))
  }
  writeFileSync(join(repo, 'README.md'), '# heavy repo\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'initial')
  for (let i = 0; i < REPO_MODIFIED; i++) {
    const n = i * Math.floor(REPO_FILES / REPO_MODIFIED)
    writeFileSync(join(repo, 'src', `dir-${String(n % 50).padStart(2, '0')}`, `heavyfile-${String(n).padStart(4, '0')}.ts`), body(n) + `// modified ${i}\nexport const changed${i} = ${i}\n`)
  }
  mkdirSync(join(repo, 'untracked'), { recursive: true })
  for (let i = 0; i < REPO_UNTRACKED; i++) writeFileSync(join(repo, 'untracked', `newfile-${i}.ts`), `export const fresh${i} = ${i}\n`)
}

async function createWorkspace(page: Page, dir: string, panes: number): Promise<void> {
  mkdirSync(dir, { recursive: true })
  await page.getByTestId('btn-new-workspace').click()
  await page.getByTestId('wizard-dir-input').fill(dir)
  await page.getByTestId(`wizard-layout-card-${panes}`).click()
  await page.getByTestId('wizard-launch-btn').click()
  const host = page.locator('.workspace-host:not(.workspace-host-hidden)')
  await expect(host.getByTestId('terminal-pane')).toHaveCount(panes, { timeout: 60_000 })
}

async function readMainMeasures(app: ElectronApplication): Promise<Record<string, number>> {
  return await app.evaluate(() => Object.fromEntries(performance.getEntriesByType('measure').filter(e => e.name.startsWith('oxe:')).map(e => [e.name, e.duration])))
}

/** Long tasks and slow input events seen by the renderer since the observer started (buffered: boot is included). */
async function installObservers(page: Page): Promise<void> {
  await page.evaluate(() => {
    type Ev = { t: number; d: number; name: string; ps: number; pe: number; iid: number; target: string }
    const scope = window as unknown as { __heavy?: { long: Array<{ t: number; d: number }>; events: Ev[] } }
    if (scope.__heavy) return
    const store = { long: [] as Array<{ t: number; d: number }>, events: [] as Ev[] }
    scope.__heavy = store
    // v6: the Event Timing phases (processingStart/End) and the target, for the boot worst-event split.
    const describe = (n: Node | null | undefined): string => {
      const el = n instanceof Element ? n : null
      if (!el) return n ? n.nodeName : 'none'
      const id = el.closest('[data-testid]')?.getAttribute('data-testid')
      const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''
      return `${el.tagName.toLowerCase()}${cls}${id ? ` in [${id}]` : ''}`
    }
    try { new PerformanceObserver(list => { for (const e of list.getEntries()) store.long.push({ t: e.startTime, d: e.duration }) }).observe({ type: 'longtask', buffered: true }) } catch { /* unsupported */ }
    try {
      new PerformanceObserver(list => {
        for (const e of list.getEntries() as unknown as Array<PerformanceEntry & { processingStart: number; processingEnd: number; interactionId?: number; target?: Node | null }>) {
          store.events.push({ t: e.startTime, d: e.duration, name: e.name, ps: e.processingStart, pe: e.processingEnd, iid: e.interactionId ?? 0, target: describe(e.target) })
        }
      }).observe({ type: 'event', buffered: true, durationThreshold: 16 } as PerformanceObserverInit)
    } catch { /* unsupported */ }
  })
}
async function sliceObservers(page: Page, section: string, from: number): Promise<number> {
  const now = await page.evaluate(() => performance.now())
  const { long, events } = await page.evaluate(({ from, now }) => {
    const store = (window as unknown as { __heavy: { long: Array<{ t: number; d: number }>; events: Array<{ t: number; d: number; name: string }> } }).__heavy
    return { long: store.long.filter(e => e.t >= from && e.t < now).map(e => e.d), events: store.events.filter(e => e.t >= from && e.t < now).map(e => e.d) }
  }, { from, now })
  add('long tasks', `${section}: count`, 'count', long.length)
  add('long tasks', `${section}: total blocked`, 'ms', long.reduce((a, b) => a + b, 0))
  add('long tasks', `${section}: longest`, 'ms', long.length ? Math.max(...long) : 0)
  add('input latency (Event Timing)', `${section}: slow events ≥16 ms`, 'count', events.length)
  if (events.length) add('input latency (Event Timing)', `${section}: worst event (INP-like)`, 'ms', Math.max(...events))
  return now
}

async function memory(app: ElectronApplication, page: Page, gc: boolean): Promise<{ total: number; byType: Record<string, number>; mainHeap: number; rendererHeap: number; processes: number }> {
  const session = await page.context().newCDPSession(page)
  if (gc) await session.send('HeapProfiler.collectGarbage')
  const rendererHeap = (await session.send('Runtime.getHeapUsage')).usedSize / 1048576
  await session.detach()
  const main = await app.evaluate(({ app: electronApp }, gc) => {
    if (gc) {
      const v8 = process.getBuiltinModule('node:v8')
      v8.setFlagsFromString('--expose_gc')
      ;(process.getBuiltinModule('node:vm').runInNewContext('gc') as () => void)()
    }
    return { metrics: electronApp.getAppMetrics().map(m => ({ type: m.type, name: m.name ?? '', ws: m.memory.workingSetSize / 1024 })), heap: process.memoryUsage().heapUsed / 1048576 }
  }, gc)
  const byType: Record<string, number> = {}
  for (const m of main.metrics) { const k = m.type === 'Utility' && m.name ? `Utility:${m.name}` : m.type; byType[k] = Math.round(((byType[k] ?? 0) + m.ws) * 10) / 10 }
  return { total: Object.values(byType).reduce((a, b) => a + b, 0), byType, mainHeap: main.heap, rendererHeap, processes: main.metrics.length }
}

async function startLoop(app: ElectronApplication): Promise<boolean> {
  return await app.evaluate((_e, resolution) => {
    const hooks = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule?.('node:perf_hooks') as typeof import('node:perf_hooks') | undefined
    if (!hooks) return false
    const scope = globalThis as unknown as { __heavyLoop?: ReturnType<typeof hooks.monitorEventLoopDelay> }
    scope.__heavyLoop ??= hooks.monitorEventLoopDelay({ resolution })
    scope.__heavyLoop.reset(); scope.__heavyLoop.enable()
    return true
  }, LOOP_RESOLUTION_MS)
}
async function readLoop(app: ElectronApplication, section: string): Promise<void> {
  const raw: LoopRawNs = await app.evaluate(() => {
    const loop = (globalThis as unknown as { __heavyLoop: { percentile: (p: number) => number; max: number; disable: () => void } }).__heavyLoop
    loop.disable()
    return { p50: loop.percentile(50), p95: loop.percentile(95), max: loop.max }
  })
  const reading = loopReadingMs(raw)
  add('main event loop', `${section}: p95 delay`, 'ms', reading.p95)
  add('main event loop', `${section}: max delay`, 'ms', reading.max)
}

/** Times a window.oxe call from the renderer: request sent → response resolved, N times. */
async function ipc(page: Page, label: string, expression: string, args: unknown, times: number): Promise<void> {
  await attempt('IPC request→response', label, async () => {
    const result = await page.evaluate(async ({ expression, args, times }) => {
      // eslint-disable-next-line no-new-func
      const call = new Function('oxe', 'args', `return (${expression})`) as (oxe: unknown, args: unknown) => Promise<unknown>
      const out: number[] = []
      let size = 0
      let error: string | null = null
      for (let i = 0; i < times; i++) {
        const start = performance.now()
        try {
          const value = await call((window as unknown as { oxe: unknown }).oxe, args)
          out.push(performance.now() - start)
          if (i === 0) { try { size = JSON.stringify(value ?? null).length } catch { size = -1 } }
        } catch (e) { error = e instanceof Error ? e.message : String(e); break }
      }
      return { out, size, error }
    }, { expression, args, times })
    if (result.error && !result.out.length) throw new Error(result.error)
    for (const v of result.out) add('IPC request→response', `${label}`, 'ms', v)
    if (result.size > 0) note(`IPC ${label}: response ≈ ${(result.size / 1024).toFixed(1)} KB of JSON`)
  })
}

async function switchWorkspace(page: Page, name: string): Promise<number> {
  await armInputTimerUntil(page, [{ selector: '[data-testid="sidebar-workspace-item"][data-active]', text: name },
    { selector: '.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]', visible: true }])
  await page.getByTestId('sidebar-workspace-item').filter({ hasText: name }).getByTestId('sidebar-workspace-select').click({ timeout: 5_000 })
  return await readInputTimer(page, 10_000)
}

/** Frame times while scrolling an element top→bottom in steps, one step per frame. */
async function scrollFrames(page: Page, selector: string, steps: number): Promise<number[]> {
  return await page.evaluate(async ({ selector, steps }) => {
    const el = document.querySelector(selector) as HTMLElement | null
    if (!el) throw new Error(`no ${selector}`)
    const frames: number[] = []
    let last = performance.now()
    for (let i = 0; i < steps; i++) {
      el.scrollTop = el.scrollTop + Math.max(200, el.clientHeight * 0.8) * (i < steps / 2 ? -1 : 1)
      await new Promise(resolve => requestAnimationFrame(resolve))
      const now = performance.now(); frames.push(now - last); last = now
    }
    return frames
  }, { selector, steps })
}

/** A key typed in a pane, from its keydown to its echo arriving from the PTY (v2: shared by the load phase). */
async function keyEcho(page: Page, paneId: string): Promise<number> {
  await page.locator(`[data-testid="terminal-pane"][data-pane-id="${paneId}"]`).click({ timeout: 5_000 })
  await page.evaluate((id) => {
    const scope = window as unknown as { __echo2?: { start: number | null; done: number | null; off: () => void } }
    scope.__echo2?.off()
    const e = { start: null as number | null, done: null as number | null, off: () => undefined as void }
    const onKey = (ev: KeyboardEvent): void => { if (e.start === null && ev.key === 'q') e.start = ev.timeStamp }
    const off = window.oxe.terminal.onData(id, d => { if (e.start !== null && e.done === null && d.data.includes('q')) e.done = performance.now() })
    window.addEventListener('keydown', onKey, true)
    e.off = () => { off(); window.removeEventListener('keydown', onKey, true) }
    scope.__echo2 = e
  }, paneId)
  await page.keyboard.press('q')
  await page.waitForFunction(() => (window as unknown as { __echo2: { done: number | null } }).__echo2.done !== null, undefined, { timeout: 10_000 })
  const ms = await page.evaluate(() => { const e = (window as unknown as { __echo2: { start: number; done: number; off: () => void } }).__echo2; e.off(); return e.done - e.start })
  await page.keyboard.press('Backspace')
  return ms
}

/**
 * One key echo with the main loop max (its own histogram) and the renderer long tasks around it. By default the
 * window is 1 s before the key to 1 s after; `before` replaces the 1 s lead (v6: the switch back, then the key at once).
 */
async function measuredKey(app: ElectronApplication, page: Page, start: number, section: string, label: string, pane: string,
  before?: () => Promise<void>, windowName = '±1 s'): Promise<number> {
  await app.evaluate((_e, resolution) => {
    const hooks = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule?.('node:perf_hooks') as typeof import('node:perf_hooks') | undefined
    if (!hooks) return
    const scope = globalThis as unknown as { __fkLoop?: ReturnType<typeof hooks.monitorEventLoopDelay> }
    scope.__fkLoop ??= hooks.monitorEventLoopDelay({ resolution })
    scope.__fkLoop.reset(); scope.__fkLoop.enable()
  }, LOOP_RESOLUTION_MS)
  const r0 = await page.evaluate(() => performance.now())
  if (before) await before(); else await page.waitForTimeout(1_000)
  const at = Date.now() - start
  const v = await keyEcho(page, pane)
  await page.waitForTimeout(1_000)
  const r1 = await page.evaluate(() => performance.now())
  const raw = await app.evaluate(() => {
    const loop = (globalThis as unknown as { __fkLoop?: { percentile: (p: number) => number; max: number; disable: () => void } }).__fkLoop
    if (!loop) return null
    loop.disable()
    return { p50: loop.percentile(50), p95: loop.percentile(95), max: loop.max }
  })
  const long = await page.evaluate(({ r0, r1 }) => {
    const store = (window as unknown as { __heavy: { long: Array<{ t: number; d: number }> } }).__heavy
    return store.long.filter(e => e.t >= r0 && e.t < r1).map(e => e.d)
  }, { r0, r1 })
  add(section, `${label}: key echo`, 'ms', v)
  if (raw) add(section, `${label}: main loop max ${windowName}`, 'ms', loopReadingMs(raw as LoopRawNs).max)
  add(section, `${label}: renderer long tasks ${windowName} (total)`, 'ms', long.reduce((x, y) => x + y, 0))
  note(`${section}: ${label} at launch+${(at / 1000).toFixed(1)} s → echo ${v.toFixed(1)} ms, loop max ${raw ? loopReadingMs(raw as LoopRawNs).max.toFixed(1) : 'n/a'} ms, long tasks ${JSON.stringify(long.map(d => Math.round(d)))}`)
  return v
}

test.describe.serial('PERF heavy user (probe)', () => {
  test('heavy user from startup to sustained use', async () => {
    test.setTimeout(32 * 60_000)
    const link = join(process.cwd(), 'e2e', 'out')
    if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
    const root = mkdtempSync(join(tmpdir(), 'oxe-heavy-'))
    const dbPath = join(root, 'oxespace.sqlite3')
    const env = cleanEnv(root, dbPath)
    expect(Object.keys(env).filter(k => INHERITED.test(k)).sort()).toEqual(['OXESPACE_DB_PATH', 'OXESPACE_DISABLE_SINGLE_INSTANCE', 'OXESPACE_E2E_MOCK_NATIVE'])
    mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.CODEX_HOME, { recursive: true })
    const bigRepo = join(root, WORKSPACES[0].name)
    try {
      let t = Date.now()
      buildBigRepo(bigRepo)
      note(`setup: big repo of ${REPO_FILES} files (${REPO_MODIFIED} modified, ${REPO_UNTRACKED} untracked) built in ${Date.now() - t} ms`)

      // ---------- Phase 0: first run on an empty profile (cold DB: migrations) and creating the 8 workspaces.
      let workspaceId = ''
      {
        const start = Date.now()
        const app = await launchForPerf(env)
        const page = await app.firstWindow()
        add('startup (empty profile, first run)', 'launch→first window', 'ms', Date.now() - start)
        await expect.poll(() => readMainMeasures(app), { timeout: 60_000 }).toHaveProperty('oxe:interactive')
        const m = await readMainMeasures(app)
        add('startup (empty profile, first run)', 'process→ready-to-show (app mark)', 'ms', m['oxe:ready-to-show'])
        add('startup (empty profile, first run)', 'process→interactive (app mark)', 'ms', m['oxe:interactive'])
        for (const w of [...WORKSPACES].reverse()) {
          const dir = w.name === WORKSPACES[0].name ? bigRepo : join(root, w.name)
          const s = Date.now()
          await createWorkspace(page, dir, w.panes)
          add('workspace creation (real PTY)', `create ${w.panes}-pane workspace → panes mounted`, 'ms', Date.now() - s)
        }
        workspaceId = await page.evaluate(async (name) => (await window.oxe.workspace.list()).find(w => w.rootPath.replace(/\\/g, '/').endsWith(name))?.id ?? '', WORKSPACES[0].name)
        expect(workspaceId).not.toBe('')
        add('shutdown', `quit with ${TOTAL_PANES} live shells (first run)`, 'ms', await killApp(app))
      }

      // ---------- Seed the heavy history with the real schema, on Electron's Node.
      t = Date.now()
      const electronBinary = (await import('electron') as unknown as { default: string }).default
      execFileSync(electronBinary, [join(process.cwd(), 'scripts', 'memory-footprint-seed.mjs'), dbPath, workspaceId, bigRepo, String(THREADS), String(EVENTS), '100'],
        { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit' })
      note(`setup: seeded ${THREADS} Threads × ${EVENTS} events in ${Date.now() - t} ms`)

      // ---------- Phase 1: heavy-profile boots (3 launches; restoring 8 workspaces / 18 PTYs).
      for (let launch = 1; launch <= 3; launch++) {
        const start = Date.now()
        const app = await launchForPerf(env)
        const page = await app.firstWindow()
        const section = launch === 1 ? 'startup (heavy profile, first heavy boot)' : 'startup (heavy profile, warm boots)'
        add(section, 'launch→first window', 'ms', Date.now() - start)
        await attempt(section, 'app marks', async () => {
          await expect.poll(() => readMainMeasures(app), { timeout: 60_000 }).toHaveProperty('oxe:interactive')
          const m = await readMainMeasures(app)
          add(section, 'process→ready-to-show (app mark)', 'ms', m['oxe:ready-to-show'])
          add(section, 'process→interactive (app mark)', 'ms', m['oxe:interactive'])
        })
        await attempt(section, 'grid', async () => {
          await page.locator('.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]').first().waitFor({ state: 'visible', timeout: 60_000 })
          add(section, 'launch→active workspace grid visible', 'ms', Date.now() - start)
        })
        // Shell state from the PTY itself (terminal.status IPC), not the status label: on Windows the label never
        // read "running" in the first probe run (46156003793) while Linux did.
        await attempt(section, 'shells', async () => {
          const host = page.locator('.workspace-host:not(.workspace-host-hidden)')
          const active = await host.getByTestId('terminal-pane').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-pane-id') ?? '').filter(Boolean))
          const all = await page.evaluate(async () => (await window.oxe.workspace.list()).flatMap(w => w.panes.map(p => p.id)))
          const running = async (ids: string[]): Promise<number> => page.evaluate(async (ids) => {
            let n = 0
            for (const id of ids) { try { if ((await window.oxe.terminal.status(id)).running) n++ } catch { /* not started */ } }
            return n
          }, ids)
          const deadline = Date.now() + 90_000
          let firstAt = 0, activeAt = 0, allAt = 0
          // v6: only the active workspace's shells start on boot (the others start on first reveal), so waiting for all
          // of them always ran out the 90 s. Stop 2 s after the active ones run.
          const done = (now: number): boolean => activeAt > 0 && (allAt > 0 || now - activeAt >= 2_000)
          while (Date.now() < deadline && !done(Date.now() - start)) {
            const [a1, a2] = [await running(active), await running(all)]
            const now = Date.now() - start
            if (!firstAt && a1 > 0) firstAt = now
            if (!activeAt && a1 === active.length) activeAt = now
            if (!allAt && a2 === all.length) allAt = now
            if (!done(now)) await page.waitForTimeout(25)
          }
          if (firstAt) add(section, 'launch→first shell running (active workspace)', 'ms', firstAt)
          if (activeAt) add(section, 'launch→all shells of active workspace running', 'ms', activeAt)
          if (allAt) add(section, `launch→all ${all.length} restored shells running (all workspaces)`, 'ms', allAt)
          const label = await host.getByTestId('terminal-status-label').allTextContents().catch(() => [] as string[])
          note(`${section}: status labels on the active workspace read ${JSON.stringify(label.slice(0, 4))}; PTY running active=${await running(active)}/${active.length} all=${await running(all)}/${all.length}`)
          if (!activeAt) throw new Error(`the active workspace's shells did not all report running within 90 s (${await running(active)}/${active.length})`)
        })
        await attempt(section, 'settled memory', async () => {
          await page.waitForTimeout(5_000)
          const mem = await memory(app, page, true)
          add(section, 'working set 5 s after boot (all processes)', 'MB', mem.total)
          if (launch === 3) note(`boot memory by process type: ${JSON.stringify(mem.byType)} processes=${mem.processes}`)
        })
        if (launch < 3) add('shutdown', `quit with heavy profile (${TOTAL_PANES} shells restored)`, 'ms', await killApp(app))
        else {
          // ---------- Phase 2: the measured session.
          await installObservers(page)
          let mark = await sliceObservers(page, 'boot (buffered)', 0)
          const hasLoop = await startLoop(app)

          // v6: the boot's worst input event, split. Event Timing phases: input delay (start→processingStart),
          // handlers (processingStart→processingEnd), presentation (processingEnd→next frame). And the part of the
          // event that lies before the renderer's first paint, against the part after it.
          await attempt('boot worst input event (v6)', 'split', async () => {
            const r = await page.evaluate((until) => {
              const store = (window as unknown as { __heavy: { long: Array<{ t: number; d: number }>; events: Array<{ t: number; d: number; name: string; ps: number; pe: number; iid: number; target: string }> } }).__heavy
              const evs = store.events.filter(e => e.t < until)
              if (!evs.length) return null
              const w = evs.reduce((a, b) => (b.d > a.d ? b : a))
              const paints = Object.fromEntries(performance.getEntriesByType('paint').map(p => [p.name, p.startTime]))
              const marks = performance.getEntriesByType('mark').filter(m => m.name.startsWith('oxe')).map(m => [m.name, Math.round(m.startTime)] as [string, number])
              const long = store.long.filter(l => l.t < w.t + w.d && l.t + l.d > w.t).map(l => ({ t: l.t, d: l.d, overlap: Math.min(l.t + l.d, w.t + w.d) - Math.max(l.t, w.t) }))
              const top = [...evs].sort((a, b) => b.d - a.d).slice(0, 5).map(e => `${e.name}@${Math.round(e.t)}+${Math.round(e.d)}`)
              return { w, paints, marks, long, top, n: evs.length }
            }, mark)
            if (!r) throw new Error('no buffered input event before the session started')
            const s = 'boot worst input event (v6)'
            const { w } = r
            const fp = r.paints['first-paint'] ?? r.paints['first-contentful-paint']
            const interactive = r.marks.find(([n]) => n === 'oxe:interactive')?.[1]
            add(s, 'duration', 'ms', w.d)
            add(s, 'input delay (start→processingStart)', 'ms', w.ps - w.t)
            add(s, 'handlers (processingStart→processingEnd)', 'ms', w.pe - w.ps)
            add(s, 'presentation (processingEnd→next frame)', 'ms', w.t + w.d - w.pe)
            if (fp !== undefined) {
              const before = Math.min(Math.max(fp - w.t, 0), w.d)
              add(s, 'part before the first paint', 'ms', before)
              add(s, 'part after the first paint', 'ms', w.d - before)
              add(s, 'start relative to the first paint (negative = before it)', 'ms', w.t - fp)
            }
            if (interactive !== undefined) add(s, 'start relative to renderer oxe:interactive (negative = before it)', 'ms', w.t - interactive)
            add(s, 'long tasks overlapping it (total overlap)', 'ms', r.long.reduce((a, l) => a + l.overlap, 0))
            note(`boot worst input event: ${w.name} on ${w.target} (interactionId ${w.iid}) start=${Math.round(w.t)} duration=${Math.round(w.d)} processingStart=${Math.round(w.ps)} processingEnd=${Math.round(w.pe)} · paints ${JSON.stringify(Object.fromEntries(Object.entries(r.paints).map(([k, v]) => [k, Math.round(v)])))} · marks ${JSON.stringify(r.marks)} · overlapping long tasks ${JSON.stringify(r.long.map(l => [Math.round(l.t), Math.round(l.d)]))} · top boot events ${JSON.stringify(r.top)} of ${r.n}`)
          })

          // v5: first-key discriminator, before any other phase. Key 1 into a never-typed pane right after interactive,
          // key 2 into the same pane ~2 min later, key 3 into a second never-typed pane. Each with the main loop max and
          // the renderer long tasks in a ±1 s window around the key.
          await attempt('first-key discriminator', 'keys', async () => {
            const panes = await page.locator('.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-pane-id') ?? '').filter(Boolean))
            const [paneA, paneB] = [panes[2], panes[3]]
            if (!paneA || !paneB) throw new Error(`the active workspace has ${panes.length} panes`)
            const running = async (id: string): Promise<boolean> => page.evaluate(async (id) => { try { return (await window.oxe.terminal.status(id)).running } catch { return false } }, id)
            const ready = Date.now() + 60_000
            while (Date.now() < ready && !((await running(paneA)) && (await running(paneB)))) await page.waitForTimeout(100)
            await page.waitForTimeout(3_000) // prompts drawn
            const key = async (label: string, pane: string): Promise<number> => { await measuredKey(app, page, start, 'first-key discriminator', label, pane); return Date.now() }
            const t1 = await key('key 1, fresh pane right after interactive', paneA)
            await page.waitForTimeout(Math.max(0, t1 + 120_000 - Date.now()))
            await key('key 2, same pane ~2 min later', paneA)
            await key('key 3, second never-typed pane', paneB)
          })
          mark = await sliceObservers(page, 'first-key discriminator (v5)', mark)

          // v6: first key after a reveal. Pane R: key → switch to another workspace → 3 s away → back → key at once, ×3.
          // Then the control, pane C of the same workspace (never hidden before this step, never typed): key → the same
          // wait as a reveal round, without switching → key, ×3.
          await attempt('first key after reveal (v6)', 'keys', async () => {
            const s = 'first key after reveal (v6)'
            const panes = await page.locator('.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-pane-id') ?? '').filter(Boolean))
            const [paneR, paneC] = [panes[0], panes[1]]
            if (!paneR || !paneC) throw new Error(`the active workspace has ${panes.length} panes`)
            const activeText = (await page.locator('[data-testid="sidebar-workspace-item"][data-active]').first().textContent({ timeout: 5_000 })) ?? ''
            const home = WORKSPACES.find(w => activeText.includes(w.name))
            if (!home) throw new Error(`active workspace not found in the sidebar ("${activeText.slice(0, 60)}")`)
            const away = WORKSPACES.find(w => w.name !== home.name)!
            const roundTrips: number[] = []
            for (let i = 1; i <= 3; i++) {
              await measuredKey(app, page, start, s, `reveal round ${i}: key before switching away`, paneR)
              const t0 = Date.now()
              add(s, `round ${i}: switch away (click→grid active)`, 'ms', await switchWorkspace(page, away.name))
              await page.waitForTimeout(3_000)
              let back = 0
              await measuredKey(app, page, start, s, `reveal round ${i}: first key after switching back`, paneR, async () => {
                back = await switchWorkspace(page, home.name)
              }, 'switch back + key + 1 s')
              add(s, `round ${i}: switch back (click→grid active)`, 'ms', back)
              roundTrips.push(Date.now() - t0)
            }
            const wait = Math.round(roundTrips.reduce((x, y) => x + y, 0) / roundTrips.length)
            note(`first key after reveal: home ${home.name}, away ${away.name}, round trips ${JSON.stringify(roundTrips)} ms; control waits ${wait} ms`)
            for (let i = 1; i <= 3; i++) {
              await measuredKey(app, page, start, s, `control round ${i}: key, pane not hidden in this step`, paneC)
              await measuredKey(app, page, start, s, `control round ${i}: key after the same wait, no switch`, paneC, async () => { await page.waitForTimeout(wait) }, 'wait + key + 1 s')
            }
          })
          mark = await sliceObservers(page, 'first key after reveal (v6)', mark)

          const ws = await page.evaluate(async (name) => (await window.oxe.workspace.list()).find(w => w.rootPath.replace(/\\/g, '/').endsWith(name)), WORKSPACES[0].name)
          const rootPath = ws?.rootPath ?? bigRepo
          const threadId = 'memory-footprint-thread-0'

          // Make the big repo the active workspace.
          await attempt('workspace switch', 'to big repo', async () => { add('workspace switch (8 ws, 18 PTYs)', 'click→grid active', 'ms', await switchWorkspace(page, WORKSPACES[0].name)) })
          await page.waitForTimeout(2_000)

          // IPC: request → response, idle.
          const a = { workspaceId: ws?.id ?? workspaceId, rootPath }
          await ipc(page, 'workspace.list', 'oxe.workspace.list()', a, 20)
          await ipc(page, 'thread.list', 'oxe.thread.list()', a, 20)
          await ipc(page, 'thread.sessions', 'oxe.thread.sessions()', a, 10)
          await ipc(page, 'thread.read (1,000-event Thread)', `oxe.thread.read('${threadId}')`, a, 10)
          await ipc(page, 'thread.history page (50)', `oxe.thread.history('${threadId}', undefined, 50)`, a, 10)
          await ipc(page, 'git.getBranch (5k-file repo)', 'oxe.git.getBranch(args)', a, 10)
          await ipc(page, 'git.getStatus (300 M + 100 ??)', 'oxe.git.getStatus(args)', a, 10)
          await ipc(page, 'git.changedCount', 'oxe.git.changedCount({ rootPath: args.rootPath })', a, 10)
          await ipc(page, 'git.getDiffSummary (vs HEAD + uncommitted)', "oxe.git.getDiffSummary({ ...args, base: 'HEAD', includeUncommitted: true })", a, 5)
          await ipc(page, 'git.getDiff (vs HEAD + uncommitted)', "oxe.git.getDiff({ ...args, base: 'HEAD', includeUncommitted: true })", a, 5)
          await ipc(page, 'fs.listTree (root)', 'oxe.fs.listTree(args)', a, 10)
          await ipc(page, 'fs.listTree (100-file dir)', "oxe.fs.listTree({ ...args, relativePath: 'src/dir-07' })", a, 10)
          await ipc(page, 'fs.readFile (4 KB)', "oxe.fs.readFile({ ...args, relativePath: 'src/dir-07/heavyfile-0007.ts' })", a, 20)
          await ipc(page, 'search.listFiles (5k files)', 'oxe.search.listFiles(args)', a, 5)
          await ipc(page, "search.run literal 'heavyFunction12_3' (5k files)", "oxe.search.run({ ...args, query: 'heavyFunction12_3' })", a, 5)
          await ipc(page, "search.run broad 'export' (capped)", "oxe.search.run({ ...args, query: 'export' })", a, 3)
          await ipc(page, 'diagnostics.getSnapshot', 'oxe.diagnostics.getSnapshot()', a, 5)
          mark = await sliceObservers(page, 'IPC burst', mark)

          // Code panels on the big repo (real git, real fs): click → content painted.
          const panel = async (label: string, open: () => Promise<void>, checks: Parameters<typeof armInputTimerUntil>[1], close?: () => Promise<void>): Promise<void> => {
            for (let i = 0; i < 3; i++) {
              await attempt('Code panels on 5k-file repo', label, async () => {
                await armInputTimerUntil(page, checks)
                await open()
                add('Code panels on 5k-file repo (real git/fs)', `${label}`, 'ms', await readInputTimer(page, 20_000))
              })
              if (close) await close().catch(() => undefined)
              await page.waitForTimeout(300)
            }
          }
          const { togglePanel } = await import('../helpers/panels')
          await panel('Changes → first changed file listed', () => togglePanel(page, 'Changes'), [{ selector: '[data-testid="workspace-review-panel"]', text: 'heavyfile' }], () => togglePanel(page, 'Changes'))
          await panel('Files → tree listed', () => togglePanel(page, 'Files'), [{ selector: '[data-testid="workspace-editor-panel"]', text: 'README.md' }, { selector: '[data-testid="workspace-editor-panel"]', text: 'untracked' }], () => togglePanel(page, 'Files'))
          await panel('Commit & pull request → changes listed', () => togglePanel(page, 'Commit & pull request'), [{ selector: '[data-testid="workspace-github-panel"]', text: 'heavyfile' }], () => togglePanel(page, 'Commit & pull request'))
          await attempt('Code panels on 5k-file repo', 'Find in files', async () => {
            await togglePanel(page, 'Find in files')
            const input = page.locator('[data-testid="search-panel"] input').first()
            await input.waitFor({ state: 'visible', timeout: 10_000 })
            for (const query of ['heavyFunction4_5', 'heavyFunction9_9', 'heavyFunction33_1']) {
              await input.fill(query.slice(0, -1))
              await page.waitForTimeout(600)
              await armInputTimerUntil(page, [{ selector: '[data-testid="search-panel"] .search-file-group', text: 'heavyfile' }, { selector: '[data-testid="search-panel"] .search-match-text', text: query }])
              await input.press(query.slice(-1))
              await input.press('Enter').catch(() => undefined)
              add('Code panels on 5k-file repo (real git/fs)', 'Find in files: last key → first result painted', 'ms', await readInputTimer(page, 20_000))
            }
            await togglePanel(page, 'Find in files').catch(() => undefined)
          })
          mark = await sliceObservers(page, 'Code panels on big repo', mark)
          // v4: panels opened through the Panels menu, split in two. The v2 keys above time from the menu TRIGGER's
          // pointerdown, so they include the menu's 120 ms entrance and Playwright's waits on the item.
          const menuSplit = async (label: 'Files' | 'Commit & pull request', testId: string, checks: Parameters<typeof armInputTimerUntil>[1]): Promise<void> => {
            const item = page.getByRole('menuitemcheckbox', { name: label, exact: true })
            const trigger = page.locator('[data-testid="btn-open-tools"]:visible, [data-ui="panel-group"] button[aria-label="More panels"]:visible').first()
            for (let i = 0; i < 3; i++) {
              await attempt('Code panels on 5k-file repo', `${label} split`, async () => {
                await armInputTimerUntil(page, [{ selector: '[role="menuitemcheckbox"]', visible: true }])
                await trigger.click()
                add('Code panels on 5k-file repo (real git/fs)', `Panels menu: trigger pointerdown → items visible (before ${label})`, 'ms', await readInputTimer(page, 5_000))
                await item.waitFor({ state: 'visible', timeout: 3_000 })
                await armInputTimerUntil(page, checks)
                await item.click()
                add('Code panels on 5k-file repo (real git/fs)', `${label}: menu item pointerdown → content painted`, 'ms', await readInputTimer(page, 20_000))
              })
              await page.waitForTimeout(300)
              if (await page.getByTestId(testId).isVisible().catch(() => false)) await togglePanel(page, label).catch(() => undefined)
              await page.keyboard.press('Escape').catch(() => undefined)
              await page.waitForTimeout(400)
            }
          }
          await menuSplit('Files', 'workspace-editor-panel', [{ selector: '[data-testid="workspace-editor-panel"]', text: 'README.md' }, { selector: '[data-testid="workspace-editor-panel"]', text: 'untracked' }])
          await menuSplit('Commit & pull request', 'workspace-github-panel', [{ selector: '[data-testid="workspace-github-panel"]', text: 'heavyfile' }])
          mark = await sliceObservers(page, 'Panels menu split (v4)', mark)

          // Workspace switching across the 8 workspaces (18 real PTYs).
          for (let round = 0; round < 2; round++) {
            for (const w of WORKSPACES.slice(1).concat(WORKSPACES[0])) {
              await attempt('workspace switch', w.name, async () => { add('workspace switch (8 ws, 18 PTYs)', 'click→grid active', 'ms', await switchWorkspace(page, w.name)) })
            }
          }
          mark = await sliceObservers(page, 'workspace switching', mark)

          // Terminal: key echo idle, then a single pane printing 30 MB (throughput), key echo in another pane meanwhile.
          await attempt('terminal', 'echo and throughput', async () => {
            const host = page.locator('.workspace-host:not(.workspace-host-hidden)')
            const ids = await host.getByTestId('terminal-pane').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-pane-id') ?? '').filter(Boolean))
            const [busy, quiet] = ids
            const echo = async (paneId: string): Promise<number> => {
              await page.locator(`[data-testid="terminal-pane"][data-pane-id="${paneId}"]`).click()
              await page.evaluate((id) => {
                const scope = window as unknown as { __echo?: { start: number | null; done: number | null; off: () => void } }
                scope.__echo?.off()
                const e = { start: null as number | null, done: null as number | null, off: () => undefined as void }
                const onKey = (ev: KeyboardEvent): void => { if (e.start === null && ev.key === 'z') e.start = ev.timeStamp }
                const off = window.oxe.terminal.onData(id, d => { if (e.start !== null && e.done === null && d.data.includes('z')) e.done = performance.now() })
                window.addEventListener('keydown', onKey, true)
                e.off = () => { off(); window.removeEventListener('keydown', onKey, true) }
                scope.__echo = e
              }, paneId)
              await page.keyboard.press('z')
              await page.waitForFunction(() => (window as unknown as { __echo: { done: number | null } }).__echo.done !== null, undefined, { timeout: 10_000 })
              const ms = await page.evaluate(() => { const e = (window as unknown as { __echo: { start: number; done: number; off: () => void } }).__echo; e.off(); return e.done - e.start })
              await page.keyboard.press('Backspace')
              return ms
            }
            for (let i = 0; i < 8; i++) {
              const v = await echo(quiet)
              add('terminal (real PTY)', 'key echo, idle', 'ms', v)
              add('terminal (real PTY)', i === 0 ? 'key echo, idle (first sample)' : 'key echo, idle (warm)', 'ms', v)
            }
            const total = 30 * 1024 * 1024
            await page.evaluate((id) => {
              const s = { bytes: 0, first: 0, last: 0, off: () => undefined as void }
              s.off = window.oxe.terminal.onData(id, d => { if (!s.first) s.first = performance.now(); s.bytes += d.data.length; s.last = performance.now() })
              ;(window as unknown as { __tp: typeof s }).__tp = s
            }, busy)
            const cmd = `node -e "const l='x'.repeat(118)+'\\r\\n';let s=0;const t=${total};const w=()=>{let ok=true;while(s<t&&ok){ok=process.stdout.write(l.repeat(512));s+=l.length*512}if(s<t)process.stdout.once('drain',w)};w()"\r`
            const t0 = await page.evaluate(({ id, cmd }) => { window.oxe.terminal.write({ paneId: id, data: cmd }); return performance.now() }, { id: busy, cmd })
            const echoes: number[] = []
            for (let i = 0; i < 6; i++) { await page.waitForTimeout(400); echoes.push(await echo(quiet)) }
            for (const v of echoes) add('terminal (real PTY)', 'key echo while another pane prints 30 MB', 'ms', v)
            const deadline = Date.now() + 120_000
            let prev = -1
            while (Date.now() < deadline) {
              const b = await page.evaluate(() => (window as unknown as { __tp: { bytes: number } }).__tp.bytes)
              if (b >= total * 0.98 || (b === prev && b > total * 0.5)) break
              prev = b
              await page.waitForTimeout(1000)
            }
            const tp = await page.evaluate(() => { const s = (window as unknown as { __tp: { bytes: number; first: number; last: number; off: () => void } }).__tp; s.off(); return s })
            add('terminal (real PTY)', 'throughput, one pane (30 MB)', 'MB/s', (tp.bytes / 1048576) / ((tp.last - t0) / 1000))
            note(`terminal: ${(tp.bytes / 1048576).toFixed(1)} MiB received of 30 in ${((tp.last - t0) / 1000).toFixed(1)} s; first byte after ${(tp.first - t0).toFixed(0)} ms`)
          })
          mark = await sliceObservers(page, 'terminal throughput', mark)

          // Threads: sidebar with 24 long Threads; open, switch, scroll, read.
          await attempt('threads', 'thread mode', async () => {
            await armInputTimerUntil(page, [{ selector: 'body', text: 'Long conversation 1' }])
            await modeButton(page, 'thread').click()
            add('Threads (24 × 1,000 events)', 'Code→Thread mode: sidebar lists the Threads', 'ms', await readInputTimer(page, 20_000))
          })
          for (const n of [1, 2, 3, 4, 5, 1, 3]) {
            await attempt('threads', `open ${n}`, async () => {
              const before = await page.locator('.thread-timeline').first().textContent({ timeout: 500 }).catch(() => '')
              await page.evaluate((before) => {
                const scope = window as unknown as { __tt?: { start: number | null; done: number | null; stop: () => void } }
                scope.__tt?.stop()
                const tt = { start: null as number | null, done: null as number | null, stop: () => undefined as void }
                const begin = (e: Event): void => { if (tt.start === null) tt.start = e.timeStamp }
                window.addEventListener('pointerdown', begin, true)
                let raf = 0
                const check = (): void => {
                  const el = document.querySelector('.thread-timeline .thread-virtual-space, .thread-virtual-space')
                  const text = (document.querySelector('.thread-timeline')?.textContent ?? '').slice(0, 2000)
                  if (tt.start !== null && el && text.length > 50 && text.slice(0, 300) !== (before ?? '').slice(0, 300)) { tt.done = performance.now(); tt.stop(); return }
                  raf = requestAnimationFrame(check)
                }
                tt.stop = () => { cancelAnimationFrame(raf); window.removeEventListener('pointerdown', begin, true) }
                scope.__tt = tt
                raf = requestAnimationFrame(check)
              }, before)
              await page.getByText(`Long conversation ${n}`, { exact: true }).first().click({ timeout: 5_000 })
              await page.waitForFunction(() => (window as unknown as { __tt: { done: number | null } }).__tt.done !== null, undefined, { timeout: 20_000 })
              add('Threads (24 × 1,000 events)', 'click Thread → its history painted', 'ms', await page.evaluate(() => { const tt = (window as unknown as { __tt: { start: number; done: number } }).__tt; return tt.done - tt.start }))
            })
            await page.waitForTimeout(400)
          }
          await attempt('threads', 'scroll', async () => {
            const frames = await scrollFrames(page, '.thread-timeline', 120)
            for (const f of frames.slice(1)) add('Threads (24 × 1,000 events)', 'scroll frame (long Thread)', 'ms', f)
            add('Threads (24 × 1,000 events)', 'scroll frames over 50 ms', 'count', frames.filter(f => f > 50).length)
          })
          await attempt('threads', 'composer typing', async () => {
            const composer = page.locator('[contenteditable="true"], textarea').filter({ visible: true }).last()
            await composer.click({ timeout: 5_000 })
            const lat = await page.evaluate(async () => {
              const out: number[] = []
              const target = document.activeElement as HTMLElement
              for (let i = 0; i < 25; i++) {
                const start = performance.now()
                target.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
                document.execCommand('insertText', false, 'a')
                await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
                out.push(performance.now() - start)
              }
              return out
            })
            for (const v of lat) add('Threads (24 × 1,000 events)', 'composer keystroke → next paint', 'ms', v)
            await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace')
          })
          mark = await sliceObservers(page, 'Threads', mark)

          // Command palette and mode switches with the heavy profile.
          for (let i = 0; i < 5; i++) {
            await attempt('shell', 'palette', async () => {
              await armInputTimerUntil(page, [{ selector: '[cmdk-item], [role="dialog"] [role="option"]' }])
              await page.keyboard.press('Control+K')
              await page.locator('[role="dialog"] [role="combobox"]').waitFor({ state: 'visible', timeout: 3_000 })
              await page.keyboard.type('h')
              const v = await readInputTimer(page, 5_000)
              add('shell (heavy profile)', 'Ctrl K → first result (types "h")', 'ms', v)
              add('shell (heavy profile)', i === 0 ? 'Ctrl K → first result (first of session)' : 'Ctrl K → first result (warm)', 'ms', v)
            })
            await page.keyboard.press('Escape'); await page.waitForTimeout(250)
          }
          for (const [from, to] of [['thread', 'data'], ['data', 'code'], ['code', 'thread'], ['thread', 'code']] as const) {
            await attempt('shell', `mode ${from}→${to}`, async () => {
              const s = await page.evaluate(() => performance.now())
              await modeButton(page, to).click()
              await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
              add('shell (heavy profile)', `mode switch ${from}→${to} (click → 2 frames, includes CDP)`, 'ms', (await page.evaluate(() => performance.now())) - s)
            })
          }
          mark = await sliceObservers(page, 'palette and modes', mark)
          if (hasLoop) await readLoop(app, 'whole interactive session')

          // v3: first-key control. In hotel-repo (two shells nothing has typed into yet): pane 1 runs a raw-stdin node
          // echo (no shell line editor in the path), pane 2 is the shell itself (pwsh/bash). First sample split from warm.
          await attempt('first-key control', 'raw echo vs shell', async () => {
            await switchWorkspace(page, WORKSPACES[WORKSPACES.length - 1].name).catch(() => 0)
            const host = page.locator('.workspace-host:not(.workspace-host-hidden)')
            const [rawPane, shellPane] = await host.getByTestId('terminal-pane').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-pane-id') ?? '').filter(Boolean))
            const running = async (id: string): Promise<boolean> => page.evaluate(async (id) => { try { return (await window.oxe.terminal.status(id)).running } catch { return false } }, id)
            const deadline = Date.now() + 60_000
            while (Date.now() < deadline && !((await running(rawPane)) && (await running(shellPane)))) await page.waitForTimeout(200)
            await page.waitForTimeout(3_000) // both prompts drawn
            const rawCmd = `node -e "process.stdin.setRawMode(true);process.stdin.on('data',d=>{if(d[0]===3)process.exit(0);process.stdout.write(d)})"\r`
            await page.evaluate(({ id, cmd }) => window.oxe.terminal.write({ paneId: id, data: cmd }), { id: rawPane, cmd: rawCmd })
            await page.waitForTimeout(2_500) // node started, stdin in raw mode
            const rawSamples: number[] = []
            for (let i = 0; i < 8; i++) {
              const v = await keyEcho(page, rawPane)
              rawSamples.push(v)
              add('first-key control', i === 0 ? 'raw echo, node in the pane, no shell (first sample)' : 'raw echo, node in the pane, no shell (warm)', 'ms', v)
            }
            await page.evaluate((id) => window.oxe.terminal.write({ paneId: id, data: '\x03' }), rawPane)
            const shellSamples: number[] = []
            for (let i = 0; i < 8; i++) {
              const v = await keyEcho(page, shellPane)
              shellSamples.push(v)
              add('first-key control', i === 0 ? 'fresh shell, nothing typed before (first sample)' : 'fresh shell, nothing typed before (warm)', 'ms', v)
            }
            note(`first-key control: raw echo ${JSON.stringify(rawSamples.map(v => Math.round(v)))} · fresh shell ${JSON.stringify(shellSamples.map(v => Math.round(v)))}`)
            await switchWorkspace(page, WORKSPACES[0].name).catch(() => 0)
            await page.waitForTimeout(1_000)
          })
          // Its own long-task slice, so the v2 "IPC under load" slice keeps measuring only the load.
          mark = await sliceObservers(page, 'first-key control', mark)

          // IPC under load: 6 panes printing while the same calls are repeated.
          await attempt('IPC under load', 'load', async () => {
            const host = page.locator('.workspace-host:not(.workspace-host-hidden)')
            await modeButton(page, 'code').click().catch(() => undefined)
            await page.waitForTimeout(500)
            const ids = (await page.evaluate(async () => (await window.oxe.workspace.list()).flatMap(w => w.panes.map(p => p.id)))) as string[]
            // v2: the loaders include the visible panes of the active workspace (the renderer sees the load) except one
            // idle pane, where keys are echoed during the load; the rest come from hidden workspaces.
            const visible = await host.getByTestId('terminal-pane').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-pane-id') ?? '').filter(Boolean))
            const idle = visible[visible.length - 1]
            const loaders = [...visible.filter(id => id !== idle), ...ids.filter(id => !visible.includes(id))].slice(0, 6)
            const cmd = `node -e "const l='\\x1b[32m'+'load '.repeat(20)+'\\x1b[0m\\r\\n';const end=Date.now()+20000;const t=setInterval(()=>{let c='';for(let i=0;i<400;i++)c+=l;process.stdout.write(c);if(Date.now()>end){clearInterval(t)}},50)"\r`
            if (hasLoop) await startLoop(app)
            const loadStart = Date.now()
            for (const id of loaders) await page.evaluate(({ id, cmd }) => window.oxe.terminal.write({ paneId: id, data: cmd }), { id, cmd })
            const loaded = (): boolean => Date.now() - loadStart < 19_000
            await page.waitForTimeout(2_000)
            // v2: key echo in the idle pane and Ctrl K while the 6 panes print, first sample split from the warm ones.
            if (idle) {
              await attempt('IPC under load', 'echo', async () => {
                for (let i = 0; i < 6 && loaded(); i++) {
                  const v = await keyEcho(page, idle)
                  add('terminal (real PTY)', i === 0 ? 'key echo under 6-pane load (first sample)' : 'key echo under 6-pane load (warm)', 'ms', v)
                }
              })
            }
            for (let i = 0; i < 3 && loaded(); i++) {
              await attempt('IPC under load', 'palette', async () => {
                try {
                  await armInputTimerUntil(page, [{ selector: '[cmdk-item], [role="dialog"] [role="option"]' }])
                  await page.keyboard.press('Control+K')
                  await page.locator('[role="dialog"] [role="combobox"]').waitFor({ state: 'visible', timeout: 3_000 })
                  await page.keyboard.type('h')
                  add('shell (heavy profile)', i === 0 ? 'Ctrl K under 6-pane load (first sample)' : 'Ctrl K under 6-pane load (warm)', 'ms', await readInputTimer(page, 5_000))
                } finally {
                  await page.keyboard.press('Escape')
                  await page.waitForTimeout(250)
                }
              })
            }
            const la = { ...a }
            await ipc(page, 'UNDER LOAD workspace.list', 'oxe.workspace.list()', la, 15)
            await ipc(page, 'UNDER LOAD thread.list', 'oxe.thread.list()', la, 15)
            await ipc(page, 'UNDER LOAD git.getStatus', 'oxe.git.getStatus(args)', la, 8)
            await ipc(page, 'UNDER LOAD fs.readFile', "oxe.fs.readFile({ ...args, relativePath: 'src/dir-07/heavyfile-0007.ts' })", la, 15)
            await ipc(page, 'UNDER LOAD thread.history page (50)', `oxe.thread.history('${threadId}', undefined, 50)`, la, 8)
            const mem = await memory(app, page, false)
            add('memory', 'working set under 6-pane load (no GC)', 'MB', mem.total)
            await page.waitForTimeout(Math.max(0, loadStart + 18_000 - Date.now()))
            if (hasLoop) await readLoop(app, 'during 6-pane load')
            // v2: working set by process type 10 s and 30 s after the load ends (no GC, as perf-load reads it).
            const loadEnd = loadStart + 21_000
            for (const after of [10, 30]) {
              await page.waitForTimeout(Math.max(0, loadEnd + after * 1000 - Date.now()))
              const m = await memory(app, page, false)
              add('memory', `working set ${after} s after 6-pane load (no GC)`, 'MB', m.total)
              for (const [type, mb] of Object.entries(m.byType)) add('memory', `${after} s after 6-pane load: ${type}`, 'MB', mb)
            }
          })
          mark = await sliceObservers(page, 'IPC under load', mark)

          // Soak: the journey repeated; memory after a collection at the end of each cycle.
          const soak: Array<{ total: number; mainHeap: number; rendererHeap: number }> = []
          for (let cycle = 1; cycle <= SOAK_CYCLES; cycle++) {
            await attempt('soak', `cycle ${cycle}`, async () => {
              const c0 = Date.now()
              await modeButton(page, 'code').click()
              for (const w of [WORKSPACES[1], WORKSPACES[2], WORKSPACES[0]]) await switchWorkspace(page, w.name).catch(() => 0)
              await togglePanel(page, 'Changes').catch(() => undefined); await page.waitForTimeout(400); await togglePanel(page, 'Changes').catch(() => undefined)
              await togglePanel(page, 'Files').catch(() => undefined); await page.waitForTimeout(400); await togglePanel(page, 'Files').catch(() => undefined)
              await modeButton(page, 'thread').click()
              await page.getByText(`Long conversation ${(cycle % THREADS) + 1}`, { exact: true }).first().click({ timeout: 5_000 }).catch(() => undefined)
              await page.waitForTimeout(800)
              await scrollFrames(page, '.thread-timeline', 30).catch(() => [])
              await modeButton(page, 'data').click().catch(() => undefined)
              await page.waitForTimeout(300)
              await modeButton(page, 'code').click()
              add('soak (journey × N)', 'cycle duration (scripted)', 'ms', Date.now() - c0)
              await page.waitForTimeout(1_500)
              const mem = await memory(app, page, true)
              soak.push({ total: mem.total, mainHeap: mem.mainHeap, rendererHeap: mem.rendererHeap })
              add('soak (journey × N)', 'working set after GC', 'MB', mem.total)
              add('soak (journey × N)', 'main JS heap after GC', 'MB', mem.mainHeap)
              add('soak (journey × N)', 'renderer JS heap after GC', 'MB', mem.rendererHeap)
            })
          }
          if (soak.length >= 3) {
            const slope = (k: 'total' | 'mainHeap' | 'rendererHeap'): number => {
              const n = soak.length, xs = soak.map((_, i) => i + 1), ys = soak.map(s => s[k])
              const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n
              return xs.reduce((acc, x, i) => acc + (x - mx) * (ys[i] - my), 0) / xs.reduce((acc, x) => acc + (x - mx) ** 2, 0)
            }
            note(`soak slope per cycle: working set ${slope('total').toFixed(2)} MB, main heap ${slope('mainHeap').toFixed(2)} MB, renderer heap ${slope('rendererHeap').toFixed(2)} MB (cycles=${soak.length}; first→last WS ${soak[0].total.toFixed(0)}→${soak[soak.length - 1].total.toFixed(0)} MB)`)
            note(`soak raw: ${JSON.stringify(soak.map(s => [Math.round(s.total), Math.round(s.mainHeap * 10) / 10, Math.round(s.rendererHeap * 10) / 10]))}`)
          }
          await sliceObservers(page, 'soak', mark)
          await attempt('memory', 'final', async () => {
            const mem = await memory(app, page, true)
            add('memory', 'final working set after GC (all processes)', 'MB', mem.total)
            note(`final memory by process type (MB): ${JSON.stringify(mem.byType)} processes=${mem.processes} mainHeap=${mem.mainHeap.toFixed(1)} rendererHeap=${mem.rendererHeap.toFixed(1)}`)
          })
          add('shutdown', `quit after the heavy session (${TOTAL_PANES} shells)`, 'ms', await killApp(app))
        }
      }
    } finally {
      const lines: string[] = []
      for (const { section, metric, unit, values } of samples.values()) {
        lines.push(values.length > 1
          ? `[HEAVY] ${section} | ${metric} | median=${q(values, 0.5)} p95=${q(values, 0.95)} max=${Math.max(...values)} min=${Math.min(...values)} ${unit} (n=${values.length})`
          : `[HEAVY] ${section} | ${metric} | value=${values[0]} ${unit} (n=1)`)
      }
      for (const n of notes) lines.push(`[HEAVY-NOTE] ${n}`)
      lines.push(`[HEAVY-RAW] ${JSON.stringify(Object.fromEntries([...samples.entries()].map(([k, v]) => [k, v.values])))}`)
      for (const line of lines) console.log(line)
      mkdirSync(dirname(RESULTS), { recursive: true })
      writeFileSync(RESULTS, `${lines.join('\n')}\n`)
      rmSync(root, { recursive: true, force: true, maxRetries: 3 })
    }
    expect(samples.size, 'some measurements were taken').toBeGreaterThan(10)
  })
})
