/**
 * OXE-499 · Where the renderer's time goes with 8 terminals printing on screen, and the shared frame budget against
 * the scheduler without it. CI only, through manual-ops.yml `acceptance` with this file as `spec` (it is skipped
 * otherwise, so the nightly acceptance suite never runs it). Report only: the numbers are printed, never asserted; what
 * fails is a launch that measured nothing.
 *
 * Arms (OXESPACE_TERM_LEVERS, shared/terminal-levers.ts): `base` = H,Q (the 1.6.3 default), `budget` = the default of
 * this branch. Arms alternate every round on the same runner. Each launch opens a quiet workspace (1 pane) and a load
 * workspace (10 panes, 8 printing ~1 MB/s of ANSI text) and records, while the load runs:
 *  - which renderer each visible pane uses (WebGL canvas or DOM rows);
 *  - the renderer main thread for 4 s from a DevTools trace: self time by event (script, style, layout, paint, GC);
 *  - a 4 s CPU profile of the renderer: top functions by self time;
 *  - animation frame intervals and long tasks;
 *  - key echo in the idle pane and Ctrl K → first item, each sample in order (the first Ctrl K is the cold one);
 *  - the working set by process type before, at the peak, 10 s and 30 s after the load, and the renderer's JS heap.
 * Then one pane prints 30 MB alone (throughput). Lines: `[DIAG] …` and test-results/terminal-load-diag/results.json.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { armInputTimerUntil, readInputTimer } from '../helpers/input-timer'
import { launchForPerf } from '../helpers/perf-launch'
import { armEnv, forceKill } from '../helpers/pty-host'

/** Only when manual-ops.yml runs this very file (its job sets SPEC); the nightly acceptance suite skips it. */
const ENABLED = (process.env.SPEC ?? '').endsWith('PERF-terminal-load-diag.spec.ts')
const ROUNDS = 2
const ARMS = [{ name: 'base', levers: 'H,Q' }, { name: 'budget', levers: '' }]
const OUT = join(process.cwd(), 'test-results', 'terminal-load-diag')
const LOADERS = 8
const LOAD_SECONDS = 36
const LOAD_RATE = 1024 * 1024
const LOADER = `
const total = ${LOAD_RATE * LOAD_SECONDS}, seconds = ${LOAD_SECONDS}
const line = (n) => '\\x1b[3' + (n % 7 + 1) + 'm' + String(n).padStart(8, '0') + ' ' + 'load '.repeat(16) + '\\x1b[0m\\r\\n'
let sent = 0, n = 0
const start = Date.now()
const tick = () => {
  const due = Math.min(total, Math.round(total * (Date.now() - start) / (seconds * 1000)))
  let chunk = ''
  while (sent + chunk.length < due) chunk += line(n++)
  if (sent + chunk.length > total) chunk = chunk.slice(0, total - sent)
  sent += chunk.length
  process.stdout.write(chunk)
  if (sent >= total) { clearInterval(timer); setTimeout(() => process.exit(0), 200) }
}
const timer = setInterval(tick, 50)
`

type Mb = Record<string, number>
interface Launch {
  arm: string
  round: number
  renderers: { canvas: number; dom: number }
  trace: Array<{ name: string; selfMs: number }>
  traceWindowMs: number
  profile: Array<{ fn: string; selfMs: number }>
  frames: { n: number; p50: number; p95: number; max: number }
  longTasks: { n: number; totalMs: number; max: number }
  echoMs: number[]
  ctrlKMs: number[]
  loadMiBps: number
  singleMiBps: number | null
  mb: { before: Mb; peak: Mb; after10: Mb; after30: Mb }
  heapMb: { after10: number; after30gc: number }
  errors: string[]
}
const launches: Launch[] = []

async function memory(app: ElectronApplication): Promise<Mb> {
  const metrics = await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().map(m => ({ type: m.type, name: m.name ?? '', kb: m.memory.workingSetSize })))
  const out: Mb = { total: 0 }
  for (const m of metrics) {
    const key = m.type === 'Utility' ? `Utility:${m.name}` : m.type
    out[key] = (out[key] ?? 0) + m.kb / 1024
    out.total += m.kb / 1024
  }
  return out
}

async function createWorkspace(page: Page, root: string, panes: number): Promise<string[]> {
  mkdirSync(root, { recursive: true })
  await page.getByTestId('btn-new-workspace').click()
  await page.getByTestId('wizard-dir-input').fill(root)
  await page.getByTestId(`wizard-layout-card-${panes}`).click()
  await page.getByTestId('wizard-launch-btn').click()
  const host = page.locator('.workspace-host:not(.workspace-host-hidden)')
  await expect(host.getByTestId('terminal-pane')).toHaveCount(panes, { timeout: 60_000 })
  await expect(host.getByTestId('terminal-status-label').filter({ hasText: 'running' })).toHaveCount(panes, { timeout: 90_000 })
  return (await host.getByTestId('terminal-pane').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-pane-id') ?? ''))).filter(Boolean)
}

/** Self time per trace event on the renderer main thread over `ms`. */
async function traceMainThread(page: Page, ms: number): Promise<Array<{ name: string; selfMs: number }>> {
  const cdp = await page.context().newCDPSession(page)
  const events: Array<{ name: string; ph: string; ts: number; dur?: number; pid: number; tid: number; args?: { name?: string } }> = []
  cdp.on('Tracing.dataCollected', ({ value }) => { events.push(...(value as typeof events)) })
  const done = new Promise<void>(resolve => cdp.once('Tracing.tracingComplete', () => resolve()))
  await cdp.send('Tracing.start', { categories: 'devtools.timeline,v8,blink,disabled-by-default-devtools.timeline', transferMode: 'ReportEvents' } as never)
  await page.waitForTimeout(ms)
  await cdp.send('Tracing.end')
  await done
  await cdp.detach().catch(() => undefined)
  const main = events.filter(e => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain')
  const keys = new Set(main.map(e => `${e.pid}:${e.tid}`))
  const spans = events.filter(e => e.ph === 'X' && typeof e.dur === 'number' && keys.has(`${e.pid}:${e.tid}`)).sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0))
  const self = new Map<string, number>()
  const stack: Array<{ name: string; end: number; child: number; dur: number }> = []
  const close = (until: number): void => {
    while (stack.length && stack[stack.length - 1].end <= until) {
      const top = stack.pop()!
      self.set(top.name, (self.get(top.name) ?? 0) + Math.max(0, top.dur - top.child) / 1000)
      if (stack.length) stack[stack.length - 1].child += top.dur
    }
  }
  for (const span of spans) {
    close(span.ts)
    stack.push({ name: span.name, end: span.ts + (span.dur ?? 0), child: 0, dur: span.dur ?? 0 })
  }
  close(Number.POSITIVE_INFINITY)
  return [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([name, selfMs]) => ({ name, selfMs: Math.round(selfMs) }))
}

async function profileRenderer(page: Page, ms: number): Promise<Array<{ fn: string; selfMs: number }>> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Profiler.enable')
  await cdp.send('Profiler.setSamplingInterval', { interval: 1000 })
  await cdp.send('Profiler.start')
  await page.waitForTimeout(ms)
  const { profile } = await cdp.send('Profiler.stop') as { profile: { nodes: Array<{ id: number; callFrame: { functionName: string; url: string; lineNumber: number } }>; samples: number[]; timeDeltas: number[] } }
  await cdp.detach().catch(() => undefined)
  const byNode = new Map(profile.nodes.map(node => [node.id, node]))
  const self = new Map<string, number>()
  profile.samples.forEach((id, index) => {
    const frame = byNode.get(id)?.callFrame
    if (!frame) return
    const key = `${frame.functionName || '(anonymous)'} ${frame.url.split('/').pop() ?? ''}:${frame.lineNumber + 1}`
    self.set(key, (self.get(key) ?? 0) + (profile.timeDeltas[index] ?? 0) / 1000)
  })
  return [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([fn, selfMs]) => ({ fn, selfMs: Math.round(selfMs) }))
}

async function keyEcho(page: Page, paneId: string): Promise<number> {
  await page.evaluate((id) => {
    const scope = window as unknown as { __diagEcho?: { start: number | null; done: number | null; off: () => void } }
    scope.__diagEcho?.off()
    const echo = { start: null as number | null, done: null as number | null, off: () => undefined as void }
    const onKey = (event: KeyboardEvent): void => { if (echo.start === null && event.key === 'a') echo.start = event.timeStamp }
    const offData = window.oxe.terminal.onData(id, event => { if (echo.start !== null && echo.done === null && event.data.includes('a')) echo.done = performance.now() })
    window.addEventListener('keydown', onKey, true)
    echo.off = () => { offData(); window.removeEventListener('keydown', onKey, true) }
    scope.__diagEcho = echo
  }, paneId)
  await page.keyboard.press('a')
  await page.waitForFunction(() => (window as unknown as { __diagEcho: { done: number | null } }).__diagEcho.done !== null, undefined, { timeout: 10_000 })
  const ms = await page.evaluate(() => { const echo = (window as unknown as { __diagEcho: { start: number; done: number; off: () => void } }).__diagEcho; echo.off(); return echo.done - echo.start })
  await page.keyboard.press('Backspace')
  return ms
}

async function ctrlK(page: Page): Promise<number> {
  try {
    await armInputTimerUntil(page, [{ selector: '[cmdk-item], [role="dialog"] [role="option"]' }])
    await page.keyboard.press('Control+K')
    await page.locator('[role="dialog"] [role="combobox"]').waitFor({ state: 'visible', timeout: 3_000 })
    await page.keyboard.type('a')
    return await readInputTimer(page, 3_000)
  } finally {
    await page.keyboard.press('Escape')
    await page.locator('[role="dialog"] [role="combobox"]').waitFor({ state: 'hidden', timeout: 3_000 }).catch(() => page.keyboard.press('Escape'))
  }
}

const q = (values: number[], p: number): number => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] : NaN }

async function runArm(arm: { name: string; levers: string }, round: number): Promise<Launch> {
  const link = join(process.cwd(), 'e2e', 'out')
  if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
  const root = mkdtempSync(join(tmpdir(), `oxe-diag-${arm.name}-`))
  const loaderFile = join(root, 'load.cjs')
  writeFileSync(loaderFile, LOADER)
  const env = { ...armEnv('B', root), ...(arm.levers ? { OXESPACE_TERM_LEVERS: arm.levers } : {}) }
  const app = await launchForPerf(env)
  const child = app.process()
  const errors: string[] = []
  const launch: Launch = {
    arm: arm.name, round, renderers: { canvas: 0, dom: 0 }, trace: [], traceWindowMs: 4000, profile: [], frames: { n: 0, p50: NaN, p95: NaN, max: NaN },
    longTasks: { n: 0, totalMs: 0, max: 0 }, echoMs: [], ctrlKMs: [], loadMiBps: 0, singleMiBps: null,
    mb: { before: {}, peak: {}, after10: {}, after30: {} }, heapMb: { after10: NaN, after30gc: NaN }, errors
  }
  const attempt = async (label: string, run: () => Promise<void>): Promise<void> => { try { await run() } catch (error) { errors.push(`${label}: ${String(error).split('\n')[0].slice(0, 200)}`) } }
  try {
    const page = await app.firstWindow()
    await createWorkspace(page, join(root, 'quiet-repo'), 1)
    const load = await createWorkspace(page, join(root, 'load-repo'), 10)
    const loaders = load.slice(0, LOADERS)
    const idle = load[LOADERS]
    await page.waitForTimeout(3_000)
    launch.renderers = await page.evaluate(() => {
      const panes = Array.from(document.querySelectorAll('.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]'))
      let canvas = 0, dom = 0
      for (const pane of panes) { if (pane.querySelector('.xterm-screen canvas')) canvas++; else dom++ }
      return { canvas, dom }
    })
    launch.mb.before = await memory(app)
    await page.evaluate((ids) => {
      const scope = window as unknown as { __diag?: { bytes: number; frames: number[]; long: number[] } }
      const diag = { bytes: 0, frames: [] as number[], long: [] as number[] }
      scope.__diag = diag
      for (const id of ids) window.oxe.terminal.onData(id, event => { diag.bytes += event.data.length })
      try { new PerformanceObserver(list => { for (const e of list.getEntries()) diag.long.push(e.duration) }).observe({ type: 'longtask' }) } catch { /* unsupported */ }
      let last = 0
      const tick = (t: number): void => { if (last) diag.frames.push(t - last); last = t; requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
    }, loaders)
    for (const paneId of loaders) await page.evaluate(({ paneId, command }) => window.oxe.terminal.write({ paneId, data: command }), { paneId, command: `node "${loaderFile}"\r` })
    const startedAt = Date.now()
    const peak: Mb = {}
    const sampler = setInterval(() => { void memory(app).then(now => { for (const [k, v] of Object.entries(now)) peak[k] = Math.max(peak[k] ?? 0, v) }).catch(() => undefined) }, 1000)
    await page.waitForTimeout(2_500)
    const bytes0 = await page.evaluate(() => (window as unknown as { __diag: { bytes: number } }).__diag.bytes)
    const t0 = Date.now()
    await attempt('trace', async () => { launch.trace = await traceMainThread(page, 4_000) })
    await attempt('profile', async () => { launch.profile = await profileRenderer(page, 4_000) })
    await page.locator(`[data-testid="terminal-pane"][data-pane-id="${idle}"]`).click({ timeout: 5_000 })
    for (let i = 0; i < 8; i++) await attempt(`echo ${i}`, async () => { launch.echoMs.push(Math.round(await keyEcho(page, idle))) })
    for (let i = 0; i < 4; i++) await attempt(`ctrl k ${i}`, async () => { launch.ctrlKMs.push(Math.round(await ctrlK(page))) })
    const bytes1 = await page.evaluate(() => (window as unknown as { __diag: { bytes: number } }).__diag.bytes)
    launch.loadMiBps = (bytes1 - bytes0) / 2 ** 20 / ((Date.now() - t0) / 1000)
    const stats = await page.evaluate(() => { const d = (window as unknown as { __diag: { frames: number[]; long: number[] } }).__diag; return { frames: d.frames.slice(), long: d.long.slice() } })
    launch.frames = { n: stats.frames.length, p50: Math.round(q(stats.frames, 0.5)), p95: Math.round(q(stats.frames, 0.95)), max: Math.round(Math.max(...stats.frames)) }
    launch.longTasks = { n: stats.long.length, totalMs: Math.round(stats.long.reduce((a, b) => a + b, 0)), max: Math.round(Math.max(0, ...stats.long)) }
    while (Date.now() - startedAt < (LOAD_SECONDS + 4) * 1000) await page.waitForTimeout(1000)
    let last = -1, now = await page.evaluate(() => (window as unknown as { __diag: { bytes: number } }).__diag.bytes)
    while (Date.now() - startedAt < (LOAD_SECONDS + 40) * 1000 && now !== last) { await page.waitForTimeout(1000); last = now; now = await page.evaluate(() => (window as unknown as { __diag: { bytes: number } }).__diag.bytes) }
    clearInterval(sampler)
    launch.mb.peak = peak
    await page.waitForTimeout(10_000)
    launch.mb.after10 = await memory(app)
    await attempt('heap', async () => {
      const cdp = await page.context().newCDPSession(page)
      launch.heapMb.after10 = Math.round((await cdp.send('Runtime.getHeapUsage')).usedSize / 2 ** 20)
      await page.waitForTimeout(20_000)
      launch.mb.after30 = await memory(app)
      await cdp.send('HeapProfiler.collectGarbage')
      launch.heapMb.after30gc = Math.round((await cdp.send('Runtime.getHeapUsage')).usedSize / 2 ** 20)
      await cdp.detach()
    })
    await attempt('single pane', async () => {
      const total = 30 * 1024 * 1024
      await page.evaluate((id) => {
        const s = { bytes: 0, last: 0 }
        window.oxe.terminal.onData(id, d => { s.bytes += d.data.length; s.last = performance.now() })
        ;(window as unknown as { __tp: typeof s }).__tp = s
      }, loaders[0])
      const cmd = `node -e "const l='x'.repeat(118)+'\\r\\n';let s=0;const t=${total};const w=()=>{let ok=true;while(s<t&&ok){ok=process.stdout.write(l.repeat(512));s+=l.length*512}if(s<t)process.stdout.once('drain',w)};w()"\r`
      const start = await page.evaluate(({ id, cmd }) => { window.oxe.terminal.write({ paneId: id, data: cmd }); return performance.now() }, { id: loaders[0], cmd })
      const deadline = Date.now() + 90_000
      let prev = -1
      while (Date.now() < deadline) {
        const b = await page.evaluate(() => (window as unknown as { __tp: { bytes: number } }).__tp.bytes)
        if (b >= total * 0.98 || (b === prev && b > total * 0.5)) break
        prev = b
        await page.waitForTimeout(1000)
      }
      const tp = await page.evaluate(() => (window as unknown as { __tp: { bytes: number; last: number } }).__tp)
      launch.singleMiBps = (tp.bytes / 2 ** 20) / ((tp.last - start) / 1000)
    })
    return launch
  } finally {
    await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 5_000))])
    forceKill(child)
  }
}

test.describe.serial('OXE-499 terminal load diagnosis', () => {
  test.skip(!ENABLED, 'diagnosis only: manual-ops.yml acceptance with spec=e2e/acceptance/PERF-terminal-load-diag.spec.ts')

  test('OXE-499 renderer time and the frame budget under the perf-load scenario', async () => {
    test.setTimeout(ROUNDS * ARMS.length * 6 * 60_000)
    mkdirSync(OUT, { recursive: true })
    for (let round = 1; round <= ROUNDS; round++) {
      const order = round % 2 ? ARMS : [...ARMS].reverse()
      for (const arm of order) {
        const launch = await runArm(arm, round)
        launches.push(launch)
        console.log(`[DIAG] ${JSON.stringify(launch)}`)
        writeFileSync(join(OUT, 'results.json'), JSON.stringify(launches, null, 2))
      }
    }
    for (const arm of ARMS) {
      const rows = launches.filter(launch => launch.arm === arm.name)
      const echo = rows.flatMap(row => row.echoMs), ctrl = rows.flatMap(row => row.ctrlKMs)
      console.log(`[DIAG] ${arm.name}: echo p50/p95 ${q(echo, 0.5)}/${q(echo, 0.95)} ms; Ctrl K p50/p95 ${q(ctrl, 0.5)}/${q(ctrl, 0.95)} ms; frames p50 ${rows.map(r => r.frames.p50).join('/')} ms; load ${rows.map(r => r.loadMiBps.toFixed(1)).join('/')} MiB/s; single ${rows.map(r => r.singleMiBps?.toFixed(1)).join('/')} MiB/s`)
      expect(echo.length, `${arm.name}: key echo measured`).toBeGreaterThan(0)
    }
  })
})
