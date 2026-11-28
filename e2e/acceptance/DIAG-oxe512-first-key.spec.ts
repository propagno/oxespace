/**
 * OXE-512 · DIAGNOSTIC ONLY (scratch, removed before the card closes). Runs through manual-ops.yml `acceptance` with
 * spec_ref = product_ref = oxe-perf-i-first-key. Times a key's path hop by hop, with OXESPACE_INPUT_TRACE=1 turning
 * on the app's marks (renderer r-input, main m-write / m-data / m-attach, PTY host h-write / h-out / h-flush):
 * keydown → xterm onData → main IPC → host write → first byte back → host flush → echo in the renderer.
 *
 * Order on one runner: a bare ConPTY cmd.exe outside the app (cold ConPTY input path), the 8-workspace profile,
 * launch 1 (first key of the machine's first PowerShell key), launch 2 (first key of a second session, warm machine),
 * then a bare ConPTY PowerShell outside the app. Output: `[DIAG] …` lines and `[DIAG-RAW] {json}`.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { armInputTimerUntil, readInputTimer } from '../helpers/input-timer'
import { launchForPerf } from '../helpers/perf-launch'

const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i
const REPO_FILES = 5000
const WORKSPACES: Array<{ name: string; panes: number }> = [
  { name: 'alpha-repo', panes: 4 }, { name: 'bravo-repo', panes: 2 }, { name: 'charlie-repo', panes: 2 }, { name: 'delta-repo', panes: 2 },
  { name: 'echo-repo', panes: 2 }, { name: 'foxtrot-repo', panes: 2 }, { name: 'golf-repo', panes: 2 }, { name: 'hotel-repo', panes: 2 }
]
type Entry = Record<string, unknown> & { k: string; at?: number; t?: number; id?: number; pane?: string }

function cleanEnv(root: string, dbPath: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !INHERITED.test(key)) env[key] = value
  return { ...env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: dbPath, OXESPACE_INPUT_TRACE: '1',
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'), CODEX_HOME: join(root, 'codex-home'), GIT_CEILING_DIRECTORIES: root }
}

async function killApp(app: ElectronApplication): Promise<void> {
  const pid = app.process().pid
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 15_000))])
  if (pid) {
    try { process.kill(pid, 0) } catch { return }
    try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ }
  }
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
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'initial')
  for (let i = 0; i < 300; i++) {
    const n = i * Math.floor(REPO_FILES / 300)
    writeFileSync(join(repo, 'src', `dir-${String(n % 50).padStart(2, '0')}`, `heavyfile-${String(n).padStart(4, '0')}.ts`), body(n) + `// modified ${i}\n`)
  }
}

async function createWorkspace(page: Page, dir: string, panes: number): Promise<void> {
  mkdirSync(dir, { recursive: true })
  await page.getByTestId('btn-new-workspace').click()
  await page.getByTestId('wizard-dir-input').fill(dir)
  await page.getByTestId(`wizard-layout-card-${panes}`).click()
  await page.getByTestId('wizard-launch-btn').click()
  await expect(page.locator('.workspace-host:not(.workspace-host-hidden)').getByTestId('terminal-pane')).toHaveCount(panes, { timeout: 60_000 })
}

async function switchWorkspace(page: Page, name: string): Promise<number> {
  await armInputTimerUntil(page, [{ selector: '[data-testid="sidebar-workspace-item"][data-active]', text: name },
    { selector: '.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]', visible: true }])
  await page.getByTestId('sidebar-workspace-item').filter({ hasText: name }).getByTestId('sidebar-workspace-select').click({ timeout: 5_000 })
  return await readInputTimer(page, 10_000)
}

function conpty(label: string, file: string, args: string[], electronBinary: string, env: Record<string, string>): void {
  try {
    const out = execFileSync(electronBinary, [join(process.cwd(), 'e2e', 'acceptance', 'diag-oxe512-conpty.cjs'), label, file, ...args],
      { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 90_000, cwd: process.cwd() })
    for (const line of out.split(/\r?\n/)) if (line.startsWith('[DIAG-CONPTY]')) console.log(line)
  } catch (error) { console.log(`[DIAG-CONPTY] ${JSON.stringify({ label, error: String(error).slice(0, 300) })}`) }
}

async function installRendererObservers(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __diag?: { long: Array<{ t: number; d: number }>; ev: Array<Record<string, unknown>> } }
    if (w.__diag) return
    const store = { long: [] as Array<{ t: number; d: number }>, ev: [] as Array<Record<string, unknown>> }
    w.__diag = store
    try { new PerformanceObserver(l => { for (const e of l.getEntries()) store.long.push({ t: e.startTime, d: e.duration }) }).observe({ type: 'longtask', buffered: true }) } catch { /* unsupported */ }
    try {
      new PerformanceObserver(l => {
        for (const e of l.getEntries() as unknown as Array<PerformanceEntry & { processingStart: number; processingEnd: number }>) store.ev.push({ name: e.name, t: e.startTime, d: e.duration, ps: e.processingStart, pe: e.processingEnd })
      }).observe({ type: 'event', buffered: true, durationThreshold: 16 } as PerformanceObserverInit)
    } catch { /* unsupported */ }
  })
}

const r1 = (v: number | undefined | null): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null)

/** One key 'q' into a pane, with every hop. `before` runs inside the window (e.g. the switch back), else 1 s idle. */
async function tracedKey(app: ElectronApplication, page: Page, label: string, paneId: string, before?: () => Promise<void>): Promise<number> {
  const mainFrom = await app.evaluate(() => (globalThis as unknown as { __oxeInputTrace?: unknown[] }).__oxeInputTrace?.length ?? -1)
  const w0 = await page.evaluate((id) => {
    const scope = window as unknown as { __oxeInputTrace?: Array<Record<string, unknown>>; __k?: { off: () => void; frames: number[]; data: Array<Record<string, unknown>>; down: Record<string, number> | null; done: number | null } }
    scope.__k?.off()
    scope.__oxeInputTrace = []
    const T = (): number => performance.timeOrigin + performance.now()
    const k = { off: () => undefined as void, frames: [] as number[], data: [] as Array<Record<string, unknown>>, down: null as Record<string, number> | null, done: null as number | null }
    let raf = 0
    const loop = (): void => { k.frames.push(T()); raf = requestAnimationFrame(loop) }
    raf = requestAnimationFrame(loop)
    const onKey = (ev: KeyboardEvent): void => { if (k.down === null && ev.key === 'q') k.down = { ts: performance.timeOrigin + ev.timeStamp, run: T() } }
    const off = window.oxe.terminal.onData(id, d => {
      const at = T()
      k.data.push({ at, len: d.data.length, s: d.data.slice(0, 32), seq: d.seq ?? null, q: d.data.includes('q') })
      if (k.down !== null && k.done === null && d.data.includes('q')) k.done = at
    })
    window.addEventListener('keydown', onKey, true)
    k.off = () => { off(); window.removeEventListener('keydown', onKey, true); cancelAnimationFrame(raf) }
    scope.__k = k
    return { t: performance.now(), stats: window.oxe.terminal.getTransportStats?.() ?? null }
  }, paneId)
  if (before) await before(); else await page.waitForTimeout(1_000)
  await page.locator(`[data-testid="terminal-pane"][data-pane-id="${paneId}"]`).click({ timeout: 5_000 })
  await page.keyboard.press('q')
  await page.waitForFunction(() => (window as unknown as { __k: { done: number | null } }).__k.done !== null, undefined, { timeout: 15_000 }).catch(() => undefined)
  await page.waitForTimeout(1_000)
  const r = await page.evaluate((t0) => {
    const scope = window as unknown as { __oxeInputTrace?: Array<Record<string, unknown>>; __k: { off: () => void; frames: number[]; data: Array<Record<string, unknown>>; down: Record<string, number> | null; done: number | null }; __diag: { long: Array<{ t: number; d: number }>; ev: Array<Record<string, unknown>> } }
    const k = scope.__k
    k.off()
    const now = performance.now()
    const gaps = k.frames.slice(1).map((f, i) => f - k.frames[i])
    return {
      down: k.down, done: k.done, data: k.data, input: scope.__oxeInputTrace ?? [],
      maxFrameGap: gaps.length ? Math.max(...gaps) : null, frames: k.frames.length,
      long: scope.__diag.long.filter(e => e.t >= t0 && e.t < now).map(e => [Math.round(e.t + performance.timeOrigin), Math.round(e.d)]),
      ev: scope.__diag.ev.filter(e => (e.t as number) >= t0 && (e.t as number) < now).map(e => ({ ...e, t: Math.round((e.t as number) + performance.timeOrigin) })),
      stats: window.oxe.terminal.getTransportStats?.() ?? null
    }
  }, w0.t)
  const main = (await app.evaluate((_e, from) => {
    const store = (globalThis as unknown as { __oxeInputTrace?: Array<Record<string, unknown>> }).__oxeInputTrace ?? []
    return { binds: store.filter(e => e.k === 'm-bind'), slice: from >= 0 ? store.slice(from) : [] }
  }, mainFrom)) as { binds: Entry[]; slice: Entry[] }
  await page.keyboard.press('Backspace')
  const ids = main.binds.filter(b => b.pane === paneId).map(b => b.id)
  const id = ids[ids.length - 1]
  const down = r.down?.ts ?? null
  const rInput = (r.input as Entry[]).find(e => e.k === 'r-input' && e.pane === paneId && String(e.d).includes('q'))?.at as number | undefined
  const mWrite = main.slice.find(e => e.k === 'm-write' && e.pane === paneId && String(e.d).includes('q'))?.at
  const after = (k: string, from: number | undefined): Entry | undefined => from === undefined ? undefined : main.slice.find(e => e.k === k && e.id === id && ((e.t as number) ?? (e.at as number)) >= from - 5)
  const hWrite = after('h-write', mWrite)
  const hOut = after('h-out', hWrite?.t as number | undefined)
  const hFlush = after('h-flush', hOut?.t as number | undefined)
  const mData = hFlush ? main.slice.find(e => e.k === 'm-data' && e.id === id && (e.at as number) >= (hFlush.t as number) - 5) : undefined
  const hop = (a: number | undefined | null, b: number | undefined | null): number | null => (typeof a === 'number' && typeof b === 'number' ? r1(b - a) : null)
  const echo = hop(down, r.done)
  const summary = {
    label, pane: paneId, id, echo,
    inputDelay: hop(down, r.down?.run), keydownToOnData: hop(down, rInput), toMain: hop(rInput, mWrite), mainToHost: hop(mWrite, hWrite?.t as number),
    hostWrite: hop(hWrite?.t as number, hWrite?.t1 as number), ptyEcho: hop(hWrite?.t1 as number, hOut?.t as number), batch: hop(hOut?.t as number, hFlush?.t as number),
    hostToRenderer: hop(hFlush?.t as number, r.done), hostToMain: hop(hFlush?.t as number, mData?.at as number),
    flushDirect: hFlush?.direct ?? null, hostPaused: hWrite?.paused ?? null, maxFrameGap: r1(r.maxFrameGap), longTasks: r.long, slowEvents: r.ev
  }
  console.log(`[DIAG] ${label}: echo ${echo} ms | input delay ${summary.inputDelay} · keydown→onData ${summary.keydownToOnData} · →main ${summary.toMain} · main→host ${summary.mainToHost} · host write ${summary.hostWrite} · ConPTY+shell echo ${summary.ptyEcho} · batch ${summary.batch} · host→renderer ${summary.hostToRenderer} (direct ${summary.flushDirect}) | max frame gap ${summary.maxFrameGap} · long tasks ${JSON.stringify(r.long)} · slow events ${JSON.stringify(r.ev.map(e => [e.name, Math.round(e.d as number), Math.round((e.ps as number) - (e.t as number))]))}`)
  const relevant = main.slice.filter(e => e.id === id || e.pane === paneId || e.k === 'm-attach' || e.k === 'm-detach' || e.k === 'm-resize' || e.k === 'h-resize' || e.k === 'h-route')
    .filter(e => e.k !== 'm-data' || e.id === id).slice(0, 400)
  console.log(`[DIAG-RAW] ${JSON.stringify({ summary, down: r.down, done: r.done, input: r.input, data: r.data.slice(0, 40), main: relevant, statsBefore: w0.stats, statsAfter: r.stats })}`)
  return echo ?? NaN
}

async function activePanes(page: Page): Promise<string[]> {
  return page.locator('.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-pane-id') ?? '').filter(Boolean))
}
async function waitRunning(page: Page, ids: string[]): Promise<void> {
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    const n = await page.evaluate(async (ids) => { let n = 0; for (const id of ids) { try { if ((await window.oxe.terminal.status(id)).running) n++ } catch { /* not yet */ } } return n }, ids)
    if (n === ids.length) return
    await page.waitForTimeout(100)
  }
}

test.describe.serial('DIAG OXE-512 first key', () => {
  test('first key path, fresh and revealed panes', async () => {
    test.setTimeout(30 * 60_000)
    const link = join(process.cwd(), 'e2e', 'out')
    if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
    const root = mkdtempSync(join(tmpdir(), 'oxe512-'))
    const dbPath = join(root, 'oxespace.sqlite3')
    const env = cleanEnv(root, dbPath)
    mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.CODEX_HOME, { recursive: true })
    const electronBinary = (await import('electron') as unknown as { default: string }).default
    const win = process.platform === 'win32'

    // Bare ConPTY cmd.exe first: the ConPTY input path's own first key, before any PowerShell key on this machine.
    if (win) { conpty('cmd #1 (machine first ConPTY key)', 'cmd.exe', ['/d'], electronBinary, env); conpty('cmd #2', 'cmd.exe', ['/d'], electronBinary, env) }

    const bigRepo = join(root, WORKSPACES[0].name)
    buildBigRepo(bigRepo)
    {
      const app = await launchForPerf(env)
      const page = await app.firstWindow()
      await page.getByTestId('btn-new-workspace').waitFor({ timeout: 60_000 })
      for (const w of [...WORKSPACES].reverse()) await createWorkspace(page, w.name === WORKSPACES[0].name ? bigRepo : join(root, w.name), w.panes)
      await page.waitForTimeout(3_000)
      await killApp(app)
    }

    for (let launch = 1; launch <= 2; launch++) {
      const app = await launchForPerf(env)
      const page = await app.firstWindow()
      const L = `L${launch}`
      try {
        await page.locator('.workspace-host:not(.workspace-host-hidden) [data-testid="terminal-pane"]').first().waitFor({ state: 'visible', timeout: 60_000 })
        await installRendererObservers(page)
        const panes = await activePanes(page)
        await waitRunning(page, panes)
        await page.waitForTimeout(8_000)
        const activeText = (await page.locator('[data-testid="sidebar-workspace-item"][data-active]').first().textContent({ timeout: 5_000 })) ?? ''
        const home = WORKSPACES.find(w => activeText.includes(w.name)) ?? WORKSPACES[0]
        const away = WORKSPACES.find(w => w.name !== home.name)!
        console.log(`[DIAG] ${L}: home ${home.name} panes ${JSON.stringify(panes)}`)
        await tracedKey(app, page, `${L} key 1, fresh pane (first key of the session)`, panes[2] ?? panes[0])
        await page.waitForTimeout(4_000)
        await tracedKey(app, page, `${L} key 2, same pane warm`, panes[2] ?? panes[0])
        await tracedKey(app, page, `${L} key 3, second fresh pane`, panes[3] ?? panes[1])
        await tracedKey(app, page, `${L} key 4, second pane warm`, panes[3] ?? panes[1])
        // v6 reveal: key in R, away 3 s, back, key at once.
        for (let i = 1; i <= 3; i++) {
          await tracedKey(app, page, `${L} reveal ${i}: key before switching away`, panes[0])
          await switchWorkspace(page, away.name)
          await page.waitForTimeout(3_000)
          await tracedKey(app, page, `${L} reveal ${i}: first key after switching back`, panes[0], async () => { await switchWorkspace(page, home.name) })
          await tracedKey(app, page, `${L} reveal ${i}: second key after switching back`, panes[0])
        }
        if (launch === 1) {
          // v5 reveal: 16 switches across the 8 workspaces (the warm pool's LRU parks panes), back home, key in pane 2.
          for (let round = 0; round < 2; round++) for (const w of WORKSPACES.filter(x => x.name !== home.name).concat(home)) await switchWorkspace(page, w.name).catch(() => 0)
          await tracedKey(app, page, `${L} after 16 switches: first key, pane 2`, panes[1], async () => { await page.waitForTimeout(0) })
          await tracedKey(app, page, `${L} after 16 switches: second key, pane 2`, panes[1])
          await tracedKey(app, page, `${L} after 16 switches: third key, pane 2`, panes[1])
        } else {
          // Parked by idle TTL (60 s hidden): away 65 s, back, key.
          await switchWorkspace(page, away.name)
          await page.waitForTimeout(65_000)
          await tracedKey(app, page, `${L} parked 65 s: first key after switching back`, panes[0], async () => { await switchWorkspace(page, home.name) })
          await tracedKey(app, page, `${L} parked 65 s: second key`, panes[0])
          await tracedKey(app, page, `${L} parked 65 s: other pane first key`, panes[1])
        }
      } finally { await killApp(app) }
    }

    if (win) { conpty('powershell #1 (after the app)', 'powershell.exe', ['-NoLogo'], electronBinary, env); conpty('powershell #2', 'powershell.exe', ['-NoLogo'], electronBinary, env) }
  })
})
