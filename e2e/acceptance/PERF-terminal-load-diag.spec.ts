/**
 * OXE-499 · Scratch diagnosis, removed before the card closes. CI only, through manual-ops.yml `acceptance` with this
 * file as `spec` (skipped otherwise, so the nightly acceptance suite never runs it). Report only: numbers are printed.
 *
 * Arms (OXESPACE_TERM_LEVERS): base = H,Q (1.6.3), F = the branch default (H,Q,F), FA = H,Q,F,A (ACK on arrival),
 * noH = Q,F (panes never park). Per launch, in a 4-pane workspace next to a 1-pane one:
 *  - flood: one pane prints 16 MiB as fast as the PTY takes it: MiB/s reaching the window, frame interval p95 and the
 *    longest frame meanwhile, time from the last byte until 5 calm frames; then key echo in another pane under 24 MiB;
 *  - round trips: OxeCode → OxeChat → OxeCode → other workspace → back, 25 times; every process's working set and
 *    private bytes (main and renderer collected first) at round trip 5 and 25.
 * Lines: `[DIAG2] …` and test-results/terminal-load-diag/results.json.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchForPerf } from '../helpers/perf-launch'
import { armEnv, forceKill } from '../helpers/pty-host'
import { modeButton } from '../helpers/modes'

const ENABLED = (process.env.SPEC ?? '').endsWith('PERF-terminal-load-diag.spec.ts')
const ROUNDS = 2
const ARMS = [{ name: 'base', levers: 'H,Q' }, { name: 'F', levers: '' }, { name: 'FA', levers: 'H,Q,F,A' }, { name: 'noH', levers: 'Q,F' }]
const OUT = join(process.cwd(), 'test-results', 'terminal-load-diag')
const HOST = '.workspace-host:not(.workspace-host-hidden)'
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

type Procs = Record<string, { ws: number; priv: number }>
interface Launch {
  arm: string
  round: number
  flood: { mibps: number; frameP95: number; longest: number; settleMs: number } | null
  echoUnderFlood: number[]
  rt: { rt5: Procs; rt25: Procs; perRtWs: Record<string, number>; perRtPriv: Record<string, number>; mainHeap5: number; mainHeap25: number } | null
  errors: string[]
}
const launches: Launch[] = []
const q = (xs: number[], p: number): number => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] : NaN }

async function processes(app: ElectronApplication, page: Page): Promise<{ procs: Procs; mainHeap: number }> {
  try { const cdp = await page.context().newCDPSession(page); await cdp.send('HeapProfiler.collectGarbage'); await cdp.detach() } catch { /* no CDP */ }
  const out = await app.evaluate(({ app: electronApp }) => {
    try {
      const host = process as unknown as { getBuiltinModule: (id: string) => unknown }
      const builtin = (id: string): unknown => host.getBuiltinModule(id)
      ;(builtin('node:v8') as { setFlagsFromString: (flags: string) => void }).setFlagsFromString('--expose_gc')
      ;((builtin('node:vm') as { runInNewContext: (code: string) => () => void }).runInNewContext('gc'))()
    } catch { /* no gc */ }
    return { heap: process.memoryUsage().heapUsed / 1048576, metrics: electronApp.getAppMetrics().map(m => ({ key: m.type === 'Utility' ? `Utility:${m.name ?? ''}` : m.type, ws: m.memory.workingSetSize / 1024, priv: (m.memory.privateBytes ?? 0) / 1024 })) }
  })
  const procs: Procs = {}
  for (const m of out.metrics) {
    const entry = procs[m.key] ?? { ws: 0, priv: 0 }
    entry.ws = Math.round((entry.ws + m.ws) * 10) / 10
    entry.priv = Math.round((entry.priv + m.priv) * 10) / 10
    procs[m.key] = entry
  }
  return { procs, mainHeap: Math.round(out.heap * 10) / 10 }
}

async function createWorkspace(page: Page, root: string, panes: number): Promise<string[]> {
  mkdirSync(root, { recursive: true })
  await page.getByTestId('btn-new-workspace').click()
  await page.getByTestId('wizard-dir-input').fill(root)
  await page.getByTestId(`wizard-layout-card-${panes}`).click()
  await page.getByTestId('wizard-launch-btn').click()
  const host = page.locator(HOST)
  await expect(host.getByTestId('terminal-pane')).toHaveCount(panes, { timeout: 60_000 })
  await expect(host.getByTestId('terminal-status-label').filter({ hasText: 'running' })).toHaveCount(panes, { timeout: 90_000 })
  return (await host.getByTestId('terminal-pane').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-pane-id') ?? ''))).filter(Boolean)
}

async function keyEcho(page: Page, paneId: string): Promise<number> {
  await page.evaluate((id) => {
    const scope = window as unknown as { __d2Echo?: { start: number | null; done: number | null; off: () => void } }
    scope.__d2Echo?.off()
    const echo = { start: null as number | null, done: null as number | null, off: () => undefined as void }
    const onKey = (event: KeyboardEvent): void => { if (echo.start === null && event.key === 'a') echo.start = event.timeStamp }
    const offData = window.oxe.terminal.onData(id, event => { if (echo.start !== null && echo.done === null && event.data.includes('a')) echo.done = performance.now() })
    window.addEventListener('keydown', onKey, true)
    echo.off = () => { offData(); window.removeEventListener('keydown', onKey, true) }
    scope.__d2Echo = echo
  }, paneId)
  await page.keyboard.press('a')
  try {
    await page.waitForFunction(() => (window as unknown as { __d2Echo: { done: number | null } }).__d2Echo.done !== null, undefined, { timeout: 10_000 })
    return await page.evaluate(() => { const e = (window as unknown as { __d2Echo: { start: number; done: number; off: () => void } }).__d2Echo; e.off(); return e.done - e.start })
  } finally { await page.keyboard.press('Backspace') }
}

/** Starts counting a pane's bytes and the window's frames; returns a reader. */
async function watch(page: Page, paneId: string): Promise<void> {
  await page.evaluate((id) => {
    const w = window as unknown as { __d2?: { bytes: number; first: number; done: number; tail: string; frames: number[]; last: number; on: boolean; off: () => void } }
    w.__d2?.off()
    const s = { bytes: 0, first: 0, done: 0, tail: '', frames: [] as number[], last: 0, on: true, off: () => undefined as void }
    const offData = window.oxe.terminal.onData(id, event => {
      if (!s.first) s.first = performance.now()
      s.bytes += event.data.length
      if (!s.done) { const text = s.tail + event.data; if (text.includes('__FLOOD_DONE__')) s.done = performance.now(); s.tail = text.slice(-32) }
    })
    const tick = (t: number): void => { if (!s.on) return; if (s.last) s.frames.push(t - s.last); s.last = t; requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
    s.off = () => { s.on = false; offData() }
    w.__d2 = s
  }, paneId)
}

async function runArm(arm: { name: string; levers: string }, round: number): Promise<Launch> {
  const link = join(process.cwd(), 'e2e', 'out')
  if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
  const root = mkdtempSync(join(tmpdir(), `oxe-d2-${arm.name}-`))
  const flood = join(root, 'flood.cjs')
  writeFileSync(flood, FLOOD)
  const env = { ...armEnv('B', root), ...(arm.levers ? { OXESPACE_TERM_LEVERS: arm.levers } : {}) }
  const app = await launchForPerf(env)
  const child = app.process()
  const launch: Launch = { arm: arm.name, round, flood: null, echoUnderFlood: [], rt: null, errors: [] }
  const attempt = async (label: string, run: () => Promise<void>): Promise<void> => { try { await run() } catch (error) { launch.errors.push(`${label}: ${String(error).split('\n')[0].slice(0, 200)}`) } }
  try {
    const page = await app.firstWindow()
    await createWorkspace(page, join(root, 'beta-repo'), 1)
    const alpha = await createWorkspace(page, join(root, 'alpha-repo'), 4)
    const [busy, idle] = alpha
    await page.waitForTimeout(4_000)
    await attempt('flood', async () => {
      await watch(page, busy)
      await page.evaluate(({ id, cmd }) => { void window.oxe.terminal.write({ paneId: id, data: cmd }) }, { id: busy, cmd: `node "${flood}" 16\r` })
      await page.waitForFunction(() => (window as unknown as { __d2: { done: number } }).__d2.done > 0, undefined, { timeout: 120_000, polling: 200 })
      const doneAt = await page.evaluate(() => (window as unknown as { __d2: { done: number } }).__d2.done)
      const settled = await page.evaluate(async () => await new Promise<number>(resolve => { let quiet = 0, last = performance.now(); const tick = (t: number): void => { quiet = t - last < 25 ? quiet + 1 : 0; last = t; if (quiet >= 5) resolve(t); else requestAnimationFrame(tick) }; requestAnimationFrame(tick) }))
      const s = await page.evaluate(() => { const d = (window as unknown as { __d2: { bytes: number; first: number; done: number; frames: number[]; off: () => void } }).__d2; d.off(); return { bytes: d.bytes, first: d.first, done: d.done, frames: d.frames.slice() } })
      launch.flood = { mibps: Math.round(s.bytes / 1048576 / ((s.done - s.first) / 1000) * 100) / 100, frameP95: Math.round(q(s.frames, 0.95) * 10) / 10, longest: Math.round(Math.max(0, ...s.frames)), settleMs: Math.round(settled - doneAt) }
    })
    await attempt('echo under flood', async () => {
      await page.locator(`[data-testid="terminal-pane"][data-pane-id="${idle}"]`).click()
      await watch(page, busy)
      await page.evaluate(({ id, cmd }) => { void window.oxe.terminal.write({ paneId: id, data: cmd }) }, { id: busy, cmd: `node "${flood}" 24\r` })
      for (let i = 0; i < 12; i++) {
        const done = await page.evaluate(() => (window as unknown as { __d2: { done: number } }).__d2.done > 0)
        if (done) break
        launch.echoUnderFlood.push(Math.round(await keyEcho(page, idle)))
        await page.waitForTimeout(150)
      }
      await page.waitForFunction(() => (window as unknown as { __d2: { done: number } }).__d2.done > 0, undefined, { timeout: 120_000, polling: 200 })
      await page.evaluate(() => (window as unknown as { __d2: { off: () => void } }).__d2.off())
    })
    await attempt('round trips', async () => {
      for (const id of alpha) await page.evaluate(({ id, cmd }) => { void window.oxe.terminal.write({ paneId: id, data: cmd }) }, { id, cmd: 'node -e "for(let i=0;i<4000;i++)console.log(\'line \'+i+\' \'+\'x\'.repeat(80))"\r' })
      await page.waitForTimeout(4_000)
      const select = async (label: string): Promise<void> => {
        await page.getByTestId('sidebar-workspace-item').filter({ hasText: label }).getByTestId('sidebar-workspace-select').click({ timeout: 5_000 })
        await page.locator('[data-testid="sidebar-workspace-item"][data-active]').filter({ hasText: label }).waitFor({ timeout: 10_000 })
      }
      let rt5: Awaited<ReturnType<typeof processes>> | null = null
      let rt25: Awaited<ReturnType<typeof processes>> | null = null
      for (let rt = 1; rt <= 25; rt++) {
        try {
          await modeButton(page, 'thread').click({ timeout: 5_000 })
          await page.waitForTimeout(400)
          await modeButton(page, 'code').click({ timeout: 5_000 })
          await page.locator(`${HOST} .xterm-screen`).first().waitFor({ state: 'visible', timeout: 10_000 })
          await page.waitForTimeout(300)
          await select('beta-repo')
          await page.waitForTimeout(200)
          await select('alpha-repo')
          await page.waitForTimeout(300)
        } catch (error) { launch.errors.push(`rt${rt}: ${String(error).split('\n')[0].slice(0, 160)}`); await modeButton(page, 'code').click().catch(() => undefined) }
        if (rt === 5) rt5 = await processes(app, page)
        if (rt === 25) rt25 = await processes(app, page)
      }
      if (rt5 && rt25) {
        const perRtWs: Record<string, number> = {}, perRtPriv: Record<string, number> = {}
        for (const key of Object.keys(rt25.procs)) {
          perRtWs[key] = Math.round(((rt25.procs[key].ws - (rt5.procs[key]?.ws ?? 0)) / 20) * 100) / 100
          perRtPriv[key] = Math.round(((rt25.procs[key].priv - (rt5.procs[key]?.priv ?? 0)) / 20) * 100) / 100
        }
        const total = (p: Procs, k: 'ws' | 'priv'): number => Object.values(p).reduce((a, x) => a + x[k], 0)
        perRtWs.total = Math.round(((total(rt25.procs, 'ws') - total(rt5.procs, 'ws')) / 20) * 100) / 100
        perRtPriv.total = Math.round(((total(rt25.procs, 'priv') - total(rt5.procs, 'priv')) / 20) * 100) / 100
        launch.rt = { rt5: rt5.procs, rt25: rt25.procs, perRtWs, perRtPriv, mainHeap5: rt5.mainHeap, mainHeap25: rt25.mainHeap }
      }
    })
    return launch
  } finally {
    await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 5_000))])
    forceKill(child)
  }
}

test.describe.serial('OXE-499 terminal diagnosis, round 2', () => {
  test.skip(!ENABLED, 'diagnosis only: manual-ops.yml acceptance with spec=e2e/acceptance/PERF-terminal-load-diag.spec.ts')

  test('OXE-499 flood throughput and round-trip memory by lever', async () => {
    test.setTimeout(ROUNDS * ARMS.length * 6 * 60_000)
    mkdirSync(OUT, { recursive: true })
    for (let round = 1; round <= ROUNDS; round++) {
      const order = round % 2 ? ARMS : [...ARMS].reverse()
      for (const arm of order) {
        const launch = await runArm(arm, round)
        launches.push(launch)
        console.log(`[DIAG2] ${JSON.stringify(launch)}`)
        writeFileSync(join(OUT, 'results.json'), JSON.stringify(launches, null, 2))
      }
    }
    expect(launches.some(launch => launch.flood !== null), 'a flood was measured').toBe(true)
  })
})
