/**
 * OXE-507 · Profile of opening a workspace with many terminal panes (manual-ops.yml operation=acceptance, spec_ref =
 * oxe-perf-f-pane-open, product_ref = the build under test, v1.6.2 included). Report only: nothing fails on a number.
 *
 * It repeats PERF-163's scenario (e2e/perf/probe-163.ts, "workspace open"): a 1-pane base workspace, then two 8-pane
 * workspaces made through the wizard (`first`, `second`; the second opens while the first stays mounted and hidden), and
 * prints one line per open:
 *   [PANE-OPEN] {"sample":"second",...}
 * with the renderer's long tasks, the renderer CPU profile cut into its busy stretches (top inclusive and self frames,
 * with the minified source around each frame), every pane's timeline (mounted, starting, running, first byte, WebGL
 * canvas), the main process's terminal:* IPC handler times and its event-loop stalls. Real PTYs, no provider CLI.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchForPerf, packagedExecutable } from '../helpers/perf-launch'

/* eslint-disable @typescript-eslint/no-explicit-any */

const ACTIVE_HOST = '.workspace-host:not(.workspace-host-hidden)'
const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i
const PANES = Number(process.env.PANE_OPEN_PANES || 8)

function emit(data: Record<string, unknown>): void {
  console.log(`[PANE-OPEN] ${JSON.stringify({ os: process.platform, packaged: Boolean(packagedExecutable()), ...data })}`)
}

function ensureOutJunction(): void {
  if (packagedExecutable()) return
  const link = join(process.cwd(), 'e2e', 'out')
  if (existsSync(link)) return
  try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ }
}

function cleanEnv(dbPath: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !INHERITED.test(key)) env[key] = value
  return { ...env, TZ: 'UTC', OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: dbPath }
}

async function stop(app: ElectronApplication, pid?: number): Promise<void> {
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 5_000))])
  if (!pid) return
  try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ }
}

async function leaveFirstRun(page: Page): Promise<void> {
  const firstRun = page.getByTestId('first-run')
  if (await firstRun.isVisible().catch(() => false)) {
    await firstRun.getByRole('button', { name: /^OxeCode\b/ }).click({ timeout: 5_000 }).catch(() => undefined)
  }
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Main process: terminal:* IPC handler times and event-loop stalls                                                  */
/* ---------------------------------------------------------------------------------------------------------------- */

async function instrumentMain(app: ElectronApplication): Promise<string> {
  return app.evaluate(({ ipcMain }) => {
    const g = globalThis as any
    if (g.__laneF) return 'already'
    const state = { ipc: [] as any[], stalls: [] as any[], last: Date.now(), on: true }
    g.__laneF = state
    const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: any[]) => any> | undefined
    let wrapped = 0
    if (handlers && typeof handlers.forEach === 'function') {
      for (const [channel, fn] of [...handlers.entries()]) {
        if (!/^terminal[:.]/.test(channel)) continue
        handlers.set(channel, async (event: any, ...args: any[]) => {
          const t0 = Date.now()
          const paneId = args[0] && typeof args[0] === 'object' ? args[0].paneId : typeof args[0] === 'string' ? args[0] : undefined
          try { return await fn(event, ...args) } finally { state.ipc.push({ ch: channel, pane: paneId, t0, ms: Date.now() - t0 }) }
        })
        wrapped++
      }
    }
    const tick = (): void => {
      const now = Date.now()
      const lag = now - state.last - 10
      if (lag > 30) state.stalls.push({ at: state.last + 10, ms: lag })
      state.last = now
      if (state.on) setTimeout(tick, 10)
    }
    setTimeout(tick, 10)
    return `wrapped=${wrapped}`
  })
}

async function readMain(app: ElectronApplication, from: number, to: number): Promise<{ ipc: any[]; stalls: any[] }> {
  return app.evaluate((_electron, [a, b]) => {
    const s = (globalThis as any).__laneF
    if (!s) return { ipc: [], stalls: [] }
    return { ipc: s.ipc.filter((x: any) => x.t0 >= a && x.t0 <= b), stalls: s.stalls.filter((x: any) => x.at >= a && x.at <= b) }
  }, [from, to] as const)
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Renderer: long tasks and per-pane timeline                                                                       */
/* ---------------------------------------------------------------------------------------------------------------- */

async function installRendererProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as any
    if (w.__laneF) return
    const probe: any = { longTasks: [] as Array<{ start: number; dur: number }>, console: [] as any[] }
    try {
      new PerformanceObserver(list => { for (const e of list.getEntries()) probe.longTasks.push({ start: e.startTime, dur: e.duration }) }).observe({ type: 'longtask', buffered: true })
    } catch { /* no long task timing */ }
    w.__laneF = probe
  })
}

/** Watches the host that replaces the active one: every pane's mount, status changes, first byte and canvases. */
async function armPaneTimeline(page: Page): Promise<void> {
  await page.evaluate((host) => {
    const w = window as any
    const before = document.querySelector(host)
    const wall = (): number => performance.timeOrigin + performance.now()
    const state: any = { panes: {} as Record<string, any>, hiddenCanvases: [] as any[], done: false }
    w.__laneFTimeline = state
    const deadline = performance.now() + 60_000
    const check = (): void => {
      const rootEl = document.querySelector(host)
      if (rootEl && rootEl !== before) {
        for (const pane of rootEl.querySelectorAll('[data-testid="terminal-pane"]')) {
          const id = pane.getAttribute('data-pane-id') || ''
          if (!id) continue
          let p = state.panes[id]
          if (!p) {
            p = state.panes[id] = { mounted: wall(), status: [] as any[], firstByte: 0, canvas: 0 }
            try {
              const off = w.oxe?.terminal?.onData?.(id, () => { if (!p.firstByte) { p.firstByte = wall(); try { off?.() } catch { /* */ } } })
            } catch { /* other signature */ }
          }
          const label = pane.querySelector('[data-testid="terminal-status-label"]')?.textContent?.trim() || ''
          const lastStatus = p.status[p.status.length - 1]
          if (label && (!lastStatus || lastStatus[0] !== label)) p.status.push([label, wall()])
          if (!p.canvas && pane.querySelector('.xterm-screen canvas')) p.canvas = wall()
        }
      }
      const panes = Object.values(state.panes) as any[]
      const allRunning = panes.length > 0 && panes.every(p => p.status.some((s: any) => s[0] === 'running') && p.firstByte)
      if ((allRunning && panes.length >= (w.__laneFExpect || 1)) || performance.now() > deadline) {
        state.done = true
        state.hiddenCanvases = [...document.querySelectorAll('.workspace-host-hidden')].map(h => h.querySelectorAll('.xterm-screen canvas').length)
        state.activeCanvases = rootEl ? rootEl.querySelectorAll('.xterm-screen canvas').length : 0
        return
      }
      requestAnimationFrame(check)
    }
    requestAnimationFrame(check)
  }, ACTIVE_HOST)
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Renderer CPU profile, cut into busy stretches                                                                    */
/* ---------------------------------------------------------------------------------------------------------------- */

interface ProfileHandle { stop: () => Promise<any> }

function sourceSnippet(url: string, line: number, column: number): string {
  try {
    const base = url.split(/[\\/]/).pop() || ''
    for (const dir of [join(process.cwd(), 'out', 'renderer', 'assets'), join(process.cwd(), 'out', 'renderer')]) {
      const file = join(dir, base)
      if (!base || !existsSync(file)) continue
      const text = readFileSync(file, 'utf8').split('\n')[line] ?? ''
      return text.slice(Math.max(0, column - 20), column + 90).replace(/\s+/g, ' ')
    }
  } catch { /* unreadable */ }
  return ''
}

async function startProfile(page: Page): Promise<ProfileHandle> {
  const session = await page.context().newCDPSession(page)
  await session.send('Profiler.enable')
  await session.send('Profiler.setSamplingInterval', { interval: 250 })
  await session.send('Profiler.start')
  return {
    stop: async () => {
      const { profile } = await session.send('Profiler.stop') as any
      await session.detach().catch(() => undefined)
      const byId = new Map<number, any>()
      const parent = new Map<number, number>()
      for (const node of profile.nodes) { byId.set(node.id, node); for (const c of node.children ?? []) parent.set(c, node.id) }
      const key = (id: number): string => {
        const f = byId.get(id)?.callFrame
        if (!f) return '?'
        const base = String(f.url || '').split(/[\\/]/).pop() || ''
        return `${f.functionName || '(anon)'}@${base || '-'}:${f.lineNumber + 1}:${f.columnNumber + 1}`
      }
      const idle = (id: number): boolean => ['(idle)', '(program)', '(root)'].includes(byId.get(id)?.callFrame?.functionName)
      const samples: number[] = profile.samples ?? []
      const deltas: number[] = profile.timeDeltas ?? []
      // Busy stretches: consecutive non-idle samples, a gap under 3 ms keeps the stretch going.
      const segments: Array<{ from: number; to: number; ids: number[]; ms: number[] }> = []
      let t = 0
      let cur: { from: number; to: number; ids: number[]; ms: number[] } | null = null
      for (let i = 0; i < samples.length; i++) {
        t += (deltas[i] ?? 0) / 1000
        const ms = (deltas[i + 1] ?? 0) / 1000
        if (idle(samples[i])) { if (cur && t - cur.to > 3) { segments.push(cur); cur = null } continue }
        if (!cur) cur = { from: t, to: t, ids: [], ms: [] }
        cur.to = t + ms
        cur.ids.push(samples[i]); cur.ms.push(ms)
      }
      if (cur) segments.push(cur)
      const summarize = (ids: number[], ms: number[], n: number): any => {
        const incl = new Map<string, number>()
        const self = new Map<string, number>()
        for (let i = 0; i < ids.length; i++) {
          const seen = new Set<string>()
          for (let id: number | undefined = ids[i]; id !== undefined; id = parent.get(id)) {
            const k = key(id)
            if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) ?? 0) + ms[i]) }
          }
          const k = key(ids[i])
          self.set(k, (self.get(k) ?? 0) + ms[i])
        }
        const top = (m: Map<string, number>): any[] => [...m.entries()].filter(([k]) => !/^\((root|program)\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => {
          const m2 = /^(.*)@(.*):(\d+):(\d+)$/.exec(k)
          return [k, Math.round(v * 10) / 10, m2 ? sourceSnippet(m2[2], Number(m2[3]) - 1, Number(m2[4]) - 1) : '']
        })
        return { inclusive: top(incl), self: top(self) }
      }
      const long = segments.filter(s => s.to - s.from >= 40).map(s => ({ at: Math.round(s.from), ms: Math.round(s.to - s.from), ...summarize(s.ids, s.ms, 14) }))
      const allIds = segments.flatMap(s => s.ids)
      const allMs = segments.flatMap(s => s.ms)
      return { busyMs: Math.round(allMs.reduce((a, b) => a + b, 0)), segments: long, whole: summarize(allIds, allMs, 25) }
    }
  }
}

/** Times every offsetWidth read in the renderer, bucketed by where the element is (hidden workspace, collapsed xterm). */
async function installLayoutReadProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as any
    if (w.__laneFReads) return
    const reads: Record<string, { n: number; ms: number; max: number }> = {}
    w.__laneFReads = reads
    const desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    if (!desc?.get) return
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get(this: HTMLElement) {
        const t = performance.now()
        const value = desc.get!.call(this)
        const ms = performance.now() - t
        const hidden = Boolean(this.closest('.workspace-host-hidden'))
        const xterm = this.closest('.xterm') as HTMLElement | null
        const key = `${hidden ? 'hidden-ws' : 'active'}${xterm ? (xterm.style.display === 'none' ? ':xterm-collapsed' : ':xterm') : ':other'}`
        const b = reads[key] ??= { n: 0, ms: 0, max: 0 }
        b.n++; b.ms += ms; b.max = Math.max(b.max, ms)
        return value
      }
    })
  })
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Scenario                                                                                                          */
/* ---------------------------------------------------------------------------------------------------------------- */

async function createWorkspace(page: Page, root: string, panes: number): Promise<void> {
  mkdirSync(root, { recursive: true })
  await page.getByTestId('btn-new-workspace').first().click()
  await page.getByTestId('wizard-dir-input').fill(root)
  await page.getByTestId(`wizard-layout-card-${panes}`).click()
  await page.evaluate(() => { (window as any).__oxeE2eHelperLeaves = true })
  await page.getByTestId('wizard-launch-btn').click()
  await page.getByTestId('wizard-launch-btn').waitFor({ state: 'hidden', timeout: 30_000 })
  const host = page.locator(ACTIVE_HOST)
  for (const deadline = Date.now() + 30_000; ;) {
    await leaveFirstRun(page)
    const shown = await host.getByTestId('terminal-pane').first().isVisible().catch(() => false)
    const firstRun = await page.getByTestId('first-run').isVisible().catch(() => false)
    if (shown && !firstRun) break
    if (Date.now() > deadline) throw new Error(`the workspace did not show (first run on screen: ${firstRun})`)
    await page.waitForTimeout(150)
  }
  await expect.poll(() => host.getByTestId('terminal-status-label').filter({ hasText: 'running' }).count(), { timeout: 90_000 }).toBeGreaterThanOrEqual(panes)
}

test('profile: workspace open with many panes (OXE-507)', async () => {
  test.setTimeout(12 * 60_000)
  // Variants: the app as built; hidden workspaces' terminals out of layout; hidden workspace hosts out of layout.
  const variants: Record<string, string> = {
    base: '',
    'hide-xterm': '.workspace-host-hidden .xterm { display: none !important; }',
    'hide-host': '.workspace-host.workspace-host-hidden { display: none !important; }'
  }
  let launchNo = 0
  for (const [variant, css] of Object.entries(variants)) {
    launchNo++
    const root = mkdtempSync(join(tmpdir(), 'oxe-lane-f-'))
    ensureOutJunction()
    const app = await launchForPerf(cleanEnv(join(root, 'oxespace.sqlite3')))
    const page = await app.firstWindow()
    const pid = app.process().pid
    const consoleLines: string[] = []
    page.on('console', msg => { const text = msg.text(); if (/webgl|context|renderer/i.test(text)) consoleLines.push(text.slice(0, 200)) })
    try {
      const wrapped = await instrumentMain(app).catch(error => `failed: ${String(error).slice(0, 120)}`)
      await createWorkspace(page, join(root, 'base-repo'), 1)
      await installRendererProbe(page)
      await installLayoutReadProbe(page)
      if (css) await page.addStyleTag({ content: css })
      for (const sample of ['first', 'second']) {
        consoleLines.length = 0
        await page.evaluate(() => { const r = (window as any).__laneFReads; for (const k of Object.keys(r ?? {})) delete r[k] })
        await page.evaluate((n) => { (window as any).__laneFExpect = n }, PANES)
        mkdirSync(join(root, `ws-${sample}`), { recursive: true })
        await page.getByTestId('btn-new-workspace').first().click()
        await page.getByTestId('wizard-dir-input').fill(join(root, `ws-${sample}`))
        await page.getByTestId(`wizard-layout-card-${PANES}`).click()
        await armPaneTimeline(page)
        await page.evaluate(() => { (window as any).__oxeE2eHelperLeaves = true })
        const profile = await startProfile(page)
        const clickWall = await page.evaluate(() => performance.timeOrigin + performance.now())
        const t0 = await page.evaluate(() => performance.now())
        const mainFrom = Date.now()
        await page.getByTestId('wizard-launch-btn').click()
        await page.getByTestId('wizard-launch-btn').waitFor({ state: 'hidden', timeout: 30_000 })
        await leaveFirstRun(page)
        await page.waitForFunction(() => (window as any).__laneFTimeline?.done === true, undefined, { timeout: 70_000 }).catch(() => undefined)
        await page.waitForTimeout(400)
        const prof = await profile.stop()
        const t1 = await page.evaluate(() => performance.now())
        const timeline = await page.evaluate(() => (window as any).__laneFTimeline)
        const tasks = await page.evaluate(([a, b]) => (window as any).__laneF.longTasks.filter((x: any) => x.start >= a && x.start <= b).map((x: any) => [Math.round(x.start - a), Math.round(x.dur)]), [t0, t1] as const)
        const main = await readMain(app, mainFrom - 50, Date.now())
        const rel = (x: number): number | null => (x ? Math.round(x - clickWall) : null)
        const panes = Object.entries(timeline?.panes ?? {}).map(([id, p]: [string, any]) => ({
          id: id.slice(0, 8), mounted: rel(p.mounted), canvas: rel(p.canvas), firstByte: rel(p.firstByte),
          status: p.status.map((s: any) => `${s[0]}@${rel(s[1])}`).join(' ')
        }))
        const ipc = main.ipc.map(x => ({ ch: x.ch, pane: typeof x.pane === 'string' ? x.pane.slice(0, 8) : x.pane, at: Math.round(x.t0 - clickWall), ms: x.ms }))
        const ipcByChannel: Record<string, { n: number; totalMs: number; maxMs: number }> = {}
        for (const x of ipc) { const c = ipcByChannel[x.ch] ??= { n: 0, totalMs: 0, maxMs: 0 }; c.n++; c.totalMs += x.ms; c.maxMs = Math.max(c.maxMs, x.ms) }
        emit({
          launch: launchNo, variant, sample, panesExpected: PANES, wrapped,
          longTasks: { count: tasks.length, totalMs: tasks.reduce((a: number, x: number[]) => a + x[1], 0), maxMs: tasks.reduce((a: number, x: number[]) => Math.max(a, x[1]), 0), list: tasks },
          activeCanvases: timeline?.activeCanvases, hiddenCanvases: timeline?.hiddenCanvases,
          panes, ipcByChannel, ipc: ipc.filter(x => /start|attach|detach|resize|status/.test(x.ch)),
          mainStalls: main.stalls.map(x => [Math.round(x.at - clickWall), x.ms]),
          console: consoleLines.slice(0, 20)
        })
        emit({ launch: launchNo, sample, profile: { busyMs: prof.busyMs, segments: prof.segments } })
        emit({ launch: launchNo, sample, profileWhole: prof.whole })
        const reads = await page.evaluate(() => (window as any).__laneFReads)
        emit({ launch: launchNo, variant, sample, offsetWidthReads: Object.fromEntries(Object.entries(reads ?? {}).map(([k, v]: [string, any]) => [k, { n: v.n, ms: Math.round(v.ms), max: Math.round(v.max) }])) })
        await page.waitForTimeout(1_000)
      }
    } finally {
      await stop(app, pid)
    }
  }
})
