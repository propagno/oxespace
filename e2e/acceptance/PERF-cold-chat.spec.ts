/**
 * PERF PROBE (OXE-551): the first switch from OxeCode to OxeChat after the app opens, on a heavy OxeChat profile.
 * Report only: nothing here fails on a number. It runs on CI through manual-ops.yml `acceptance`; a measurement that
 * cannot be taken prints "not measured" with its reason, and the run goes on.
 *
 * The profile: one workspace (2 real PTYs) and 50 conversations, 5 of them long (300 turns: Markdown answers with
 * tables and code, tool outputs up to 60 KB), seeded with the real schema (perf-cold-chat-seed.mjs). A warm-up launch
 * opens a long conversation, goes back to OxeCode and quits, so each measured launch starts in OxeCode with that
 * conversation selected and OxeCode as the most recent view, the product owner's case.
 *
 * Each measured launch: boot, wait for idle (or only 1 s after the window is interactive, the early variant), then the
 * first click on OxeChat. From the click (the pointer event the
 * renderer received): the skeleton, the sidebar listing conversations, the open conversation's text, the composer, and
 * "interactive" (content and composer there, and no long task starting within 500 ms of the last one). Between the
 * click and interactive: every long task, every resource loaded, the renderer's oxe:* marks and every invoke the main
 * process served (with its duration). Then three warm switches (OxeCode, then OxeChat). The last launch runs under the
 * CPU profiler and prints its busy stretches with their top frames.
 *
 * Output: `[COLD] <section> | <metric> | median=<v> ... (n=<k>)` and `[COLD-NOTE]` lines in
 * test-results/perf-cold-chat/results.txt; the CPU profile beside it.
 */
import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { launchForPerf } from '../helpers/perf-launch'
import { modeButton } from '../helpers/modes'

const OUT = join(process.cwd(), 'test-results', 'perf-cold-chat')
const RESULTS = join(OUT, 'results.txt')
const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i
const THREADS = Number(process.env.COLD_THREADS ?? 50)
const LONG = Number(process.env.COLD_LONG ?? 5)
const TURNS = Number(process.env.COLD_TURNS ?? 300)
const ROUNDS = Number(process.env.COLD_ROUNDS ?? 3)
const EARLY = Number(process.env.COLD_EARLY_ROUNDS ?? 2)

type Unit = 'ms' | 'MB' | 'count'
const samples = new Map<string, { section: string; metric: string; unit: Unit; values: number[] }>()
const notes: string[] = []
function add(section: string, metric: string, unit: Unit, value: number | null | undefined): void {
  if (value === null || value === undefined || !Number.isFinite(value)) return
  const key = `${section}|${metric}`
  if (!samples.has(key)) samples.set(key, { section, metric, unit, values: [] })
  samples.get(key)!.values.push(Math.round(value * 10) / 10)
}
function note(line: string): void { notes.push(line); console.log(`[COLD-NOTE] ${line}`) }
const q = (values: number[], p: number): number => { const s = [...values].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] }
async function attempt(section: string, what: string, run: () => Promise<void>): Promise<void> {
  try { await run() } catch (error) { note(`${section} | ${what} | not measured: ${error instanceof Error ? error.message.split('\n')[0].slice(0, 200) : String(error)}`) }
}

function cleanEnv(root: string, dbPath: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !INHERITED.test(key)) env[key] = value
  return { ...env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: dbPath,
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'), CODEX_HOME: join(root, 'codex-home'), GIT_CEILING_DIRECTORIES: root }
}

async function killApp(app: ElectronApplication): Promise<void> {
  const pid = app.process().pid
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 15_000))])
  if (!pid) return
  try { process.kill(pid, 0) } catch { return }
  try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ }
}

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=perf', '-c', 'user.email=perf@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
function buildRepo(repo: string): void {
  mkdirSync(join(repo, 'src'), { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  for (let i = 0; i < 200; i++) writeFileSync(join(repo, 'src', `file-${i}.ts`), `export const value${i} = ${i}\n`)
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'initial')
}

async function readMainMeasures(app: ElectronApplication): Promise<Record<string, number>> {
  return await app.evaluate(() => Object.fromEntries(performance.getEntriesByType('measure').filter(e => e.name.startsWith('oxe:')).map(e => [e.name, e.duration])))
}

/** Long tasks and slow input events from the document's start (buffered). */
const OBSERVERS = `(() => {
  if (window.__cold) return
  const store = { long: [], events: [] }
  window.__cold = store
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) store.long.push({ t: e.startTime, d: e.duration }) }).observe({ type: 'longtask', buffered: true }) } catch {}
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) store.events.push({ t: e.startTime, d: e.duration, name: e.name }) }).observe({ type: 'event', buffered: true, durationThreshold: 16 }) } catch {}
})()`

/** Every invoke the main process serves from now on, with its wall-clock start and duration. */
async function watchInvokes(app: ElectronApplication): Promise<boolean> {
  return await app.evaluate(({ ipcMain }) => {
    type Handler = (event: unknown, ...args: unknown[]) => unknown
    const scope = globalThis as unknown as { __coldIpc?: Array<{ ch: string; s: number; d: number; n?: number }>; __coldWrapped?: boolean }
    scope.__coldIpc = []
    const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, Handler> })._invokeHandlers
    if (!handlers || typeof handlers.entries !== 'function') return false
    if (scope.__coldWrapped) return true
    scope.__coldWrapped = true
    const clock = (): number => performance.timeOrigin + performance.now()
    for (const [channel, handler] of [...handlers.entries()]) {
      handlers.set(channel, async (event: unknown, ...args: unknown[]) => {
        const s = clock()
        try {
          const result = await handler(event, ...args)
          const events = (result as { events?: unknown[] } | null)?.events
          scope.__coldIpc?.push({ ch: channel, s, d: clock() - s, ...(Array.isArray(events) ? { n: events.length } : Array.isArray(result) ? { n: result.length } : {}) })
          return result
        } catch (error) { scope.__coldIpc?.push({ ch: `${channel} (failed)`, s, d: clock() - s }); throw error }
      })
    }
    return true
  })
}

/** Arms the cold-switch timer: from the pointer press on the OxeChat button to each milestone, in renderer time. */
async function armColdTimer(page: Page): Promise<void> {
  await page.evaluate(() => {
    type Cold = Record<string, number | null> & { stop?: () => void }
    const scope = window as unknown as { __coldSwitch?: Cold }
    const t: Cold = { click: null, skeleton: null, sidebar: null, timeline: null, composer: null, content: null }
    scope.__coldSwitch = t
    const begin = (event: Event): void => { if (t.click === null) t.click = event.timeStamp }
    window.addEventListener('pointerdown', begin, true)
    const visible = (node: Element | null): boolean => {
      if (!node) return false
      const style = getComputedStyle(node)
      if (style.display === 'none' || style.visibility === 'hidden') return false
      const rect = node.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    }
    let frame = 0
    const deadline = performance.now() + 20_000
    const check = (): void => {
      const now = performance.now()
      if (t.click !== null) {
        if (t.skeleton === null && document.querySelector('[data-view="thread"] [data-view-skeleton], .thread-navigation[aria-busy="true"]')) t.skeleton = now
        const rows = Array.from(document.querySelectorAll('.thread-navigation-item')).filter(visible).length
        if (t.sidebar === null && rows > 0) t.sidebar = now
        const timeline = document.querySelector('.thread-host .thread-timeline .thread-virtual-space')
        if (t.timeline === null && visible(timeline) && (timeline?.textContent ?? '').length > 200) t.timeline = now
        const composer = Array.from(document.querySelectorAll('.thread-host textarea:not([disabled]), .thread-host [contenteditable="true"]')).find(visible)
        if (t.composer === null && composer) t.composer = now
        if (t.content === null && t.sidebar !== null && t.timeline !== null) t.content = now
      }
      if ((t.content !== null && t.composer !== null) || now > deadline) { window.removeEventListener('pointerdown', begin, true); return }
      frame = requestAnimationFrame(check)
    }
    t.stop = () => { cancelAnimationFrame(frame); window.removeEventListener('pointerdown', begin, true) }
    frame = requestAnimationFrame(check)
  })
}

/** Idle: no long task in the last `quietMs`, at least `minMs` after now; gives up after `maxMs`. */
async function waitForIdle(page: Page, minMs: number, quietMs: number, maxMs: number): Promise<number> {
  const start = Date.now()
  await page.waitForTimeout(minMs)
  while (Date.now() - start < maxMs) {
    const quiet = await page.evaluate((quietMs) => {
      const store = (window as unknown as { __cold?: { long: Array<{ t: number; d: number }> } }).__cold
      const last = store?.long.reduce((a, e) => Math.max(a, e.t + e.d), 0) ?? 0
      return performance.now() - last >= quietMs
    }, quietMs)
    if (quiet) break
    await page.waitForTimeout(250)
  }
  return Date.now() - start
}

interface CallFrame { functionName: string; url: string; lineNumber: number; columnNumber: number }
interface ProfileNode { id: number; callFrame: CallFrame; children?: number[] }
interface Profile { nodes: ProfileNode[]; startTime: number; endTime: number; samples: number[]; timeDeltas: number[] }
const sources = new Map<string, string[]>()
function excerpt(frame: CallFrame): string {
  const file = basename(frame.url.split('?')[0])
  if (!file.endsWith('.js')) return ''
  if (!sources.has(file)) {
    const path = join(process.cwd(), 'out', 'renderer', 'assets', file)
    sources.set(file, existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [])
  }
  const line = sources.get(file)![frame.lineNumber] ?? ''
  return line.slice(Math.max(0, frame.columnNumber - 10), frame.columnNumber + 140).replace(/\s+/g, ' ')
}
const frameKey = (f: CallFrame): string => `${f.functionName || '(anon)'} ${basename(f.url.split('?')[0]) || '-'}:${f.lineNumber + 1}:${f.columnNumber + 1}`

/** The profile's busy stretches (no idle sample for ≥ 1 ms) of at least 20 ms, each with its chunks and top frames. */
function analyze(label: string, profile: Profile, perfAtStart: number): void {
  const byId = new Map<number, ProfileNode>()
  const parent = new Map<number, number>()
  for (const n of profile.nodes) { byId.set(n.id, n); for (const c of n.children ?? []) parent.set(c, n.id) }
  const times: number[] = []
  let t = profile.startTime
  for (let i = 0; i < profile.samples.length; i++) { t += profile.timeDeltas[i] ?? 0; times.push(t) }
  type Stretch = { from: number; to: number; idx: number[] }
  const stretches: Stretch[] = []
  let cur: Stretch | null = null
  for (let i = 0; i < profile.samples.length; i++) {
    if (byId.get(profile.samples[i])?.callFrame.functionName === '(idle)') {
      if (cur && times[i] - cur.to >= 1000) { stretches.push(cur); cur = null }
      continue
    }
    if (!cur) cur = { from: times[i], to: times[i], idx: [] }
    cur.to = times[i + 1] ?? times[i]
    cur.idx.push(i)
  }
  if (cur) stretches.push(cur)
  const busy = stretches.filter(s => s.to - s.from >= 20_000)
  note(`profile ${label}: busy stretches ≥20 ms: ${busy.map(s => `${(perfAtStart + (s.from - profile.startTime) / 1000).toFixed(0)}+${((s.to - s.from) / 1000).toFixed(0)}`).join(' ')}`)
  for (const s of busy) {
    const self = new Map<string, number>(), incl = new Map<string, number>(), chunk = new Map<string, number>(), frames = new Map<string, CallFrame>()
    for (const i of s.idx) {
      const dt = ((times[i + 1] ?? times[i]) - times[i]) / 1000
      const leaf = byId.get(profile.samples[i])!
      const lk = frameKey(leaf.callFrame); frames.set(lk, leaf.callFrame)
      self.set(lk, (self.get(lk) ?? 0) + dt)
      const seen = new Set<string>(), seenChunk = new Set<string>()
      let id: number | undefined = leaf.id
      while (id !== undefined) {
        const node = byId.get(id)!
        const k = frameKey(node.callFrame); frames.set(k, node.callFrame)
        if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) ?? 0) + dt) }
        const c = basename(node.callFrame.url.split('?')[0]) || node.callFrame.functionName
        if (!seenChunk.has(c)) { seenChunk.add(c); chunk.set(c, (chunk.get(c) ?? 0) + dt) }
        id = parent.get(id)
      }
    }
    const dur = (s.to - s.from) / 1000
    note(`profile ${label}: stretch at perf ${(perfAtStart + (s.from - profile.startTime) / 1000).toFixed(0)} ms, ${dur.toFixed(0)} ms · chunks ${[...chunk.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `${k}=${v.toFixed(0)}`).join(' · ')}`)
    for (const [k, v] of [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)) note(`profile ${label}:   self ${v.toFixed(1)} ms ${k} :: ${excerpt(frames.get(k)!)}`)
    for (const [k, v] of [...incl.entries()].filter(([, v]) => v < dur * 0.97).sort((a, b) => b[1] - a[1]).slice(0, 18)) note(`profile ${label}:   incl ${v.toFixed(1)} ms ${k} :: ${excerpt(frames.get(k)!)}`)
  }
}

interface ColdReading {
  click: number; timeOrigin: number; milestones: Record<string, number | null>
  long: Array<{ t: number; d: number }>; events: Array<{ t: number; d: number; name: string }>
  resources: Array<{ name: string; t: number; d: number; type: string; size: number }>; marks: Array<[string, number]>
  heap: number | null
}

/** One measured first switch: returns the reading, or throws when the click never reached the renderer. */
async function coldSwitch(app: ElectronApplication, page: Page, section: string, cdp?: CDPSession): Promise<void> {
  const pre = await page.evaluate(() => ({
    recent: (() => { try { return localStorage.getItem('oxe.recent-view') } catch { return null } })(),
    marks: performance.getEntriesByType('mark').filter(m => m.name.startsWith('oxe')).map(m => `${m.name}@${Math.round(m.startTime)}`),
    chunks: performance.getEntriesByType('resource').map(r => r.name.split('/').pop() ?? '').filter(n => /Thread|threadRender|ModeViews/.test(n)),
    heap: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null
  }))
  note(`${section}: before the click: recent view ${pre.recent}, marks ${pre.marks.join(' ')}, OxeChat files already loaded: ${pre.chunks.join(' ') || 'none'}, renderer heap ${pre.heap ? (pre.heap / 1048576).toFixed(1) : '?'} MB`)
  add(section, 'renderer JS heap before the click', 'MB', pre.heap ? pre.heap / 1048576 : null)
  const watching = await watchInvokes(app).catch(() => false)
  await armColdTimer(page)
  let perfAtStart = 0
  if (cdp) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start'); perfAtStart = await page.evaluate(() => performance.now()) }
  try {
    await modeButton(page, 'thread').click()
    await page.waitForFunction(() => { const t = (window as unknown as { __coldSwitch: Record<string, number | null> }).__coldSwitch; return t.content !== null && t.composer !== null }, undefined, { timeout: 20_000 })
      .catch(() => undefined)
    await page.waitForTimeout(cdp ? 3_000 : 6_000)
  } finally {
    if (cdp) {
      const { profile } = await cdp.send('Profiler.stop') as unknown as { profile: Profile }
      writeFileSync(join(OUT, `${section.replace(/[^a-z0-9]+/gi, '-')}.cpuprofile`), JSON.stringify(profile))
      try { analyze(section, profile, perfAtStart) } catch (error) { note(`profile ${section}: analysis failed: ${String(error)}`) }
    }
  }
  const r = await page.evaluate((): ColdReading => {
    const t = (window as unknown as { __coldSwitch: Record<string, number | null> }).__coldSwitch
    const store = (window as unknown as { __cold: { long: Array<{ t: number; d: number }>; events: Array<{ t: number; d: number; name: string }> } }).__cold
    const click = t.click ?? NaN
    const resources = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter(e => e.startTime >= click - 1)
      .map(e => ({ name: e.name.split('/').pop() ?? e.name, t: e.startTime - click, d: e.duration, type: e.initiatorType, size: e.encodedBodySize || e.transferSize || 0 }))
    const marks = performance.getEntriesByType('mark').filter(m => m.startTime >= click - 1).map(m => [m.name, m.startTime - click] as [string, number])
    return { click, timeOrigin: performance.timeOrigin, milestones: { ...t, stop: null }, long: store.long.filter(e => e.t + e.d >= click), events: store.events.filter(e => e.t >= click - 1),
      resources, marks, heap: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null }
  })
  if (!Number.isFinite(r.click)) throw new Error('the click never reached the renderer')
  const at = (name: string): number | null => (r.milestones[name] ?? null) === null ? null : (r.milestones[name] as number) - r.click
  for (const [name, label] of [['skeleton', 'click → skeleton'], ['sidebar', 'click → sidebar lists conversations'], ['timeline', 'click → open conversation painted'],
    ['composer', 'click → composer ready'], ['content', 'click → first content (sidebar and conversation)']] as const) add(section, label, 'ms', at(name))
  // Interactive: content and composer there, then extended past each long task that starts within 500 ms of the last.
  let interactive = Math.max(at('content') ?? NaN, at('composer') ?? NaN)
  const longs = r.long.map(e => ({ t: e.t - r.click, d: e.d })).sort((a, b) => a.t - b.t)
  if (Number.isFinite(interactive)) for (const e of longs) if (e.t < interactive + 500 && e.t + e.d > interactive) interactive = e.t + e.d
  add(section, 'click → interactive', 'ms', Number.isFinite(interactive) ? interactive : null)
  const within = longs.filter(e => e.t + e.d > 0 && e.t < (Number.isFinite(interactive) ? interactive : 8_000))
  add(section, 'long tasks click → interactive: count', 'count', within.length)
  add(section, 'long tasks click → interactive: longest', 'ms', within.reduce((a, e) => Math.max(a, e.d), 0))
  add(section, 'long tasks click → interactive: total', 'ms', within.reduce((a, e) => a + e.d, 0))
  const click = r.events.filter(e => e.name === 'pointerdown' || e.name === 'click' || e.name === 'pointerup').reduce((a, e) => Math.max(a, e.d), 0)
  add(section, 'the click event itself (Event Timing duration)', 'ms', click || null)
  add(section, 'renderer JS heap 6 s after the click', 'MB', r.heap ? r.heap / 1048576 : null)
  note(`${section}: milestones (ms after click): ${Object.entries(r.milestones).filter(([k]) => k !== 'click' && k !== 'stop').map(([k, v]) => `${k}=${v === null ? 'never' : (v - r.click).toFixed(0)}`).join(' ')} · interactive=${Number.isFinite(interactive) ? interactive.toFixed(0) : '?'}`)
  note(`${section}: long tasks after the click: ${longs.filter(e => e.t + e.d > 0 && e.t < 8_000).map(e => `${e.t.toFixed(0)}+${e.d.toFixed(0)}`).join(' ') || 'none'}`)
  note(`${section}: loaded after the click: ${r.resources.map(e => `${e.name}[${e.type}]@${e.t.toFixed(0)}+${e.d.toFixed(0)}${e.size ? ` ${(e.size / 1024).toFixed(0)}kB` : ''}`).join(' ') || 'nothing'}`)
  note(`${section}: marks after the click: ${r.marks.map(([n, t]) => `${n}@${t.toFixed(0)}`).join(' ') || 'none'}`)
  if (watching) {
    const clickWall = r.timeOrigin + r.click
    const ipc = (await app.evaluate(() => (globalThis as unknown as { __coldIpc?: Array<{ ch: string; s: number; d: number; n?: number }> }).__coldIpc ?? []))
      .filter(e => e.s >= clickWall - 50 && e.s < clickWall + 8_000)
    note(`${section}: invokes after the click (start+duration ms, n = items): ${ipc.map(e => `${e.ch}@${(e.s - clickWall).toFixed(0)}+${e.d.toFixed(1)}${e.n !== undefined ? ` n=${e.n}` : ''}`).join(' ') || 'none'}`)
    for (const ch of ['thread:list', 'thread:read', 'thread:projects', 'thread:sessions']) {
      const hit = ipc.find(e => e.ch === ch)
      if (hit) { add(section, `${ch}: start after the click`, 'ms', hit.s - clickWall); add(section, `${ch}: main-process duration`, 'ms', hit.d) }
    }
  } else note(`${section}: invokes not measured (ipcMain has no _invokeHandlers map here)`)
}

/** The arm of the next launch: `classic` switches the OXE-551 levers off through their kill switches. */
async function setArm(page: Page, classic: boolean): Promise<void> {
  await page.evaluate((classic) => {
    if (classic) { localStorage.setItem('oxe.preload', 'off'); localStorage.setItem('oxe.thread.window', 'classic') }
    else { localStorage.removeItem('oxe.preload'); localStorage.removeItem('oxe.thread.window') }
  }, classic)
}

/** A warm switch, as the heavy-user probe v6 times it: click → 2 frames, round trips included. */
async function warmSwitch(page: Page, to: 'code' | 'thread'): Promise<number> {
  const s = await page.evaluate(() => performance.now())
  await modeButton(page, to).click()
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  return (await page.evaluate(() => performance.now())) - s
}

test.describe.serial('PERF cold first switch to OxeChat (probe)', () => {
  test('cold first switch to OxeChat on a heavy profile', async () => {
    test.setTimeout(30 * 60_000)
    mkdirSync(OUT, { recursive: true })
    const link = join(process.cwd(), 'e2e', 'out')
    if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
    const root = mkdtempSync(join(tmpdir(), 'oxe-cold-chat-'))
    const dbPath = join(root, 'oxespace.sqlite3')
    const env = cleanEnv(root, dbPath)
    mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.CODEX_HOME, { recursive: true })
    const repo = join(root, 'repo')
    try {
      buildRepo(repo)
      // ---------- Empty profile: migrations and one workspace.
      let workspaceId = ''
      {
        const app = await launchForPerf(env)
        const page = await app.firstWindow()
        await expect.poll(() => readMainMeasures(app), { timeout: 60_000 }).toHaveProperty('oxe:interactive')
        await page.getByTestId('btn-new-workspace').click()
        await page.getByTestId('wizard-dir-input').fill(repo)
        await page.getByTestId('wizard-layout-card-2').click()
        await page.getByTestId('wizard-launch-btn').click()
        await expect(page.locator('.workspace-host:not(.workspace-host-hidden)').getByTestId('terminal-pane')).toHaveCount(2, { timeout: 60_000 })
        workspaceId = await page.evaluate(async () => (await window.oxe.workspace.list())[0]?.id ?? '')
        expect(workspaceId).not.toBe('')
        await killApp(app)
      }
      // ---------- The heavy OxeChat history, on Electron's Node.
      const t0 = Date.now()
      const electronBinary = (await import('electron') as unknown as { default: string }).default
      const seeded = execFileSync(electronBinary, [join(process.cwd(), 'e2e', 'acceptance', 'perf-cold-chat-seed.mjs'), dbPath, workspaceId, repo, String(THREADS), String(LONG), String(TURNS)],
        { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' })
      note(`setup: ${seeded.trim()} in ${Date.now() - t0} ms`)
      // ---------- Warm-up: open the longest conversation, back to OxeCode, quit.
      {
        const app = await launchForPerf(env)
        const page = await app.firstWindow()
        await expect.poll(() => readMainMeasures(app), { timeout: 60_000 }).toHaveProperty('oxe:interactive')
        await page.locator('.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]').first().waitFor({ state: 'visible', timeout: 60_000 })
        await modeButton(page, 'thread').click()
        await page.getByText('Long conversation 1', { exact: true }).first().click({ timeout: 30_000 })
        await page.waitForFunction(() => (document.querySelector('.thread-host .thread-timeline .thread-virtual-space')?.textContent ?? '').length > 200, undefined, { timeout: 30_000 })
        await page.waitForTimeout(1_500)
        await modeButton(page, 'code').click()
        await page.waitForTimeout(1_500)
        await setArm(page, false)
        await killApp(app)
      }
      // ---------- Measured launches: the first switch once the window is idle (ROUNDS), then 1 s after the window is
      // interactive (EARLY: "as soon as I open the app"), then one of each under the CPU profiler.
      // A/B in the same run (runners differ by up to 1.6x between runs): `classic` launches switch the OXE-551 levers off
      // through their kill switches (no idle preload, the classic opening window), the path main takes.
      type Round = { early: boolean; profiled: boolean; classic: boolean }
      const plan: Round[] = [
        ...Array.from({ length: ROUNDS }, () => [{ early: false, profiled: false, classic: false }, { early: false, profiled: false, classic: true }]).flat(),
        ...Array.from({ length: EARLY }, () => [{ early: true, profiled: false, classic: false }, { early: true, profiled: false, classic: true }]).flat(),
        { early: false, profiled: true, classic: false }]
      for (const [index, { early, profiled, classic }] of plan.entries()) {
        const round = index + 1
        const section = `${early ? 'early first switch (1 s after interactive)' : 'cold first switch'}${classic ? ' · levers off (the main path)' : ''}${profiled ? ' (under the CPU profiler)' : ''}`
        const next = plan[index + 1]
        const app = await launchForPerf(env)
        await attempt(section, `round ${round}`, async () => {
          const page = await app.firstWindow()
          await page.evaluate(OBSERVERS).catch(() => undefined)
          await expect.poll(() => readMainMeasures(app), { timeout: 60_000 }).toHaveProperty('oxe:interactive')
          await page.evaluate(OBSERVERS)
          await page.locator('.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]').first().waitFor({ state: 'visible', timeout: 60_000 })
          const view = await page.locator('button[data-app-mode][aria-selected="true"]').getAttribute('data-app-mode').catch(() => null)
          if (view !== 'code') note(`${section} round ${round}: the app opened in ${view}, not OxeCode`)
          if (early) await page.waitForTimeout(1_000)
          else note(`${section} round ${round}: idle after ${await waitForIdle(page, 6_000, 2_000, 20_000)} ms of waiting`)
          const cdp = profiled ? await page.context().newCDPSession(page) : undefined
          await attempt(section, `round ${round}`, () => coldSwitch(app, page, section, cdp))
          if (!profiled && !early) {
            await attempt('warm switch', `round ${round}`, async () => {
              for (let i = 0; i < 3; i++) {
                add(`warm switch (heavy OxeChat profile)${classic ? ' · levers off' : ''}`, 'OxeChat → OxeCode (click → 2 frames, includes CDP)', 'ms', await warmSwitch(page, 'code'))
                await page.waitForTimeout(1_000)
                add(`warm switch (heavy OxeChat profile)${classic ? ' · levers off' : ''}`, 'OxeCode → OxeChat (click → 2 frames, includes CDP)', 'ms', await warmSwitch(page, 'thread'))
                await page.waitForTimeout(1_000)
              }
              await modeButton(page, 'code').click()
              await page.waitForTimeout(1_000)
            })
          }
          await cdp?.detach().catch(() => undefined)
          // The next launch starts in the view this one ends in: always OxeCode, with the next round's arm.
          if (await page.locator('button[data-app-mode="code"][aria-selected="true"]').count() === 0) { await modeButton(page, 'code').click(); await page.waitForTimeout(1_500) }
          if (next) await setArm(page, next.classic)
        })
        await killApp(app)
      }
    } finally {
      const lines: string[] = []
      for (const { section, metric, unit, values } of samples.values()) {
        lines.push(values.length > 1
          ? `[COLD] ${section} | ${metric} | median=${q(values, 0.5)} p95=${q(values, 0.95)} max=${Math.max(...values)} min=${Math.min(...values)} ${unit} (n=${values.length})`
          : `[COLD] ${section} | ${metric} | value=${values[0]} ${unit} (n=1)`)
      }
      for (const n of notes) lines.push(`[COLD-NOTE] ${n}`)
      lines.push(`[COLD-RAW] ${JSON.stringify(Object.fromEntries([...samples.entries()].map(([k, v]) => [k, v.values])))}`)
      for (const line of lines) console.log(line)
      mkdirSync(dirname(RESULTS), { recursive: true })
      writeFileSync(RESULTS, `${lines.join('\n')}\n`)
      rmSync(root, { recursive: true, force: true, maxRetries: 3 })
    }
    expect(samples.size, 'some measurements were taken').toBeGreaterThan(5)
  })
})
