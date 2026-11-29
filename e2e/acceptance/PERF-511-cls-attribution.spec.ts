// OXE-511 diagnostic (not an acceptance gate): a copy of perf-probe/1.6.3's e2e/perf/probe-163.ts whose send/stream
// scenario logs every layout-shift entry with element paths, text and rects, and the size of each part of the view on
// every frame that changed one. Run with grep "OxeChat send". Removed once the shifts are attributed.
/**
 * PERF-163 measurement probes (OxeCode and OxeChat), written to compare 1.6.3 with 1.6.2 on the same runner.
 *
 * Not a gate: nothing here fails on a number. Every measurement prints one line
 *   [PROBE] <metric> {"side":"B","round":"3","os":"win32",...}
 * that perf-gate/probe-163-summary.mjs turns into a table. A measurement that cannot be taken prints
 *   [PROBE] <metric> {"error":"..."}
 * instead of failing the test, so one gap never hides the other numbers.
 *
 * Run two ways:
 *  - .github/workflows/manual-ops.yml operation=perf-gate copies this file into each measured ref (e2e/perf/probe-163.ts)
 *    with perf-gate/probe-163.spec.ts as e2e/perf-gate-probe.spec.ts, and runs it against the packaged app
 *    (OXESPACE_PACKAGED_EXECUTABLE, real database, real PTYs) interleaved with the release gate's own suite;
 *  - operation=acceptance with e2e/acceptance/perf-probe-163.spec.ts (the built app through e2e/electron-main.cjs).
 * OxeChat is always driven by the e2e thread fixtures (helpers/thread-fixtures.ts) plus the in-memory read path below,
 * which answers thread:read / thread:read-since the way thread-history.ts does (a 250-event window, deltas by
 * revision). No provider CLI is started, nothing reaches a real account.
 */
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchForPerf, packagedExecutable } from '../helpers/perf-launch'
import { armInputTimerUntil, readInputTimer } from '../helpers/input-timer'
import { installThreadFixtures, registerThreadProject, sendOpeningMessage } from '../helpers/thread-fixtures'
import { modeButton } from '../helpers/modes'

/* eslint-disable @typescript-eslint/no-explicit-any */

const SIDE = process.env.GATE_SIDE || 'local'
const ROUND = process.env.GATE_ROUND || '0'
const ACTIVE_HOST = '.workspace-host:not(.workspace-host-hidden)'
const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i

function emit(metric: string, data: Record<string, unknown>): void {
  console.log(`[PROBE] ${metric} ${JSON.stringify({ side: SIDE, round: ROUND, os: process.platform, packaged: Boolean(packagedExecutable()), ...data })}`)
}
function emitError(metric: string, error: unknown): void {
  emit(metric, { error: (error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, 300) })
}
async function attempt(metric: string, run: () => Promise<void>): Promise<void> {
  try { await run() } catch (error) { emitError(metric, error) }
}

export function summary(xs: number[]): { n: number; median: number; p90: number; p95: number; max: number; mean: number } {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b)
  const q = (p: number): number => s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] : NaN
  const r = (x: number): number => Math.round(x * 10) / 10
  return { n: s.length, median: r(q(0.5)), p90: r(q(0.9)), p95: r(q(0.95)), max: r(s[s.length - 1] ?? NaN), mean: r(s.reduce((a, b) => a + b, 0) / (s.length || 1)) }
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Launch                                                                                                             */
/* ------------------------------------------------------------------------------------------------------------------ */

function ensureOutJunction(): void {
  if (packagedExecutable()) return
  const link = join(process.cwd(), 'e2e', 'out')
  if (existsSync(link)) return
  try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists/race */ }
}

function cleanEnv(dbPath: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !INHERITED.test(key)) env[key] = value
  return { ...env, TZ: 'UTC', OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: dbPath }
}

interface Launched { app: ElectronApplication; page: Page; pid?: number; spawnedAt: number }

async function launch(dbPath: string): Promise<Launched> {
  ensureOutJunction()
  const spawnedAt = Date.now()
  const app = await launchForPerf(cleanEnv(dbPath))
  const page = await app.firstWindow()
  return { app, page, pid: app.process().pid, spawnedAt }
}

async function stop(app: ElectronApplication, pid?: number, graceMs = 5_000): Promise<void> {
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, graceMs))])
  if (!pid) return
  const deadline = Date.now() + 2_000
  while (Date.now() < deadline) {
    try { process.kill(pid, 0) } catch { return }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ }
}

async function setWindowSize(app: ElectronApplication, width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, [w, h]) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win.isMaximized()) win.unmaximize()
    win.setSize(w, h)
  }, [width, height] as const)
}

/** The first workspace of a profile can open the first run's Step 2 (OXE-331); it is left through its footer, as a person does. */
async function leaveFirstRun(page: Page): Promise<void> {
  const firstRun = page.getByTestId('first-run')
  if (await firstRun.isVisible().catch(() => false)) {
    await firstRun.getByRole('button', { name: /^OxeCode\b/ }).click({ timeout: 5_000 }).catch(() => undefined)
  }
}

interface WorkspaceTiming { modalClosedMs?: number; gridMs?: number; readyMs?: number }

/**
 * Creates a workspace through the wizard. `timed`: from the Launch click (its input event) to the modal closed, to the
 * NEW workspace's grid showing all `panes` terminals (a host other than the one active before the click), and to every
 * one of them reporting a running PTY (panes ready).
 */
async function createWorkspace(page: Page, root: string, panes: number, timed = false): Promise<WorkspaceTiming> {
  mkdirSync(root, { recursive: true })
  await page.getByTestId('btn-new-workspace').first().click()
  await page.getByTestId('wizard-dir-input').fill(root)
  await page.getByTestId(`wizard-layout-card-${panes}`).click()
  if (timed) {
    await armInputTimerUntil(page, [{ selector: '[data-testid="wizard-launch-btn"]', present: false }])
    await page.evaluate(({ n, host }) => {
      const w = window as any
      const before = document.querySelector(host)
      const state = { grid: 0, ready: 0 }
      w.__probeWorkspace = state
      const deadline = performance.now() + 120_000
      const visible = (el: Element): boolean => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
      const check = (): void => {
        const timer = w.__oxeInputTimer as { start: number | null }
        const rootEl = document.querySelector(host)
        if (timer?.start != null && rootEl && rootEl !== before) {
          const shown = [...rootEl.querySelectorAll('[data-testid="terminal-pane"]')].filter(visible).length
          if (!state.grid && shown >= n) state.grid = performance.now() - timer.start
          const running = [...rootEl.querySelectorAll('[data-testid="terminal-status-label"]')].filter(node => node.textContent?.trim() === 'running').length
          if (!state.ready && running >= n) state.ready = performance.now() - timer.start
        }
        if ((state.grid && state.ready) || performance.now() > deadline) return
        requestAnimationFrame(check)
      }
      requestAnimationFrame(check)
    }, { n: panes, host: ACTIVE_HOST })
  }
  // This helper leaves the first run itself; e2e/electron-main.cjs must not click too (OXE-390).
  await page.evaluate(() => { (window as any).__oxeE2eHelperLeaves = true })
  await page.getByTestId('wizard-launch-btn').click()
  await page.getByTestId('wizard-launch-btn').waitFor({ state: 'hidden', timeout: 30_000 })
  // Until OxeCode shows the workspace: the first run's Step 2 (OXE-331) can come up a moment after the modal closes.
  const host = page.locator(ACTIVE_HOST)
  for (const deadline = Date.now() + 30_000; ;) {
    await leaveFirstRun(page)
    const shown = await host.getByTestId('terminal-pane').first().isVisible().catch(() => false)
    const firstRun = await page.getByTestId('first-run').isVisible().catch(() => false)
    if (shown && !firstRun) break
    if (Date.now() > deadline) throw new Error(`the workspace did not show (first run on screen: ${firstRun})`)
    await page.waitForTimeout(150)
  }
  await expect.poll(() => host.getByTestId('terminal-status-label').filter({ hasText: 'running' }).count(), { timeout: 90_000, message: `${panes} running terminals` }).toBeGreaterThanOrEqual(panes)
  if (!timed) return {}
  const modalClosedMs = await readInputTimer(page, 10_000).catch(() => undefined)
  await page.waitForFunction(() => { const s = (window as any).__probeWorkspace; return s.grid > 0 && s.ready > 0 }, undefined, { timeout: 10_000 }).catch(() => undefined)
  const state: { grid: number; ready: number } = await page.evaluate(() => (window as any).__probeWorkspace)
  return { modalClosedMs, gridMs: state.grid || undefined, readyMs: state.ready || undefined }
}

async function activePaneIds(page: Page): Promise<string[]> {
  return (await page.locator(ACTIVE_HOST).getByTestId('terminal-pane').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-pane-id') ?? ''))).filter(Boolean)
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Renderer instrumentation: long tasks, layout shifts, frames                                                        */
/* ------------------------------------------------------------------------------------------------------------------ */

async function installRendererProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as any
    if (w.__probe) return
    const probe: any = { longTasks: [] as Array<{ start: number; dur: number }>, shifts: [] as any[], frames: { on: false, last: 0, list: [] as number[] } }
    const one = (node: Element): string => {
      const cls = typeof node.className === 'string' ? node.className.split(/\s+/).filter(Boolean).slice(0, 3).join('.') : ''
      const ui = node.getAttribute('data-ui') || node.getAttribute('data-testid') || ''
      const row = node.getAttribute('data-row-index')
      return node.tagName.toLowerCase() + (cls ? '.' + cls : '') + (ui ? '[' + ui + ']' : '') + (row ? '#' + row : '')
    }
    const describe = (node: Node | null | undefined): string => {
      if (!node || !(node instanceof Element)) return node ? node.nodeName : 'none'
      const path: string[] = []
      for (let at: Element | null = node; at && path.length < 5 && !at.classList.contains('thread-timeline'); at = at.parentElement) path.push(one(at))
      return path.reverse().join(' > ') + ' «' + (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) + '»'
    }
    probe.describe = describe
    try {
      new PerformanceObserver(list => { for (const e of list.getEntries()) probe.longTasks.push({ start: e.startTime, dur: e.duration }) }).observe({ type: 'longtask', buffered: true })
    } catch { /* no long task timing */ }
    try {
      new PerformanceObserver(list => {
        for (const e of list.getEntries() as any[]) {
          probe.shifts.push({ t: Math.round(e.startTime), value: e.value, input: e.hadRecentInput, sources: (e.sources ?? []).slice(0, 5).map((s: any) => ({ node: describe(s.node), y0: Math.round(s.previousRect.y), y1: Math.round(s.currentRect.y), h0: Math.round(s.previousRect.height), h1: Math.round(s.currentRect.height), dy: Math.round(s.currentRect.y - s.previousRect.y), dh: Math.round(s.currentRect.height - s.previousRect.height) })) })
        }
      }).observe({ type: 'layout-shift', buffered: true })
    } catch { /* no layout shift timing */ }
    const tick = (t: number): void => {
      const f = probe.frames
      if (!f.on) return
      if (f.last) f.list.push(t - f.last)
      f.last = t
      requestAnimationFrame(tick)
    }
    probe.startFrames = () => { probe.frames.on = true; probe.frames.last = 0; probe.frames.list = []; requestAnimationFrame(tick) }
    probe.stopFrames = () => { probe.frames.on = false; return probe.frames.list.slice() }
    probe.tasksBetween = (from: number, to: number) => {
      const list = probe.longTasks.filter((x: { start: number }) => x.start >= from && x.start <= to)
      return { count: list.length, totalMs: Math.round(list.reduce((a: number, x: { dur: number }) => a + x.dur, 0)), maxMs: Math.round(list.reduce((a: number, x: { dur: number }) => Math.max(a, x.dur), 0)), lastEnd: list.reduce((a: number, x: { start: number; dur: number }) => Math.max(a, x.start + x.dur), 0) }
    }
    probe.shiftsBetween = (from: number, to: number) => {
      const list = probe.shifts.filter((x: { t: number }) => x.t >= from && x.t <= to)
      return { cls: Math.round(list.reduce((a: number, x: { value: number }) => a + x.value, 0) * 10000) / 10000, count: list.length, all: list.slice(0, 40), top: [...list].sort((a: any, b: any) => b.value - a.value).slice(0, 4) }
    }
    w.__probe = probe
  })
}

const now = (page: Page): Promise<number> => page.evaluate(() => performance.now())
const startFrames = (page: Page): Promise<void> => page.evaluate(() => { (window as any).__probe.startFrames() })
async function stopFrames(page: Page): Promise<{ n: number; median: number; p95: number; max: number; over50: number; over100: number }> {
  const list: number[] = await page.evaluate(() => (window as any).__probe.stopFrames())
  const s = summary(list)
  return { n: s.n, median: s.median, p95: s.p95, max: s.max, over50: list.filter(x => x > 50).length, over100: list.filter(x => x > 100).length }
}
const tasksBetween = (page: Page, from: number, to: number): Promise<{ count: number; totalMs: number; maxMs: number; lastEnd: number }> =>
  page.evaluate(([a, b]) => (window as any).__probe.tasksBetween(a, b), [from, to] as const)
const shiftsBetween = (page: Page, from: number, to: number): Promise<{ cls: number; count: number; top: unknown[] }> =>
  page.evaluate(([a, b]) => (window as any).__probe.shiftsBetween(a, b), [from, to] as const)

/* ------------------------------------------------------------------------------------------------------------------ */
/* CPU profile of the renderer (CDP sampling profiler): where the main thread spent its time                          */
/* ------------------------------------------------------------------------------------------------------------------ */

interface ProfileHandle { stop: () => Promise<{ totalMs: number; topFunctions: Array<[string, number]>; topFiles: Array<[string, number]> }> }

async function startProfile(page: Page): Promise<ProfileHandle> {
  const session = await page.context().newCDPSession(page)
  await session.send('Profiler.enable')
  await session.send('Profiler.setSamplingInterval', { interval: 500 })
  await session.send('Profiler.start')
  return {
    stop: async () => {
      const { profile } = await session.send('Profiler.stop') as any
      await session.detach().catch(() => undefined)
      const byId = new Map<number, any>()
      for (const node of profile.nodes) byId.set(node.id, node)
      const self = new Map<number, number>()
      const samples: number[] = profile.samples ?? []
      const deltas: number[] = profile.timeDeltas ?? []
      for (let i = 0; i < samples.length; i++) self.set(samples[i], (self.get(samples[i]) ?? 0) + (deltas[i] ?? 0) / 1000)
      const fn = new Map<string, number>()
      const file = new Map<string, number>()
      let total = 0
      for (const [id, ms] of self) {
        const frame = byId.get(id)?.callFrame
        if (!frame) continue
        const base = String(frame.url || '').split(/[\\/]/).pop() || ''
        if (frame.functionName === '(idle)') continue
        total += ms
        const key = `${frame.functionName || '(anonymous)'}@${base || '-'}:${frame.lineNumber + 1}`
        fn.set(key, (fn.get(key) ?? 0) + ms)
        const fileKey = base || frame.functionName || '-'
        file.set(fileKey, (file.get(fileKey) ?? 0) + ms)
      }
      const top = (m: Map<string, number>, n: number): Array<[string, number]> => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [k, Math.round(v)])
      return { totalMs: Math.round(total), topFunctions: top(fn, 12), topFiles: top(file, 8) }
    }
  }
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Process memory and CPU                                                                                             */
/* ------------------------------------------------------------------------------------------------------------------ */

interface ProcessSample { key: string; type: string; workingSetMb: number; privateMb: number; cpuPercent: number }
interface MemorySample { processes: ProcessSample[]; byType: Record<string, number>; privateByType: Record<string, number>; totalMb: number; totalPrivateMb: number; rendererHeapMb: number; mainHeapMb: number }

/** Every process of the app (app.getAppMetrics), after a collection in main and renderer so retained memory is what counts. */
async function sampleMemory(app: ElectronApplication, page: Page, collect = true): Promise<MemorySample> {
  let rendererHeapMb = NaN
  try {
    const session = await page.context().newCDPSession(page)
    if (collect) await session.send('HeapProfiler.collectGarbage')
    rendererHeapMb = Math.round((await session.send('Runtime.getHeapUsage') as any).usedSize / 1048576 * 10) / 10
    await session.detach()
  } catch { /* no CDP */ }
  const main = await app.evaluate(({ app: electronApp }, doCollect) => {
    if (doCollect) {
      try {
        const v8 = (process as any).getBuiltinModule('node:v8')
        v8.setFlagsFromString('--expose_gc')
        ;((process as any).getBuiltinModule('node:vm').runInNewContext('gc') as () => void)()
      } catch { /* no gc */ }
    }
    return {
      heap: process.memoryUsage().heapUsed,
      processes: electronApp.getAppMetrics().map(p => ({ type: p.type, name: (p as any).name || (p as any).serviceName || '', workingSetKb: p.memory.workingSetSize, privateKb: p.memory.privateBytes ?? 0, cpu: p.cpu.percentCPUUsage }))
    }
  }, collect)
  const r = (x: number): number => Math.round(x * 10) / 10
  const processes = main.processes.map(p => ({ key: p.name ? `${p.type}:${p.name}` : p.type, type: p.type, workingSetMb: r(p.workingSetKb / 1024), privateMb: r(p.privateKb / 1024), cpuPercent: r(p.cpu) }))
  const byType: Record<string, number> = {}
  const privateByType: Record<string, number> = {}
  for (const p of processes) {
    byType[p.key] = r((byType[p.key] ?? 0) + p.workingSetMb)
    privateByType[p.key] = r((privateByType[p.key] ?? 0) + p.privateMb)
  }
  return {
    processes, byType, privateByType,
    totalMb: r(processes.reduce((a, p) => a + p.workingSetMb, 0)),
    totalPrivateMb: r(processes.reduce((a, p) => a + p.privateMb, 0)),
    rendererHeapMb, mainHeapMb: r(main.heap / 1048576)
  }
}
const compactMemory = (m: MemorySample): Record<string, unknown> => ({ totalMb: m.totalMb, totalPrivateMb: m.totalPrivateMb, rendererHeapMb: m.rendererHeapMb, mainHeapMb: m.mainHeapMb, byType: m.byType, privateByType: m.privateByType })

/** Resets getAppMetrics' CPU window: the next call reports the average since this one. */
const resetCpuWindow = (app: ElectronApplication): Promise<void> => app.evaluate(({ app: electronApp }) => { electronApp.getAppMetrics() })
async function cpuSince(app: ElectronApplication): Promise<Record<string, number>> {
  const list = await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().map(p => ({ type: p.type, name: (p as any).name || (p as any).serviceName || '', cpu: p.cpu.percentCPUUsage })))
  const out: Record<string, number> = {}
  for (const p of list) { const key = p.name ? `${p.type}:${p.name}` : p.type; out[key] = Math.round(((out[key] ?? 0) + p.cpu) * 10) / 10 }
  return out
}

async function startMainLoop(app: ElectronApplication): Promise<boolean> {
  return await app.evaluate(() => {
    const hooks = (process as any).getBuiltinModule?.('node:perf_hooks')
    if (!hooks) return false
    const g = globalThis as any
    g.__probeLoop ??= hooks.monitorEventLoopDelay({ resolution: 10 })
    g.__probeLoop.reset()
    g.__probeLoop.enable()
    return true
  })
}
async function readMainLoop(app: ElectronApplication): Promise<{ p50: number; p95: number; max: number } | null> {
  return await app.evaluate(() => {
    const loop = (globalThis as any).__probeLoop
    if (!loop) return null
    loop.disable()
    // Raw readings include the 10 ms recorder tick; net values subtract it.
    const ms = (ns: number): number => Math.max(0, Math.round((ns / 1e6 - 10) * 10) / 10)
    return { p50: ms(loop.percentile(50)), p95: ms(loop.percentile(95)), max: ms(loop.max) }
  })
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Terminal helpers                                                                                                   */
/* ------------------------------------------------------------------------------------------------------------------ */

/** Prints `mb` MiB of ANSI-coloured lines as fast as the PTY takes them, then a sentinel. */
const FLOOD = `
const total = Number(process.argv[2] || 16) * 1024 * 1024
const line = n => '\\x1b[3' + (n % 7 + 1) + 'm' + String(n).padStart(8, '0') + ' ' + 'flood '.repeat(14) + '\\x1b[0m\\r\\n'
let sent = 0, n = 0
const pump = () => {
  let ok = true
  while (sent < total && ok) {
    let chunk = ''
    while (chunk.length < 65536) chunk += line(n++)
    sent += chunk.length
    ok = process.stdout.write(chunk)
  }
  if (sent < total) process.stdout.once('drain', pump)
  else process.stdout.write('\\r\\n__FLOOD_' + 'DONE__\\r\\n', () => setTimeout(() => process.exit(0), 100))
}
pump()
`

async function watchPane(page: Page, paneId: string): Promise<void> {
  await page.evaluate((id) => {
    const w = window as any
    w.__probeWatch?.[id]?.off?.()
    const watch = { bytes: 0, first: 0, done: 0, tail: '', off: () => undefined as void }
    watch.off = w.oxe.terminal.onData(id, (event: { data: string }) => {
      if (!watch.first) watch.first = performance.now()
      watch.bytes += event.data.length
      if (!watch.done) {
        const text = watch.tail + event.data
        if (text.includes('__FLOOD_DONE__')) watch.done = performance.now()
        watch.tail = text.slice(-32)
      }
    })
    w.__probeWatch = { ...(w.__probeWatch ?? {}), [id]: watch }
  }, paneId)
}
const resetWatch = (page: Page, paneId: string): Promise<void> => page.evaluate((id) => { const x = (window as any).__probeWatch[id]; x.bytes = 0; x.first = 0; x.done = 0; x.tail = '' }, paneId)
const readWatch = (page: Page, paneId: string): Promise<{ bytes: number; first: number; done: number }> => page.evaluate((id) => { const x = (window as any).__probeWatch[id]; return { bytes: x.bytes, first: x.first, done: x.done } }, paneId)
const writeTerminal = (page: Page, paneId: string, data: string): Promise<number> => page.evaluate(({ id, text }) => { const at = performance.now(); void (window as any).oxe.terminal.write({ paneId: id, data: text }); return at }, { id: paneId, text: data })

/** A key typed in `paneId`, from its key event to its echo arriving from the PTY (perf-load's measure). */
async function keyEcho(page: Page, paneId: string, timeout = 10_000): Promise<number> {
  await page.evaluate((id) => {
    const w = window as any
    w.__probeEcho?.off?.()
    const echo = { start: null as number | null, done: null as number | null, off: () => undefined as void }
    const onKey = (event: KeyboardEvent): void => { if (echo.start === null && event.key === 'a') echo.start = event.timeStamp }
    const offData = w.oxe.terminal.onData(id, (event: { data: string }) => { if (echo.start !== null && echo.done === null && event.data.includes('a')) echo.done = performance.now() })
    window.addEventListener('keydown', onKey, true)
    echo.off = () => { offData(); window.removeEventListener('keydown', onKey, true) }
    w.__probeEcho = echo
  }, paneId)
  await page.keyboard.press('a')
  try {
    await page.waitForFunction(() => (window as any).__probeEcho.done !== null, undefined, { timeout })
    return await page.evaluate(() => { const e = (window as any).__probeEcho; e.off(); return e.done - e.start })
  } finally {
    await page.keyboard.press('Backspace')
  }
}

/** Waits for the renderer to settle: `frames` consecutive frames under 25 ms. Returns performance.now() when settled. */
async function settle(page: Page, frames = 5, timeout = 30_000): Promise<number> {
  return await page.evaluate(async ({ need, limit }) => {
    const deadline = performance.now() + limit
    let quiet = 0
    let last = performance.now()
    return await new Promise<number>(resolve => {
      const tick = (t: number): void => {
        quiet = t - last < 25 ? quiet + 1 : 0
        last = t
        if (quiet >= need || performance.now() > deadline) { resolve(performance.now()); return }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
  }, { need: frames, limit: timeout })
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* OxeChat: an in-memory history answering thread:read / thread:read-since like thread-history.ts                     */
/* ------------------------------------------------------------------------------------------------------------------ */

const NOW = Date.UTC(2026, 9, 14, 12, 0, 0)
const CODE = '```ts\n' + Array.from({ length: 10 }, (_, line) => `const value${line} = compute(${line}) // ${'x'.repeat(30)}`).join('\n') + '\n```'

function history(id: string, events: number): unknown[] {
  const turns = Math.max(1, Math.round(events / 4))
  const out: unknown[] = []
  for (let turn = 0; turn < turns; turn++) {
    const last = turn === turns - 1
    out.push({ type: 'message', id: `${id}-u${turn}`, role: 'user', text: `Question ${turn}: how should module ${turn} handle retries?` })
    out.push({ type: 'tool', id: `${id}-t${turn}`, name: 'commandExecution', state: 'completed', detail: 'npm test', output: 'ok\n'.repeat(4), exitCode: 0 })
    out.push({ type: 'message', id: `${id}-a${turn}`, role: 'assistant', text: `Answer ${turn}.\n\n- First point about retries.\n- Second point with more words so the line wraps on narrower windows.\n\n${turn % 3 === 0 ? CODE : 'A detailed paragraph. '.repeat(6)}${last ? `\n\nEND-${id}` : ''}` })
    out.push({ type: 'completed', status: 'completed' })
  }
  return out
}

/** The streamed answer of the send scenario: headings, lists, two code fences, a table, then the end marker. */
function streamedAnswer(): string[] {
  const parts: string[] = ['PROBESTART ', 'Here is the plan for the retries. ']
  const words = 'The client retries idempotent calls with exponential backoff and full jitter so bursts spread out evenly '.split(' ')
  for (let block = 0; block < 6; block++) {
    parts.push(`\n\n## Step ${block + 1}\n\n`)
    for (let i = 0; i < 12; i++) parts.push(`${words[(block * 7 + i) % words.length]} ${words[(block * 3 + i + 1) % words.length]} `)
    parts.push(`mk${block} `)
    parts.push('\n\n- first item about the step\n- second item with `inline code`\n')
    if (block % 2 === 0) {
      parts.push('\n```ts\n')
      for (let line = 0; line < 12; line++) parts.push(`const step${block}_${line} = backoff(${line}, { jitter: true })\n`)
      parts.push('```\n')
    }
  }
  parts.push('\n\n| attempt | delay |\n|---|---|\n| 1 | 100 ms |\n| 2 | 200 ms |\n| 3 | 400 ms |\n')
  parts.push('\n\nPROBEEND')
  return parts
}

interface ProbeThreadSpec { id: string; title: string; events: number; full?: boolean }

/**
 * Replaces thread:list/read/read-since/send with several in-memory conversations. A read returns the last 250 events
 * (thread-history.ts readWindow) unless `full`; a change bumps a revision per event so the renderer reads deltas.
 * Sending to `liveId` plays the scripted turn: the prompt, six tool rows, an approval that is then approved, a streamed
 * answer of about 140 chunks 35 ms apart, and the turn finishing. Main-process timestamps (epoch ms) of every step are
 * kept in globalThis.__probeLive.
 */
async function installProbeThreads(app: ElectronApplication, root: string, specs: ProbeThreadSpec[], liveId: string | null): Promise<void> {
  const built = specs.map(spec => ({ ...spec, list: spec.events ? history(spec.id, spec.events) : [] }))
  await app.evaluate(({ ipcMain, BrowserWindow }, { threads, rootPath, liveId: live, answer, now }) => {
    const g = globalThis as any
    const epoch = (): number => performance.timeOrigin + performance.now()
    const store: Record<string, any> = {}
    let revision = 1
    for (const spec of threads as any[]) {
      store[spec.id] = {
        full: Boolean(spec.full),
        list: spec.list as any[],
        revisions: (spec.list as any[]).map(() => 1),
        turns: [] as any[],
        thread: { id: spec.id, workspaceId: g.e2eWorkspaceId, projectId: 'e2e-project', rootPath, provider: 'claude', nativeSessionId: null, title: spec.title, pinned: false, status: 'idle', createdAt: now, updatedAt: now + (threads as any[]).indexOf(spec) }
      }
    }
    const counts: Record<string, { reads: number; deltas: number }> = {}
    g.__probeReads = counts
    const count = (id: string, kind: 'reads' | 'deltas'): void => { (counts[id] ??= { reads: 0, deltas: 0 })[kind]++ }
    const changed = (id: string): void => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('thread:changed', { threadId: id }) }
    const snapshot = (id: string): any => {
      const s = store[id]
      const total = s.list.length
      const window = s.full ? s.list : s.list.slice(-250)
      return { thread: s.thread, events: window, turns: s.turns, pendingRequests: [], sync: { epoch: 'probe', revision }, page: { hasMore: window.length < total, total, live: total, ...(window.length < total ? { before: total - window.length } : {}) } }
    }
    for (const channel of ['list', 'read', 'read-since', 'send']) ipcMain.removeHandler(`thread:${channel}`)
    ipcMain.handle('thread:list', () => Object.values(store).map((s: any) => s.thread))
    ipcMain.handle('thread:read', (_event, id: string) => { count(id, 'reads'); return snapshot(store[id] ? id : Object.keys(store)[0]) })
    ipcMain.handle('thread:read-since', (_event, id: string, cursor: { revision: number }) => {
      count(id, 'deltas')
      const s = store[id]
      if (!s) return { ok: false, reset: 'missing' }
      return { ok: true, epoch: 'probe', revision, live: s.list.length, thread: s.thread, turns: s.turns, deliveries: {}, pendingRequests: [], events: s.list.flatMap((event: any, seq: number) => s.revisions[seq] > cursor.revision ? [{ seq, event }] : []) }
    })
    const push = (id: string, event: any): number => { const s = store[id]; s.list.push(event); s.revisions.push(++revision); return s.list.length - 1 }
    const patch = (id: string, seq: number, event: any): void => { const s = store[id]; s.list[seq] = event; s.revisions[seq] = ++revision }
    const timeline: Record<string, number> = {}
    g.__probeLive = timeline
    let sends = 0
    ipcMain.handle('thread:send', (_event, id: string, text: string) => {
      const s = store[id]
      if (!s) return
      timeline.sendReceived = epoch()
      const n = sends++
      push(id, { type: 'message', id: `probe-u-live-${n}`, role: 'user', text })
      if (id !== live) { changed(id); return }
      const turn = { id: `probe-turn-${n}`, nativeId: `n${n}`, sequence: s.turns.length + 1, startedAt: Date.now(), status: 'running', configuration: {} }
      s.turns = [...s.turns, turn]
      Object.assign(s.thread, { status: 'running', connection: { state: 'connected', attempt: 0, changedAt: Date.now(), lastNativeSignalAt: Date.now() } })
      changed(id)
      timeline.userPushed = epoch()
      const steps: Array<[number, () => void]> = []
      let at = 150
      for (let k = 0; k < 6; k++) {
        steps.push([at, () => { push(id, { type: 'tool', id: `probe-tool-${n}-${k}`, name: 'commandExecution', state: 'completed', detail: `npm test -- probe-tool-${n}-${k}`, output: Array.from({ length: 20 }, (_, i) => `line ${i} of tool ${k}`).join('\n'), exitCode: 0 }); timeline[`tool${k}`] = epoch(); changed(id) }])
        at += 120
      }
      const request = { id: `probe-approval-${n}`, nativeId: `pa${n}`, nativeMethod: 'item/commandExecution/requestApproval', kind: 'approval', title: `Probe approval ${n}`, detail: 'npm run typecheck', command: 'npm run typecheck', cwd: rootPath, reason: 'Verify the change compiles', generation: 1, createdAt: Date.now(), state: 'pending', availableDecisions: ['accept', 'decline'] }
      steps.push([at, () => { push(id, { type: 'request', id: request.id, request }); timeline.approval = epoch(); changed(id) }])
      at += 700
      steps.push([at, () => { push(id, { type: 'request-resolved', id: request.id, state: 'resolved', resolution: 'approved', resolvedAt: Date.now() }); timeline.approvalResolved = epoch(); changed(id) }])
      at += 200
      const parts = answer as string[]
      let seq = -1
      let textSoFar = ''
      // Markers carry the turn number, so a later turn never finds an earlier turn's text.
      parts.forEach((rawPart, index) => {
        const part = rawPart.replace(/PROBESTART|PROBEEND|mk(\d)/g, m => `${m}t${n}`)
        steps.push([at, () => {
          textSoFar += part
          const event = { type: 'message', id: `probe-a-live-${n}`, role: 'assistant', text: textSoFar }
          if (seq < 0) seq = push(id, event); else patch(id, seq, event)
          if (index === 0) timeline.firstChunk = epoch()
          const mark = /mk(\d)t/.exec(part)
          if (mark) timeline[`mk${mark[1]}`] = epoch()
          if (index === parts.length - 1) timeline.lastChunk = epoch()
          changed(id)
        }])
        at += 35
      })
      at += 300
      steps.push([at, () => {
        push(id, { type: 'completed', status: 'completed' })
        s.turns = s.turns.map((t: any) => t.id === turn.id ? { ...t, status: 'completed', completedAt: Date.now() } : t)
        Object.assign(s.thread, { status: 'idle', lastTurnStatus: 'completed' })
        timeline.finished = epoch()
        changed(id)
      }])
      for (const [delay, run] of steps) setTimeout(run, delay)
      timeline.chunks = parts.length
    })
    for (const id of Object.keys(store)) changed(id)
  }, { threads: built, rootPath: root, liveId, answer: streamedAnswer(), now: NOW })
}

async function threadReads(app: ElectronApplication): Promise<Record<string, { reads: number; deltas: number }>> {
  return await app.evaluate(() => JSON.parse(JSON.stringify((globalThis as any).__probeReads ?? {})))
}

/** Thread mode with a fixture conversation open, so later threads can be listed beside it. */
async function openChatHome(app: ElectronApplication, page: Page, root: string): Promise<void> {
  await registerThreadProject(app, page, root)
  await modeButton(page, 'thread').click()
  await page.getByRole('button', { name: 'New conversation in repo' }).click()
  await sendOpeningMessage(app, page)
  await page.locator('.thread-timeline').waitFor()
}

const threadRow = (page: Page, id: string): Locator => page.locator(`[data-thread-row="${id}"] [data-list-item]`).first()
const contentCheck = (id: string): { selector: string; text: string; visible: boolean } => ({ selector: '.thread-virtual-space', text: `END-${id}`, visible: true })

/** Opens a conversation from the sidebar: input → its last answer painted; then the long tasks until it went quiet. */
async function openThread(page: Page, id: string): Promise<{ contentMs: number; interactiveMs: number; longTasks: { count: number; totalMs: number; maxMs: number } }> {
  await threadRow(page, id).waitFor({ state: 'visible', timeout: 15_000 })
  await armInputTimerUntil(page, [contentCheck(id)])
  await threadRow(page, id).click()
  const contentMs = await readInputTimer(page, 30_000)
  const start: number = await page.evaluate(() => (window as any).__oxeInputTimer.start)
  await settle(page, 6, 10_000)
  const tasks = await tasksBetween(page, start - 5, start + contentMs + 2_000)
  // Interactive: content painted and the last long task that began before content+2 s has ended.
  const interactiveMs = Math.max(contentMs, tasks.lastEnd ? tasks.lastEnd - start : 0)
  return { contentMs, interactiveMs: Math.round(interactiveMs * 10) / 10, longTasks: { count: tasks.count, totalMs: tasks.totalMs, maxMs: tasks.maxMs } }
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* The probes                                                                                                         */
/* ------------------------------------------------------------------------------------------------------------------ */

export function registerProbe163(): void {
  test('probe: cold and warm start', async () => {
    test.setTimeout(6 * 60_000)
    const root = mkdtempSync(join(tmpdir(), 'oxe-probe-start-'))
    const dbPath = join(root, 'oxespace.sqlite3')
    for (let launchIndex = 0; launchIndex < 4; launchIndex++) {
      const kind = launchIndex === 0 ? 'fresh' : 'restored'
      const { app, page, pid, spawnedAt } = await launch(dbPath)
      try {
        await attempt(`start: ${kind}`, async () => {
          const main = await app.evaluate(() => ({ origin: performance.timeOrigin, measures: Object.fromEntries(performance.getEntriesByType('measure').filter(e => e.name.startsWith('oxe:')).map(e => [e.name, { start: e.startTime, duration: e.duration }])) }))
          // The renderer's first paints and its largest contentful paint, on the main process's clock (process start = 0).
          const renderer = await page.evaluate(async () => {
            const paints: Record<string, number> = {}
            for (const e of performance.getEntriesByType('paint')) paints[e.name] = e.startTime
            const lcp = await new Promise<number>(resolve => {
              let last = NaN
              try { new PerformanceObserver(list => { for (const e of list.getEntries()) last = e.startTime }).observe({ type: 'largest-contentful-paint', buffered: true }) } catch { /* none */ }
              setTimeout(() => resolve(last), 300)
            })
            return { origin: performance.timeOrigin, paints, lcp }
          })
          const fromStart = (t: number): number => Math.round((renderer.origin + t - main.origin) * 10) / 10
          let interactive: number | undefined = main.measures['oxe:interactive']?.duration
          if (interactive === undefined) {
            await page.waitForTimeout(3_000)
            const again = await app.evaluate(() => performance.getEntriesByType('measure').find(e => e.name === 'oxe:interactive')?.duration)
            interactive = again
          }
          const row: Record<string, unknown> = {
            spawnToProcessMs: Math.round(main.origin - spawnedAt),
            windowCreateMs: main.measures['oxe:window-create']?.start,
            readyToShowMs: main.measures['oxe:ready-to-show']?.duration,
            interactiveMs: interactive,
            firstPaintMs: fromStart(renderer.paints['first-paint'] ?? NaN),
            firstContentfulPaintMs: fromStart(renderer.paints['first-contentful-paint'] ?? NaN),
            largestContentfulPaintMs: fromStart(renderer.lcp)
          }
          if (kind === 'fresh') {
            await page.getByTestId('btn-new-workspace').first().waitFor({ state: 'visible', timeout: 30_000 })
            row.newWorkspaceButtonAtMs = fromStart(await now(page))
            emit(`start: ${kind}`, row)
            await createWorkspace(page, join(root, 'repo'), 4)
            await page.waitForTimeout(1_500)
          } else {
            // A restored profile: the last workspace comes back with its four terminals.
            const restored = await page.evaluate(async ({ host }) => {
              const deadline = performance.now() + 30_000
              const alreadyVisible = Boolean(document.querySelector(`${host} [data-testid="terminal-pane"]`))
              let gridAt = NaN
              return await new Promise<{ grid: number; running: number; alreadyVisible: boolean }>(resolve => {
                const check = (): void => {
                  const rootEl = document.querySelector(host)
                  if (!Number.isFinite(gridAt) && rootEl?.querySelector('[data-testid="terminal-pane"]')) gridAt = performance.now()
                  const running = rootEl ? [...rootEl.querySelectorAll('[data-testid="terminal-status-label"]')].filter(n => n.textContent?.trim() === 'running').length : 0
                  if (running >= 4 || performance.now() > deadline) { resolve({ grid: gridAt, running: running >= 4 ? performance.now() : NaN, alreadyVisible }); return }
                  requestAnimationFrame(check)
                }
                check()
              })
            }, { host: ACTIVE_HOST })
            row.restoredGridMs = fromStart(restored.grid)
            row.restoredTerminalsRunningMs = fromStart(restored.running)
            row.gridAlreadyVisibleAtAttach = restored.alreadyVisible
            emit(`start: ${kind}`, row)
          }
          if (launchIndex === 0 || launchIndex === 3) {
            await page.waitForTimeout(5_000)
            emit(`memory: idle after ${kind} start`, compactMemory(await sampleMemory(app, page)))
          }
        })
      } finally {
        await stop(app, pid, 15_000)
      }
    }
  })

  test('probe: workspace open with 1, 4 and 8 panes', async () => {
    test.setTimeout(8 * 60_000)
    for (const panes of [1, 4, 8]) {
      const root = mkdtempSync(join(tmpdir(), `oxe-probe-ws${panes}-`))
      const { app, page, pid } = await launch(join(root, 'oxespace.sqlite3'))
      try {
        await attempt(`workspace open: ${panes} panes`, async () => {
          await createWorkspace(page, join(root, 'base-repo'), 1)
          await installRendererProbe(page)
          for (const sample of ['first', 'second']) {
            const t0 = await now(page)
            const timing = await createWorkspace(page, join(root, `ws-${sample}-repo`), panes, true)
            const tasks = await tasksBetween(page, t0, await now(page))
            emit(`workspace open: ${panes} panes`, { sample, ...timing, longTasks: tasks })
            await page.waitForTimeout(1_000)
          }
        })
      } finally {
        await stop(app, pid)
      }
    }
  })

  test('probe: terminal output, echo, frames, resize and scrollback', async () => {
    test.setTimeout(9 * 60_000)
    const root = mkdtempSync(join(tmpdir(), 'oxe-probe-term-'))
    const flood = join(root, 'flood.cjs')
    writeFileSync(flood, FLOOD)
    const { app, page, pid } = await launch(join(root, 'oxespace.sqlite3'))
    try {
      await setWindowSize(app, 1300, 800)
      await createWorkspace(page, join(root, 'term-repo'), 2)
      await installRendererProbe(page)
      const [busy, idle] = await activePaneIds(page)
      if (!busy || !idle) throw new Error('two panes expected')
      await watchPane(page, busy)
      const transport = (): Promise<unknown> => page.evaluate(() => (window as any).oxe.terminal.getTransportStats?.() ?? null)
      emit('terminal: transport before', { stats: await transport() })
      await page.waitForTimeout(2_000)
      const before = await sampleMemory(app, page)

      // Idle echo in the second pane, after its prompt is up.
      await page.locator(`[data-testid="terminal-pane"][data-pane-id="${idle}"]`).click()
      await keyEcho(page, idle, 30_000).catch(() => undefined)
      await attempt('terminal: key echo idle', async () => {
        const xs: number[] = []
        for (let i = 0; i < 15; i++) { xs.push(await keyEcho(page, idle)); await page.waitForTimeout(80) }
        emit('terminal: key echo idle', { ...summary(xs), samples: xs.map(x => Math.round(x * 10) / 10) })
      })

      // Flood 1: throughput, frames, long tasks, CPU per process, main loop, renderer profile.
      await attempt('terminal: flood 16 MiB', async () => {
        await resetWatch(page, busy)
        await resetCpuWindow(app)
        const loop = await startMainLoop(app)
        await startFrames(page)
        const profile = await startProfile(page)
        const t0 = await writeTerminal(page, busy, `node "${flood}" 16\r`)
        await page.waitForFunction((id) => (window as any).__probeWatch[id].done > 0, busy, { timeout: 120_000, polling: 200 })
        const watch = await readWatch(page, busy)
        const settled = await settle(page)
        const frames = await stopFrames(page)
        const cpu = await cpuSince(app)
        const prof = await profile.stop()
        const mainLoop = loop ? await readMainLoop(app) : null
        const tasks = await tasksBetween(page, t0, settled)
        const seconds = (watch.done - watch.first) / 1000
        emit('terminal: flood 16 MiB', {
          mib: Math.round(watch.bytes / 1048576 * 10) / 10, firstByteMs: Math.round(watch.first - t0), doneMs: Math.round(watch.done - t0), settleAfterDoneMs: Math.round(settled - watch.done),
          mibPerSecond: Math.round(watch.bytes / 1048576 / seconds * 100) / 100, frames, longTasks: tasks, cpuPercent: cpu, mainLoop, profile: prof
        })
      })
      emit('terminal: transport after flood', { stats: await transport() })
      const afterFlood = await sampleMemory(app, page)

      // Flood 2 with the second pane's echo sampled throughout.
      await attempt('terminal: key echo under load', async () => {
        await resetWatch(page, busy)
        await startFrames(page)
        await writeTerminal(page, busy, `node "${flood}" 24\r`)
        const xs: number[] = []
        const deadline = Date.now() + 90_000
        while (Date.now() < deadline && xs.length < 40) {
          const w = await readWatch(page, busy)
          if (w.done) break
          if (w.bytes > 0) xs.push(await keyEcho(page, idle, 15_000).catch(() => NaN))
          await page.waitForTimeout(150)
        }
        await page.waitForFunction((id) => (window as any).__probeWatch[id].done > 0, busy, { timeout: 120_000, polling: 200 })
        const frames = await stopFrames(page)
        const watch = await readWatch(page, busy)
        emit('terminal: key echo under load', { ...summary(xs), missed: xs.filter(x => !Number.isFinite(x)).length, floodMib: Math.round(watch.bytes / 1048576 * 10) / 10, mibPerSecond: Math.round(watch.bytes / 1048576 / ((watch.done - watch.first) / 1000) * 100) / 100, frames })
      })
      await settle(page)
      const afterLoad = await sampleMemory(app, page)
      emit('memory: terminal scrollback', { before: compactMemory(before), afterFlood16: compactMemory(afterFlood), afterFlood40: compactMemory(afterLoad) })

      // Pane focus switch.
      await attempt('terminal: pane focus switch', async () => {
        const xs: number[] = []
        for (let i = 0; i < 10; i++) {
          const target = i % 2 === 0 ? busy : idle
          await armInputTimerUntil(page, [{ selector: `.pane-container.active[data-pane-id="${target}"]` }])
          await page.locator(`[data-testid="terminal-pane"][data-pane-id="${target}"]`).click()
          xs.push(await readInputTimer(page, 5_000))
          await page.waitForTimeout(100)
        }
        emit('terminal: pane focus switch', summary(xs))
      })

      // Resize: the window narrows and widens with a full scrollback; time from the window's resize event to the busy
      // pane's xterm screen taking its new width (the cols reflow), and the long tasks and frames around it.
      await attempt('terminal: resize reflow', async () => {
        const rows: Array<{ dir: string; reflowMs: number; tasks: unknown; maxFrame: number }> = []
        for (let i = 0; i < 6; i++) {
          const dir = i % 2 === 0 ? 'shrink' : 'grow'
          await page.evaluate((id) => {
            const w = window as any
            const screen = document.querySelector(`[data-testid="terminal-pane"][data-pane-id="${id}"] .xterm-screen`) as HTMLElement | null
            const state = { resizeAt: 0, reflowAt: 0, width: screen?.getBoundingClientRect().width ?? 0 }
            w.__probeResize = state
            window.addEventListener('resize', () => { if (!state.resizeAt) state.resizeAt = performance.now() }, { once: true })
            const deadline = performance.now() + 6_000
            const check = (): void => {
              const el = document.querySelector(`[data-testid="terminal-pane"][data-pane-id="${id}"] .xterm-screen`) as HTMLElement | null
              const width = el?.getBoundingClientRect().width ?? 0
              if (state.resizeAt && Math.abs(width - state.width) > 4) { state.reflowAt = performance.now(); return }
              if (performance.now() < deadline) requestAnimationFrame(check)
            }
            requestAnimationFrame(check)
          }, busy)
          await startFrames(page)
          await setWindowSize(app, dir === 'shrink' ? 950 : 1300, 800)
          await page.waitForTimeout(2_000)
          const frames = await stopFrames(page)
          const state = await page.evaluate(() => (window as any).__probeResize)
          const tasks = await tasksBetween(page, state.resizeAt, state.resizeAt + 2_000)
          rows.push({ dir, reflowMs: state.reflowAt ? Math.round(state.reflowAt - state.resizeAt) : NaN, tasks, maxFrame: frames.max })
        }
        const pick = (dir: string): number[] => rows.filter(r => r.dir === dir).map(r => r.reflowMs)
        emit('terminal: resize reflow', { shrink: summary(pick('shrink')), grow: summary(pick('grow')), rows })
      })
    } finally {
      await stop(app, pid)
    }
  })

  test('probe: OxeChat open with 30, 500 and 2,000 events', async () => {
    test.setTimeout(5 * 60_000)
    const root = mkdtempSync(join(tmpdir(), 'oxe-probe-chat-'))
    const repo = join(root, 'repo')
    const { app, page, pid } = await launch(join(root, 'oxespace.sqlite3'))
    try {
      await installThreadFixtures(app, repo)
      await createWorkspace(page, repo, 1)
      await openChatHome(app, page, repo)
      await installRendererProbe(page)
      const specs: ProbeThreadSpec[] = [
        { id: 'e2e-thread', title: 'Probe home', events: 4 },
        { id: 'probe-30', title: 'Probe 30 events', events: 30 },
        { id: 'probe-500', title: 'Probe 500 events', events: 500 },
        { id: 'probe-2000', title: 'Probe 2000 events', events: 2000 },
        { id: 'probe-2000-full', title: 'Probe 2000 events, one window', events: 2000, full: true }
      ]
      await installProbeThreads(app, repo, specs, null)
      await threadRow(page, 'probe-2000-full').waitFor({ state: 'visible', timeout: 20_000 })
      await threadRow(page, 'e2e-thread').click()
      await page.locator('.thread-virtual-space').filter({ hasText: 'END-e2e-thread' }).waitFor({ timeout: 15_000 })
      const base = await sampleMemory(app, page)
      for (const phase of ['cold', 'warm']) {
        for (const id of ['probe-30', 'probe-500', 'probe-2000', 'probe-2000-full']) {
          await attempt(`chat open: ${id} ${phase}`, async () => {
            const readsBefore = (await threadReads(app))[id]?.reads ?? 0
            const result = await openThread(page, id)
            const rows = await page.locator('.thread-virtual-space').evaluate(el => ({ total: Number(el.getAttribute('data-total-rows')), mounted: Number(el.getAttribute('data-mounted-rows')) })).catch(() => null)
            const reads = ((await threadReads(app))[id]?.reads ?? 0) - readsBefore
            const memory = phase === 'cold' ? await sampleMemory(app, page) : null
            emit(`chat open: ${id} ${phase}`, { ...result, rows, fullReads: reads, ...(memory ? { rendererHeapMb: memory.rendererHeapMb, rendererHeapGrowthMb: Math.round((memory.rendererHeapMb - base.rendererHeapMb) * 10) / 10, rendererWorkingSetMb: memory.byType.Tab } : {}) })
            // Back home between opens, so every open is a switch from another conversation.
            await threadRow(page, 'e2e-thread').click()
            await page.locator('.thread-virtual-space').filter({ hasText: 'END-e2e-thread' }).waitFor({ timeout: 15_000 })
            await settle(page)
          })
        }
      }
    } finally {
      await stop(app, pid)
    }
  })

  test('probe: OxeChat send, stream, tool rows, approval and finish', async () => {
    test.setTimeout(5 * 60_000)
    const root = mkdtempSync(join(tmpdir(), 'oxe-probe-send-'))
    const repo = join(root, 'repo')
    const { app, page, pid } = await launch(join(root, 'oxespace.sqlite3'))
    try {
      await setWindowSize(app, 1280, 800)
      await installThreadFixtures(app, repo)
      await createWorkspace(page, repo, 1)
      await openChatHome(app, page, repo)
      await installRendererProbe(page)
      await installProbeThreads(app, repo, [{ id: 'e2e-thread', title: 'Probe home', events: 4 }, { id: 'probe-live', title: 'Probe live turn', events: 120 }], 'probe-live')
      await threadRow(page, 'probe-live').waitFor({ state: 'visible', timeout: 20_000 })
      await openThread(page, 'probe-live')
      await settle(page)
      for (let turn = 0; turn < 2; turn++) {
        await attempt(`chat turn: ${turn === 0 ? 'first' : 'second'}`, async () => {
          const composer = page.locator('textarea[data-thread-composer="true"]')
          await composer.click()
          await composer.fill(`Probe question ${turn} about the retries`)
          // Every frame from Enter to the end of the turn: when each step shows up, the distance from the bottom, and
          // on a frame that left the bottom what changed size since the frame before.
          await page.evaluate(({ text, turnIndex }) => {
            const w = window as any
            const rec: any = { enter: 0, enterEpoch: 0, seen: {} as Record<string, number>, away: [] as any[], frames: 0, textLengths: 0, lastText: -1, mutations: 0, lastMutation: 0, stop: false }
            w.__probeTurn = rec
            const timeline = document.querySelector('.thread-timeline') as HTMLElement
            const view = document.querySelector('.thread-view') as HTMLElement
            const epoch = (): number => performance.timeOrigin + performance.now()
            window.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !rec.enter) { rec.enter = event.timeStamp; rec.enterEpoch = performance.timeOrigin + event.timeStamp } }, { capture: true, once: true })
            const observer = new MutationObserver(list => { rec.mutations += list.length; rec.lastMutation = performance.now() })
            observer.observe(timeline, { subtree: true, childList: true, characterData: true, attributes: true })
            const n = turnIndex
            const marks: Array<[string, string]> = [['tool0', `probe-tool-${n}-0`], ['tool5', `probe-tool-${n}-5`], ['approval', `Probe approval ${n}`], ['firstChunk', `PROBESTARTt${n}`], ['mk0', `mk0t${n}`], ['mk2', `mk2t${n}`], ['mk4', `mk4t${n}`], ['mk5', `mk5t${n}`], ['lastChunk', `PROBEENDt${n}`]]
            const sizes = (): Record<string, number> => {
              const out: Record<string, number> = { sh: timeline.scrollHeight, ch: timeline.clientHeight }
              const composerEl = document.querySelector('[data-ui="composer"]') as HTMLElement | null
              if (composerEl) out.composer = Math.round(composerEl.getBoundingClientRect().height)
              const rows = [...timeline.querySelectorAll('.thread-virtual-row')].slice(-4) as HTMLElement[]
              for (const row of rows) out[`row${row.getAttribute('data-row-index')}`] = Math.round(row.getBoundingClientRect().height)
              const sticky = document.querySelector('[data-ui="sticky-prompt-bar"], [data-testid="thread-sticky-prompt"]') as HTMLElement | null
              out.sticky = sticky ? Math.round(sticky.getBoundingClientRect().height) : 0
              out.top = Math.round(timeline.scrollTop)
              const name = (el: Element): string => (typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean)[0] : '') || el.tagName.toLowerCase()
              for (const el of [...timeline.children]) out['tl.' + name(el)] = Math.round(el.getBoundingClientRect().height)
              for (const el of [...view.children]) out['v.' + name(el)] = Math.round(el.getBoundingClientRect().height)
              for (const row of rows) { const first = row.firstElementChild; if (first) out['row' + row.getAttribute('data-row-index') + '.' + name(first)] = Math.round(first.getBoundingClientRect().height) }
              return out
            }
            let previous = sizes()
            const tick = (): void => {
              if (rec.stop) { observer.disconnect(); return }
              rec.frames++
              const content = view.textContent ?? ''
              // The prompt counts once it is in the conversation, not while it is still in the composer.
              if (!rec.seen.user && (timeline.textContent ?? '').includes(text)) rec.seen.user = epoch()
              for (const [name, needle] of marks) if (!rec.seen[name] && content.includes(needle)) rec.seen[name] = epoch()
              if (content.length !== rec.lastText) { rec.textLengths++; rec.lastText = content.length }
              const distance = Math.round(timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight)
              const current = sizes()
              const delta = Object.keys({ ...previous, ...current }).filter(key => previous[key] !== current[key])
              if (delta.length && (rec.early ??= []).length < 80) rec.early.push({ at: Math.round(epoch() - rec.enterEpoch), distance, changed: delta.map(key => key + ':' + (previous[key] ?? '-') + '→' + (current[key] ?? '-')) })
              if (distance > 1 && rec.away.length < 12) {
                const changed = Object.keys({ ...previous, ...current }).filter(key => previous[key] !== current[key]).map(key => `${key}:${previous[key] ?? '-'}→${current[key] ?? '-'}`)
                rec.away.push({ at: Math.round(epoch() - rec.enterEpoch), distance, changed })
              }
              previous = current
              requestAnimationFrame(tick)
            }
            requestAnimationFrame(tick)
          }, { text: `Probe question ${turn} about the retries`, turnIndex: turn })
          await startFrames(page)
          const profile = await startProfile(page)
          await composer.press('Enter')
          await page.waitForFunction(() => Boolean((window as any).__probeTurn.seen.lastChunk), undefined, { timeout: 60_000 })
          // The finish arrives 300 ms after the last chunk; then the DOM must go quiet.
          await page.waitForTimeout(1_500)
          const prof = await profile.stop()
          const frames = await stopFrames(page)
          const rec = await page.evaluate(() => { const r = (window as any).__probeTurn; r.stop = true; return JSON.parse(JSON.stringify({ ...r, stop: undefined })) })
          const main = await app.evaluate(() => JSON.parse(JSON.stringify((globalThis as any).__probeLive)))
          const rendererOrigin: number = await page.evaluate(() => performance.timeOrigin)
          const lastMutationEpoch = rendererOrigin + rec.lastMutation
          const startMono = rec.enter
          const tasks = await tasksBetween(page, startMono, startMono + 60_000)
          const shifts = await shiftsBetween(page, startMono, startMono + 60_000)
          const streamingTasks = await tasksBetween(page, main.firstChunk - rendererOrigin, main.lastChunk - rendererOrigin + 300)
          const finishTasks = await tasksBetween(page, main.finished - rendererOrigin, main.finished - rendererOrigin + 1_000)
          const from = (epoch: number): number => Math.round(epoch - rec.enterEpoch)
          const lag = (name: string): number => Math.round((rec.seen[name] ?? NaN) - (main[name] ?? NaN))
          emit(`chat turn: ${turn === 0 ? 'first' : 'second'}`, {
            enterToIpcMs: from(main.sendReceived),
            enterToUserVisibleMs: from(rec.seen.user),
            enterToFirstTokenMs: from(rec.seen.firstChunk),
            firstTokenLagMs: lag('firstChunk'),
            toolRowLagMs: [lag('tool0'), lag('tool5')],
            approvalLagMs: lag('approval'),
            tokenLagMs: ['mk0', 'mk2', 'mk4', 'mk5'].map(lag),
            lastTokenLagMs: lag('lastChunk'),
            finishToQuietMs: Math.round(lastMutationEpoch - main.finished),
            streamMs: Math.round(main.lastChunk - main.firstChunk),
            chunks: main.chunks, renderedTextChanges: rec.textLengths, mutations: rec.mutations,
            frames, longTasks: tasks, streamingLongTasks: streamingTasks, finishLongTasks: finishTasks, layoutShift: shifts, scrollAway: rec.away, sizeChanges: rec.early ?? [], profile: prof
          })
          await settle(page)
        })
      }
    } finally {
      await stop(app, pid)
    }
  })

  test('probe: end-of-turn scroll jump attribution (thread-jitter replica)', async () => {
    test.setTimeout(4 * 60_000)
    const root = mkdtempSync(join(tmpdir(), 'oxe-probe-jitter-'))
    const repo = join(root, 'repo')
    const { app, page, pid } = await launch(join(root, 'oxespace.sqlite3'))
    try {
      await setWindowSize(app, 1280, 800)
      await installThreadFixtures(app, repo)
      await createWorkspace(page, repo, 1)
      await openChatHome(app, page, repo)
      await installRendererProbe(page)
      const apply =(state: { status: string; events: unknown[]; extra?: Record<string, unknown> }): Promise<void> =>
        app.evaluate((_context, payload) => { (globalThis as any).applyThreadState(payload) }, { title: 'Retries', provider: 'claude', ...state })
      let base = history('j', 120)
      await apply({ status: 'idle', events: base })
      await page.locator('.thread-view').filter({ hasText: 'END-j' }).waitFor({ timeout: 15_000 })
      await page.waitForTimeout(800)
      const results: Array<{ frames: number; away: unknown[] }> = []
      for (let repeat = 0; repeat < 4; repeat++) {
        const prompt = { type: 'message', id: `u-live-${repeat}`, role: 'user', text: `Add jitter to the retries (${repeat}).` }
        const turns = [{ id: `turn-live-${repeat}`, nativeId: 'n', sequence: 1, startedAt: NOW, status: 'running', configuration: {} }]
        await apply({ status: 'running', events: [...base, prompt], extra: { turns, connection: { state: 'connected', attempt: 0, changedAt: NOW, lastNativeSignalAt: NOW } } })
        await page.waitForTimeout(500)
        await page.evaluate(() => {
          const w = window as any
          const timeline = document.querySelector('.thread-timeline') as HTMLElement
          const rec = { frames: 0, away: [] as any[], stop: false, log: [] as string[] }
          w.__probeJitter = rec
          const sizes = (): Record<string, number> => {
            const out: Record<string, number> = { sh: timeline.scrollHeight, ch: timeline.clientHeight, st: Math.round(timeline.scrollTop) }
            const composer = document.querySelector('textarea[data-thread-composer]') as HTMLElement | null
            out.ta = composer?.clientHeight ?? 0
            const dock = document.querySelector('[data-ui="composer"]') as HTMLElement | null
            out.dock = dock ? Math.round(dock.getBoundingClientRect().height * 10) / 10 : 0
            const space = timeline.querySelector('.thread-virtual-space') as HTMLElement | null
            out.space = space ? Math.round(space.getBoundingClientRect().height * 10) / 10 : 0
            for (const row of [...timeline.querySelectorAll('.thread-virtual-row')].slice(-3) as HTMLElement[]) out[`row${row.getAttribute('data-row-index')}`] = Math.round(row.getBoundingClientRect().height * 10) / 10
            const sticky = document.querySelector('[data-ui="sticky-prompt-bar"]') as HTMLElement | null
            out.sticky = sticky ? Math.round(sticky.getBoundingClientRect().height) : 0
            return out
          }
          // DOM changes per frame: what the frame that left the bottom did (class and node changes in the timeline).
          let pending: string[] = []
          const describe = w.__probe?.describe ?? ((n: Node) => n.nodeName)
          const observer = new MutationObserver(list => {
            for (const m of list) {
              if (pending.length > 12) break
              if (m.type === 'attributes') pending.push(`attr:${m.attributeName}@${describe(m.target)}`)
              else if (m.type === 'childList') pending.push(`nodes:+${m.addedNodes.length}-${m.removedNodes.length}@${describe(m.target)}`)
            }
          })
          observer.observe(document.querySelector('.thread-view') as HTMLElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'data-state', 'data-status', 'hidden', 'data-total-rows'] })
          let previous = sizes()
          const tick = (): void => {
            if (rec.stop) { observer.disconnect(); return }
            rec.frames++
            const current = sizes()
            const distance = Math.round(timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight)
            if (distance > 1 && rec.away.length < 10) {
              const changed = Object.keys({ ...previous, ...current }).filter(key => previous[key] !== current[key]).map(key => `${key}:${previous[key] ?? '-'}→${current[key] ?? '-'}`)
              rec.away.push({ frame: rec.frames, distance, changed, dom: pending.slice(0, 10) })
            }
            pending = []
            previous = current
            requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        })
        const live: unknown[] = [prompt]
        for (let step = 0; step < 6; step++) {
          live.push({ type: 'tool', id: `live-tool-${repeat}-${step}`, name: 'commandExecution', state: 'completed', detail: `npm test -- part ${step}`, output: 'ok', exitCode: 0 })
          await apply({ status: 'running', events: [...base, ...live], extra: { turns } })
          await page.waitForTimeout(120)
        }
        const finished = [...base, ...live, { type: 'message', id: `a-live-${repeat}`, role: 'assistant', text: `Done: retries now back off with jitter.\n\n${CODE}` }, { type: 'completed', status: 'completed' }]
        const finishAt = await now(page)
        await apply({ status: 'idle', events: finished, extra: { turns: [{ ...turns[0], status: 'completed' }], lastTurnStatus: 'completed' } })
        await page.waitForTimeout(900)
        const rec = await page.evaluate(() => { const r = (window as any).__probeJitter; r.stop = true; return { frames: r.frames, away: r.away } })
        const shifts = await page.evaluate(([a, b]) => (window as any).__probe?.shiftsBetween(a, b) ?? null, [finishAt, finishAt + 1_000] as const)
        results.push(rec)
        emit('chat jitter: turn finishes', { repeat, frames: rec.frames, framesAway: rec.away.length, maxDistance: rec.away.reduce((a: number, x: any) => Math.max(a, x.distance), 0), away: rec.away, layoutShiftAfterFinish: shifts })
        base = finished
        await page.waitForTimeout(400)
      }
      emit('chat jitter: summary', { repeats: results.length, repeatsWithJump: results.filter(r => r.away.length > 0).length, framesAway: results.reduce((a, r) => a + r.away.length, 0) })
    } finally {
      await stop(app, pid)
    }
  })

  test('probe: transitions Code, chat and workspaces, 25 round trips, memory growth', async () => {
    test.setTimeout(10 * 60_000)
    const root = mkdtempSync(join(tmpdir(), 'oxe-probe-rt-'))
    const alpha = join(root, 'alpha-repo')
    const beta = join(root, 'beta-repo')
    const { app, page, pid } = await launch(join(root, 'oxespace.sqlite3'))
    try {
      await installThreadFixtures(app, alpha)
      await createWorkspace(page, alpha, 4)
      await createWorkspace(page, beta, 1)
      await page.getByTestId('sidebar-workspace-item').filter({ hasText: 'alpha-repo' }).getByTestId('sidebar-workspace-select').click()
      await page.locator('[data-testid="sidebar-workspace-item"][data-active]').filter({ hasText: 'alpha-repo' }).waitFor({ timeout: 10_000 })
      // Some scrollback in every alpha terminal, so a repaint has something to draw.
      for (const paneId of await activePaneIds(page)) await writeTerminal(page, paneId, 'node -e "for(let i=0;i<4000;i++)console.log(\'line \'+i+\' \'+\'x\'.repeat(80))"\r')
      await page.waitForTimeout(4_000)
      await openChatHome(app, page, alpha)
      await installRendererProbe(page)
      await installProbeThreads(app, alpha, [{ id: 'e2e-thread', title: 'Probe home', events: 4 }, { id: 'probe-a', title: 'Probe A', events: 500 }, { id: 'probe-b', title: 'Probe B', events: 500 }], null)
      await threadRow(page, 'probe-b').waitFor({ state: 'visible', timeout: 20_000 })
      await openThread(page, 'probe-a')
      await modeButton(page, 'code').click()
      await page.locator(`${ACTIVE_HOST} .xterm-screen`).first().waitFor({ state: 'visible', timeout: 10_000 })
      await settle(page)
      // Terminal mounts (xterm instances added to the DOM) and full thread reads, per transition kind.
      await page.evaluate(() => {
        const w = window as any
        w.__probeMounts = 0
        new MutationObserver(list => {
          for (const m of list) for (const node of m.addedNodes) {
            if (node instanceof Element && (node.classList.contains('xterm') || node.querySelector?.('.xterm'))) w.__probeMounts++
          }
        }).observe(document.body, { subtree: true, childList: true })
      })
      const mounts = (): Promise<number> => page.evaluate(() => (window as any).__probeMounts)
      const memory: Record<string, unknown> = { rt0: compactMemory(await sampleMemory(app, page)) }
      const times: Record<string, number[]> = { 'code→chat': [], 'chat→chat': [], 'chat→code': [], 'workspace→workspace': [] }
      const remounts: Record<string, number> = { 'code→chat': 0, 'chat→chat': 0, 'chat→code': 0, 'workspace→workspace': 0 }
      const refetch: Record<string, number> = { 'code→chat': 0, 'chat→chat': 0, 'chat→code': 0, 'workspace→workspace': 0 }
      const reads = async (): Promise<number> => Object.values(await threadReads(app)).reduce((a, x) => a + x.reads, 0)
      const timed = async (kind: string, checks: Parameters<typeof armInputTimerUntil>[1], act: () => Promise<void>): Promise<void> => {
        const m0 = await mounts()
        const r0 = await reads()
        await armInputTimerUntil(page, checks)
        await act()
        times[kind].push(await readInputTimer(page, 15_000))
        await settle(page, 3, 5_000)
        remounts[kind] += (await mounts()) - m0
        refetch[kind] += (await reads()) - r0
      }
      let current = 'probe-a'
      const errors: string[] = []
      for (let rt = 1; rt <= 25; rt++) {
        try {
          await timed('code→chat', [contentCheck(current)], () => modeButton(page, 'thread').click())
          const other = current === 'probe-a' ? 'probe-b' : 'probe-a'
          await timed('chat→chat', [contentCheck(other)], () => threadRow(page, other).click())
          current = other
          await timed('chat→code', [{ selector: `${ACTIVE_HOST} .xterm-screen`, visible: true }, { selector: `${ACTIVE_HOST} [data-testid="terminal-pane"]`, visible: true }], () => modeButton(page, 'code').click())
          for (const label of ['beta-repo', 'alpha-repo']) {
            await timed('workspace→workspace', [{ selector: '[data-testid="sidebar-workspace-item"][data-active]', text: label }, { selector: `${ACTIVE_HOST} .xterm-screen`, visible: true }],
              () => page.getByTestId('sidebar-workspace-item').filter({ hasText: label }).getByTestId('sidebar-workspace-select').click())
          }
        } catch (error) {
          errors.push(`rt${rt}: ${(error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, 160)}`)
          await modeButton(page, 'code').click().catch(() => undefined)
        }
        if (rt === 5 || rt === 15 || rt === 25) memory[`rt${rt}`] = compactMemory(await sampleMemory(app, page))
      }
      for (const kind of Object.keys(times)) emit(`transition: ${kind}`, { ...summary(times[kind]), first: Math.round((times[kind][0] ?? NaN) * 10) / 10, terminalMounts: remounts[kind], fullThreadReads: refetch[kind] })
      if (errors.length) emit('transition: errors', { errors: errors.slice(0, 6), count: errors.length })
      const growth = (key: 'totalMb' | 'rendererHeapMb' | 'mainHeapMb'): number => {
        const a = (memory.rt5 as any)?.[key]; const b = (memory.rt25 as any)?.[key]
        return Math.round(((b - a) / 20) * 100) / 100
      }
      emit('memory: round trips', { ...memory, growthPerRoundTrip: { totalMb: growth('totalMb'), rendererHeapMb: growth('rendererHeapMb'), mainHeapMb: growth('mainHeapMb') } })
    } finally {
      await stop(app, pid)
    }
  })
}

// This copy registers the probes itself (perf-probe/1.6.3 calls registerProbe163 from its own spec).
registerProbe163()
