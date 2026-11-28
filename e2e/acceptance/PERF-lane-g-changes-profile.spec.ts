/**
 * OXE-509 · Profile of opening the Changes panel on the heavy repository (manual-ops.yml operation=acceptance, spec_ref =
 * oxe-perf-g-changes-render, product_ref = the build under test). Report only: nothing fails on a number.
 *
 * It rebuilds the heavy probe's repository (e2e/acceptance/PERF-heavy-user.spec.ts on oxe-495-probe-v2: 5,000 files,
 * 300 modified, 100 untracked), opens it in a 4-pane workspace (real PTYs, no provider CLI) and opens the Changes panel
 * through the same path and the same stop condition as the probe ("Changes → first changed file listed"). Each open
 * prints one line:
 *   [CHANGES-OPEN] {"set":"heavy","sample":2,"inputMs":...,"stages":{...},"ipc":[...],"trace":{...},"js":{...}}
 * with the renderer's main-thread trace cut by stage (self time per event name: script, style, layout, paint, GC),
 * the long tasks with what they spent, the JS frames of the CPU profile inside the open (minified source around each
 * frame) and the main process's IPC handler times. The same opens on a 4-file change set give the per-row cost.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { armInputTimerUntil, readInputTimer } from '../helpers/input-timer'
import { launchForPerf, packagedExecutable } from '../helpers/perf-launch'
import { togglePanel } from '../helpers/panels'

/* eslint-disable @typescript-eslint/no-explicit-any */

const ACTIVE_HOST = '.workspace-host:not(.workspace-host-hidden)'
const PANEL = '[data-testid="workspace-review-panel"]'
const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i
const REPO_FILES = 5000
const REPO_MODIFIED = 300
const REPO_UNTRACKED = 100

function emit(data: Record<string, unknown>): void {
  console.log(`[CHANGES-OPEN] ${JSON.stringify({ os: process.platform, packaged: Boolean(packagedExecutable()), ...data })}`)
}

function ensureOutJunction(): void {
  if (packagedExecutable()) return
  const link = join(process.cwd(), 'e2e', 'out')
  if (existsSync(link)) return
  try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ }
}

function cleanEnv(root: string, dbPath: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !INHERITED.test(key)) env[key] = value
  return { ...env, TZ: 'UTC', OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: dbPath,
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'), CODEX_HOME: join(root, 'codex-home'), GIT_CEILING_DIRECTORIES: root }
}

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=perf', '-c', 'user.email=perf@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
const body = (i: number): string => `// heavyfile ${i}\n` + Array.from({ length: 60 }, (_, l) => `export function heavyFunction${i}_${l}(value: number): number { return value * ${l} + ${i} }`).join('\n') + '\n'
const filePath = (repo: string, n: number): string => join(repo, 'src', `dir-${String(n % 50).padStart(2, '0')}`, `heavyfile-${String(n).padStart(4, '0')}.ts`)

/** The heavy probe's repository, byte for byte. */
function buildBigRepo(repo: string): void {
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  for (let i = 0; i < REPO_FILES; i++) {
    if (i < 50) mkdirSync(join(repo, 'src', `dir-${String(i).padStart(2, '0')}`), { recursive: true })
    writeFileSync(filePath(repo, i), body(i))
  }
  writeFileSync(join(repo, 'README.md'), '# heavy repo\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'initial')
  for (let i = 0; i < REPO_MODIFIED; i++) {
    const n = i * Math.floor(REPO_FILES / REPO_MODIFIED)
    writeFileSync(filePath(repo, n), body(n) + `// modified ${i}\nexport const changed${i} = ${i}\n`)
  }
  mkdirSync(join(repo, 'untracked'), { recursive: true })
  for (let i = 0; i < REPO_UNTRACKED; i++) writeFileSync(join(repo, 'untracked', `newfile-${i}.ts`), `export const fresh${i} = ${i}\n`)
}

/** Commits the heavy change set and leaves 4 modified files: the same tree shape with 1 % of the rows. */
function shrinkChangeSet(repo: string): void {
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'heavy changes')
  for (const n of [7, 1007, 2007, 3007]) writeFileSync(filePath(repo, n), body(n) + '// light change\n')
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

async function createWorkspace(page: Page, root: string, panes: number): Promise<void> {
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

/* ---------------------------------------------------------------------------------------------------------------- */
/* Main process: every IPC handler's time                                                                            */
/* ---------------------------------------------------------------------------------------------------------------- */

async function instrumentMain(app: ElectronApplication): Promise<string> {
  return app.evaluate(({ ipcMain }) => {
    const g = globalThis as any
    if (g.__laneG) return 'already'
    const state = { ipc: [] as any[] }
    g.__laneG = state
    const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: any[]) => any> | undefined
    let wrapped = 0
    if (handlers && typeof handlers.forEach === 'function') {
      for (const [channel, fn] of [...handlers.entries()]) {
        handlers.set(channel, async (event: any, ...args: any[]) => {
          const t0 = Date.now()
          try { return await fn(event, ...args) } finally { state.ipc.push({ ch: channel, t0, ms: Date.now() - t0 }) }
        })
        wrapped++
      }
    }
    return `wrapped=${wrapped}`
  })
}

async function readMainIpc(app: ElectronApplication, from: number, to: number): Promise<any[]> {
  return app.evaluate((_electron, [a, b]) => ((globalThis as any).__laneG?.ipc ?? []).filter((x: any) => x.t0 >= a && x.t0 <= b), [from, to] as const)
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Renderer: stage marks inside the open                                                                             */
/* ---------------------------------------------------------------------------------------------------------------- */

/** Marks each stage of the open with performance.mark (they land in the trace) and its wall time. */
async function armStages(page: Page): Promise<void> {
  await page.evaluate((panel) => {
    const w = window as any
    const wall = (): number => performance.timeOrigin + performance.now()
    const s: any = { click: 0, marks: {} as Record<string, number>, done: false, rows: 0, nodes: 0 }
    w.__laneGStages = s
    const mark = (name: string): void => { if (s.marks[name]) return; s.marks[name] = wall(); try { performance.mark(`laneg:${name}`) } catch { /* */ } }
    const onDown = (event: Event): void => { if (!s.click) s.click = performance.timeOrigin + event.timeStamp }
    window.addEventListener('pointerdown', onDown, true)
    const deadline = performance.now() + 30_000
    const check = (): void => {
      const root = document.querySelector(panel)
      if (s.click && root) {
        mark('panel')
        if (root.querySelector('[data-testid="changes-panel"]')) mark('changesPanel')
        if (root.querySelector('[data-testid="changes-loading"]')) mark('skeleton')
        if (root.querySelector('.changes-tree [role="treeitem"]')) mark('firstRow')
        if ((root.textContent ?? '').includes('heavyfile')) {
          mark('done')
          s.rows = root.querySelectorAll('[role="treeitem"]').length
          s.nodes = root.querySelectorAll('*').length
          s.done = true
          window.removeEventListener('pointerdown', onDown, true)
          return
        }
      }
      if (performance.now() > deadline) { s.done = true; return }
      requestAnimationFrame(check)
    }
    requestAnimationFrame(check)
  }, PANEL)
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Renderer trace (style, layout, paint, script) and CPU profile                                                     */
/* ---------------------------------------------------------------------------------------------------------------- */

interface Capture { stop: () => Promise<{ trace: any[]; profile: any }> }

async function startCapture(page: Page): Promise<Capture> {
  const session = await page.context().newCDPSession(page)
  const events: any[] = []
  let complete: () => void = () => undefined
  const finished = new Promise<void>(resolve => { complete = resolve })
  session.on('Tracing.dataCollected', (data: any) => { for (const e of data.value ?? []) events.push(e) })
  session.on('Tracing.tracingComplete', () => complete())
  await session.send('Tracing.start', {
    transferMode: 'ReportEvents',
    traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink.user_timing', 'v8', 'v8.execute', 'blink', 'loading'], recordMode: 'recordContinuously' }
  } as any)
  await session.send('Profiler.enable')
  await session.send('Profiler.setSamplingInterval', { interval: 200 })
  await session.send('Profiler.start')
  return {
    stop: async () => {
      const { profile } = await session.send('Profiler.stop') as any
      await session.send('Tracing.end')
      await Promise.race([finished, new Promise(resolve => setTimeout(resolve, 15_000))])
      await session.detach().catch(() => undefined)
      return { trace: events, profile }
    }
  }
}

function sourceSnippet(url: string, line: number, column: number): string {
  try {
    const base = url.split(/[\\/]/).pop() || ''
    for (const dir of [join(process.cwd(), 'out', 'renderer', 'assets'), join(process.cwd(), 'out', 'renderer')]) {
      const file = join(dir, base)
      if (!base || !existsSync(file)) continue
      const text = readFileSync(file, 'utf8').split('\n')[line] ?? ''
      return text.slice(Math.max(0, column - 30), column + 110).replace(/\s+/g, ' ')
    }
  } catch { /* unreadable */ }
  return ''
}

const r1 = (x: number): number => Math.round(x * 10) / 10

/** Self time per event name on the renderer main thread, and the tasks over 8 ms, between two trace times (µs). */
function cutTrace(trace: any[], stageUs: Record<string, number>): any {
  const click = trace.find(e => e.name === 'EventDispatch' && e.args?.data?.type === 'pointerdown')
  if (!click) return { error: 'no pointerdown in the trace' }
  const pid = click.pid
  const tid = click.tid
  const t0 = click.ts
  const doneMark = trace.find(e => e.pid === pid && String(e.name).startsWith('laneg:done'))
  const marks: Record<string, number> = {}
  for (const e of trace) if (e.pid === pid && /^laneg:/.test(String(e.name)) && marks[e.name.slice(6)] === undefined) marks[e.name.slice(6)] = r1((e.ts - t0) / 1000)
  const end = doneMark ? doneMark.ts : t0 + (stageUs.done ?? 2_000_000)
  const main = trace.filter(e => e.pid === pid && e.tid === tid && e.ph === 'X' && typeof e.dur === 'number' && e.ts + e.dur >= t0 && e.ts <= end + 50_000)
    .sort((a, b) => a.ts - b.ts || b.dur - a.dur)
  // Direct-child durations, for self time.
  const stack: any[] = []
  for (const e of main) {
    e._child = 0
    while (stack.length && stack[stack.length - 1].ts + stack[stack.length - 1].dur <= e.ts) stack.pop()
    const parent = stack[stack.length - 1]
    if (parent) { parent._child += e.dur; e._parent = parent }
    stack.push(e)
  }
  const stageNames = Object.keys(marks).sort((a, b) => marks[a] - marks[b])
  const cuts: Array<[string, number, number]> = []
  let from = 0
  for (const name of stageNames) { cuts.push([`→${name}`, from, marks[name]]); from = marks[name] }
  const selfIn = (a: number, b: number): Record<string, number> => {
    const out: Record<string, number> = {}
    for (const e of main) {
      const s = (e.ts - t0) / 1000
      const f = s + e.dur / 1000
      const overlap = Math.min(f, b) - Math.max(s, a)
      if (overlap <= 0) continue
      const self = Math.max(0, (e.dur - e._child) / 1000) * (overlap / Math.max(e.dur / 1000, 0.001))
      out[e.name] = (out[e.name] ?? 0) + self
    }
    return Object.fromEntries(Object.entries(out).filter(([, v]) => v >= 0.5).sort((x, y) => y[1] - x[1]).slice(0, 12).map(([k, v]) => [k, r1(v)]))
  }
  const doneAt = marks.done ?? (end - t0) / 1000
  const topLevel = main.filter(e => !e._parent)
  const busy = topLevel.reduce((acc, e) => {
    const s = (e.ts - t0) / 1000
    return acc + Math.max(0, Math.min(s + e.dur / 1000, doneAt) - Math.max(s, 0))
  }, 0)
  const tasks = topLevel.filter(e => e.dur >= 8_000 && (e.ts - t0) / 1000 <= doneAt + 50).map(e => {
    const inner: Record<string, number> = {}
    const walk = (x: any): void => { inner[x.name] = (inner[x.name] ?? 0) + Math.max(0, x.dur - x._child) / 1000 }
    for (const x of main) { let p = x; while (p._parent) p = p._parent; if (p === e) walk(x) }
    return { at: r1((e.ts - t0) / 1000), ms: r1(e.dur / 1000), self: Object.fromEntries(Object.entries(inner).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => [k, r1(v)])) }
  })
  return { marks, busyToDoneMs: r1(busy), stages: cuts.map(([name, a, b]) => ({ stage: name, from: a, to: b, self: selfIn(a, b) })), whole: selfIn(0, doneAt), tasks }
}

/** JS frames sampled between the click and the done mark (trace and profiler share the monotonic clock). */
function cutProfile(profile: any, fromUs: number, toUs: number): any {
  const byId = new Map<number, any>()
  const parent = new Map<number, number>()
  for (const node of profile.nodes) { byId.set(node.id, node); for (const c of node.children ?? []) parent.set(c, node.id) }
  const key = (id: number): string => {
    const f = byId.get(id)?.callFrame
    if (!f) return '?'
    const base = String(f.url || '').split(/[\\/]/).pop() || ''
    return `${f.functionName || '(anon)'}@${base || '-'}:${f.lineNumber + 1}:${f.columnNumber + 1}`
  }
  const samples: number[] = profile.samples ?? []
  const deltas: number[] = profile.timeDeltas ?? []
  const incl = new Map<string, number>()
  const self = new Map<string, number>()
  let t = profile.startTime
  let total = 0
  for (let i = 0; i < samples.length; i++) {
    t += deltas[i] ?? 0
    if (t < fromUs || t > toUs) continue
    const ms = (deltas[i + 1] ?? 0) / 1000
    const k0 = key(samples[i])
    if (/^\((idle|root)\)/.test(k0)) continue
    total += ms
    self.set(k0, (self.get(k0) ?? 0) + ms)
    const seen = new Set<string>()
    for (let id: number | undefined = samples[i]; id !== undefined; id = parent.get(id)) {
      const k = key(id)
      if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) ?? 0) + ms) }
    }
  }
  const top = (m: Map<string, number>, n: number): any[] => [...m.entries()].filter(([k]) => !/^\(root\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => {
    const m2 = /^(.*)@(.*):(\d+):(\d+)$/.exec(k)
    return [k, r1(v), m2 ? sourceSnippet(m2[2], Number(m2[3]) - 1, Number(m2[4]) - 1) : '']
  })
  return { profileStartUs: profile.startTime, windowUs: [fromUs, toUs], sampledMs: r1(total), self: top(self, 18), inclusive: top(incl, 22) }
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Scenario                                                                                                          */
/* ---------------------------------------------------------------------------------------------------------------- */

async function openOnce(app: ElectronApplication, page: Page, set: string, sample: number): Promise<void> {
  await armInputTimerUntil(page, [{ selector: PANEL, text: 'heavyfile' }])
  await armStages(page)
  const capture = await startCapture(page)
  const mainFrom = Date.now()
  await togglePanel(page, 'Changes')
  const inputMs = await readInputTimer(page, 20_000).catch(() => -1)
  await page.waitForFunction(() => (window as any).__laneGStages?.done === true, undefined, { timeout: 20_000 }).catch(() => undefined)
  await page.waitForTimeout(250)
  const { trace, profile } = await capture.stop()
  const stages = await page.evaluate(() => (window as any).__laneGStages)
  const ipc = (await readMainIpc(app, mainFrom - 50, Date.now())).map(x => ({ ch: x.ch, at: Math.round(x.t0 - stages.click), ms: x.ms, end: Math.round(x.t0 + x.ms - stages.click) }))
    .filter(x => x.at <= (stages.marks.done ? stages.marks.done - stages.click : 3_000) + 20)
  const rel: Record<string, number> = {}
  for (const [k, v] of Object.entries(stages.marks as Record<string, number>)) rel[k] = Math.round(v - stages.click)
  const cut = cutTrace(trace, {})
  const click = trace.find(e => e.name === 'EventDispatch' && e.args?.data?.type === 'pointerdown')
  const doneMark = click ? trace.find(e => e.pid === click.pid && String(e.name).startsWith('laneg:done')) : undefined
  const js = click ? cutProfile(profile, click.ts, doneMark ? doneMark.ts : click.ts + 2_000_000) : { error: 'no click' }
  emit({ set, sample, inputMs: r1(inputMs), stagesWallMs: rel, rows: stages.rows, nodes: stages.nodes, ipc })
  emit({ set, sample, trace: cut })
  emit({ set, sample, js })
  // Closed between opens, as the probe does.
  await togglePanel(page, 'Changes').catch(() => undefined)
  await page.waitForTimeout(600)
}

test('profile: Changes panel open on the heavy repository (OXE-509)', async () => {
  test.setTimeout(12 * 60_000)
  for (const launchNo of [1, 2]) {
    const root = mkdtempSync(join(tmpdir(), 'oxe-lane-g-'))
    ensureOutJunction()
    const repo = join(root, 'alpha-repo')
    const builtAt = Date.now()
    buildBigRepo(repo)
    const env = cleanEnv(root, join(root, 'oxespace.sqlite3'))
    mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.CODEX_HOME, { recursive: true })
    const app = await launchForPerf(env)
    const page = await app.firstWindow()
    const pid = app.process().pid
    try {
      const wrapped = await instrumentMain(app).catch(error => `failed: ${String(error).slice(0, 120)}`)
      await createWorkspace(page, repo, 4)
      await page.waitForTimeout(2_000)
      emit({ launch: launchNo, wrapped, repoBuildMs: Date.now() - builtAt })
      for (let i = 1; i <= 4; i++) await openOnce(app, page, `heavy-l${launchNo}`, i).catch(error => emit({ set: `heavy-l${launchNo}`, sample: i, error: String(error).slice(0, 300) }))
      shrinkChangeSet(repo)
      await page.waitForTimeout(1_000)
      for (let i = 1; i <= 3; i++) await openOnce(app, page, `light-l${launchNo}`, i).catch(error => emit({ set: `light-l${launchNo}`, sample: i, error: String(error).slice(0, 300) }))
    } finally {
      await stop(app, pid)
    }
  }
})
