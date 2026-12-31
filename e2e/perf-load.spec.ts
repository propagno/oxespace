/**
 * The app under real terminal load (OXE-120, 1.5.2): what the mocked-native benchmark hides. A workspace of 10 real
 * PTY panes, 8 of them printing ~1 MB/s of ANSI-coloured text for 20 s and 1 idle pane where keys are typed, measured
 * in 3 rounds:
 *  - main:loop: the main process's event-loop delay, with the recorder the performance journal uses for `main:loop`
 *    (monitorEventLoopDelay, 20 ms resolution, perf-journal.ts), reset at each round's start. Reported net of the
 *    recorder's tick, with the journal's formula (shared/perfLoop.ts, OXE-386): an idle loop reads about 1 ms, not 21;
 *    the series before 22/11 is raw and not comparable;
 *  - key echo: a key typed in the idle pane, from the key event to its echo arriving from the PTY;
 *  - Ctrl K: from the key to the first command palette item painted;
 *  - workspace switch: from the click to the other workspace's grid active (to a second workspace and back);
 *  - working set: every process of the app, at the peak while loaded and 10 s after the load ends.
 * Report only (CA-5): the first runs on main set the limits; until e2e/perf-load-limits.json exists nothing here fails
 * on a number. What fails is a load that did not happen (CA-4) or a run that reached the user's data (CA-6).
 * Lines: `[LOAD] <metric> median=<v> p95=<v> <unit>`, on stdout and in OXESPACE_LOAD_RESULTS (default
 * test-results/perf-load/results.txt), which .github/workflows/perf-load.yml publishes. CI only (RT-1).
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { LOOP_RESOLUTION_MS } from '../shared/perfLoop'
import { readLoop, startLoopRecorder } from './helpers/main-loop'
import { armInputTimerUntil, readInputTimer } from './helpers/input-timer'
import { launchForPerf } from './helpers/perf-launch'

const ROUNDS = Number(process.env.OXESPACE_LOAD_ROUNDS ?? 3)
if (!Number.isInteger(ROUNDS) || ROUNDS < 1 || ROUNDS > 99) throw Error('Expected 1 to 99 load rounds')
// Keep the release scenario unchanged. The attached-only control isolates live
// delivery from deliberate background throttling when a workspace is parked.
const LOADERS = Number(process.env.OXESPACE_LOAD_PANES ?? 8)
if (LOADERS !== 1 && LOADERS !== 8) throw Error('Expected 1 or 8 terminal generators')
const ATTACHED_ONLY = process.env.OXESPACE_LOAD_ATTACHED_ONLY === '1'
const LOAD_SECONDS = 20
const LOAD_BYTES = 20 * 1024 * 1024
const RESULTS = process.env.OXESPACE_LOAD_RESULTS || join(process.cwd(), 'test-results', 'perf-load', 'results.txt')
const LIMITS_FILE = join(process.cwd(), 'e2e', 'perf-load-limits.json')
/** Variables of the live app that a run must never inherit (CA-6); the launcher sets its own few. */
const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i

/** Prints LOAD_BYTES over LOAD_SECONDS in 50 ms steps, ANSI colours on every line, then exits. */
const LOADER = `
const total = ${LOAD_BYTES}, seconds = ${LOAD_SECONDS}
const fs = require('node:fs')
const [, , round, pane] = process.argv
const flag = __filename + '.' + round
const prefix = 'L' + round.padStart(2, '0')
const line = (n) => '\\x1b[3' + (n % 7 + 1) + 'm' + prefix + String(n).padStart(6, '0') + 'load '.repeat(16) + '\\x1b[0m\\r\\n'
if (line(0).length !== 100) throw Error('expected 100-byte records')
let sent = 0, n = 0
let start = 0
fs.writeFileSync(flag + '.' + pane + '.ready', '')
const tick = () => {
  if (!start) {
    if (!fs.existsSync(flag + '.go')) return setTimeout(tick, 50)
    start = Date.now()
  }
  // Bound catch-up writes on slow consoles and wait for each write before allocating the next.
  const due = Math.min(total, sent + 52500, Math.floor(total * (Date.now() - start) / (seconds * 1000) / 100) * 100)
  if (due <= sent) return setTimeout(tick, 50)
  let chunk = ''
  while (sent + chunk.length < due) chunk += line(n++)
  if (sent + chunk.length > total) chunk = chunk.slice(0, total - sent)
  sent += chunk.length
  process.stdout.write(chunk, () => {
    if (sent === total) fs.writeFileSync(flag + '.' + pane + '.done', String(sent))
    else setImmediate(tick)
  })
}
tick()
`

interface Samples { [metric: string]: { unit: 'ms' | 'MB'; values: number[] } }
const samples: Samples = {}
const bytesPerRound: number[] = []
const deliveredPerPane: number[][] = []
let launchEnv: Record<string, string> = {}

function add(metric: string, unit: 'ms' | 'MB', value: number): void {
  if (!Number.isFinite(value)) return
  ;(samples[metric] ??= { unit, values: [] }).values.push(value)
}
function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]
}
function loadLines(all: Samples): string[] {
  return Object.entries(all).map(([metric, { unit, values }]) => values.length
    ? `[LOAD] ${metric} median=${quantile(values, 0.5).toFixed(1)} p95=${quantile(values, 0.95).toFixed(1)} ${unit} (n=${values.length})`
    : `[LOAD] ${metric} — not measured`)
}

/** The launch environment: the runner's, minus anything of the live app, plus a temporary profile (CA-6). */
function cleanEnv(root: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !INHERITED.test(key)) env[key] = value
  return { ...env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: join(root, 'db.sqlite3') }
}

async function createWorkspace(page: Page, root: string, panes: number): Promise<void> {
  mkdirSync(root, { recursive: true })
  await page.getByTestId('btn-new-workspace').click()
  await page.getByTestId('wizard-dir-input').fill(root)
  const layout = page.getByTestId(`wizard-layout-card-${panes}`)
  if (await layout.getAttribute('tabindex') === '-1') await page.getByTestId('wizard-more-layouts-btn').click()
  await layout.click()
  await expect(layout).toHaveAttribute('aria-checked', 'true')
  await page.getByTestId('wizard-launch-btn').click()
  const host = page.locator('.workspace-host:not(.workspace-host-hidden)')
  await expect(host.getByTestId('terminal-pane')).toHaveCount(panes, { timeout: 60_000 })
  await expect(host.getByTestId('terminal-status-label').filter({ hasText: 'running' })).toHaveCount(panes, { timeout: 90_000 })
}

async function workingSetMb(app: ElectronApplication): Promise<number> {
  return await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().reduce((sum, metric) => sum + metric.memory.workingSetSize, 0) / 1024)
}

// ConPTY adds cursor positioning and redraws as a function of pane width. Measure raw
// traffic separately from source records. A replay cannot compensate for a missing row.
interface LoadCounter {
  total: number
  raw: number
  repeated: number
  panes: number[]
  background: number[]
  off: Array<() => void>
}
async function countBytes(page: Page, paneIds: string[], round: number): Promise<void> {
  await page.evaluate(({ ids, round, bytes }) => {
    const scope = window as unknown as { __oxeLoadBytes?: LoadCounter }
    scope.__oxeLoadBytes?.off.forEach(off => off())
    const counter: LoadCounter = { total: 0, raw: 0, repeated: 0, panes: ids.map(() => 0), background: ids.map(() => 0), off: [] }
    const prefix = 'L' + String(round).padStart(2, '0')
    ids.forEach((id, index) => {
      const seen = new Uint8Array(Math.ceil(bytes / 100))
      let tail = ''
      // Main sends throttled activity instead of data while a pane is detached.
      // Never count these notifications as proof of receiving a source record.
      counter.off.push(window.oxe.terminal.onActivity(id, () => { counter.background[index]++ }))
      counter.off.push(window.oxe.terminal.onData(id, event => {
        counter.raw += event.data.length
        const data = tail + event.data
        tail = data.slice(-8)
        for (let at = data.indexOf(prefix); at !== -1 && at + 9 <= data.length; at = data.indexOf(prefix, at + 1)) {
          const digits = data.slice(at + 3, at + 9)
          if (!/^\d{6}$/.test(digits)) continue
          const n = Number(digits)
          if (n >= seen.length) continue
          if (seen[n]) { counter.repeated++; continue }
          seen[n] = 1
          const size = Math.min(100, bytes - n * 100)
          counter.panes[index] += size
          counter.total += size
        }
      }))
    })
    scope.__oxeLoadBytes = counter
  }, { ids: paneIds, round, bytes: LOAD_BYTES })
}
const readBytes = (page: Page) => page.evaluate(() => {
  const { total, raw, repeated, panes, background } = (window as unknown as { __oxeLoadBytes: LoadCounter }).__oxeLoadBytes
  return { total, raw, repeated, panes, background }
})

/** A key typed in the idle pane, from its key event to its echo arriving from the PTY. */
async function keyEcho(page: Page, idlePane: string): Promise<number> {
  await page.evaluate((id) => {
    const scope = window as unknown as { __oxeEcho?: { start: number | null; done: number | null; off: () => void } }
    scope.__oxeEcho?.off()
    const echo = { start: null as number | null, done: null as number | null, off: () => undefined as void }
    const onKey = (event: KeyboardEvent): void => { if (echo.start === null && event.key === 'a') echo.start = event.timeStamp }
    const offData = window.oxe.terminal.onData(id, event => { if (echo.start !== null && echo.done === null && event.data.includes('a')) echo.done = performance.now() })
    window.addEventListener('keydown', onKey, true)
    echo.off = () => { offData(); window.removeEventListener('keydown', onKey, true) }
    scope.__oxeEcho = echo
  }, idlePane)
  await page.keyboard.press('a')
  await page.waitForFunction(() => (window as unknown as { __oxeEcho: { done: number | null } }).__oxeEcho.done !== null, undefined, { timeout: 10_000 })
  const ms = await page.evaluate(() => { const echo = (window as unknown as { __oxeEcho: { start: number; done: number; off: () => void } }).__oxeEcho; echo.off(); return echo.done - echo.start })
  await page.keyboard.press('Backspace')
  return ms
}

const shot = new Set<string>()
async function measure(page: Page, label: string, unit: 'ms', run: () => Promise<number>): Promise<void> {
  try { add(label, unit, await run()) } catch (error) {
    console.log(`[LOAD] ${label} — one sample not measured: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
    if (label === 'workspace switch → grid' && error instanceof Error) {
      // Preserve Playwright's actionability diagnostics without dumping page content.
      const calls = error.message.split('\n').filter(line => /intercepts pointer events|not stable|not visible|retrying click|waiting for element|performing click/.test(line))
      console.log('[LOAD] switch actionability', calls.slice(-8).map(line => line.slice(0, 180)))
    }
    // The first miss of each measure leaves what the window showed, for the artifact.
    if (shot.has(label)) return
    shot.add(label)
    const state = await page.evaluate(() => ({
      dialogs: document.querySelectorAll('[role="dialog"]').length,
      options: document.querySelectorAll('[role="option"], [cmdk-item]').length,
      focused: `${document.activeElement?.tagName ?? ''}.${(document.activeElement as HTMLElement | null)?.className ?? ''}`.slice(0, 120),
      workspaces: Array.from(document.querySelectorAll('[data-testid="sidebar-workspace-item"]')).map(node => `${(node.textContent ?? '').trim().slice(0, 40)}:${(node as HTMLElement).offsetParent ? 'shown' : 'hidden'}`)
    })).catch(() => null)
    console.log(`[LOAD] ${label} — window state: ${JSON.stringify(state)}`)
    await page.screenshot({ path: join(dirname(RESULTS), `${label.replace(/[^a-z0-9]+/gi, '-')}.png`) }).catch(() => undefined)
  }
}

test.describe.serial('the app under real terminal load (OXE-120)', () => {
  test('cenário de carga', async () => {
    test.setTimeout(15 * 60_000)
    console.log('[LOAD] scenario', { generators: LOADERS, attachedOnly: ATTACHED_ONLY, rounds: ROUNDS })
    const link = join(process.cwd(), 'e2e', 'out')
    if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
    const root = mkdtempSync(join(tmpdir(), 'oxe-load-'))
    const loader = join(root, 'load.cjs')
    writeFileSync(loader, LOADER)
    launchEnv = cleanEnv(root)
    let launched: ElectronApplication | undefined
    let sampler: ReturnType<typeof setInterval> | undefined
    const failures: unknown[] = []
    try {
      const app = await launchForPerf(launchEnv)
      launched = app
      const page = await app.firstWindow()
      console.log('[LOAD] graphics', await app.evaluate(({ app }) => app.getGPUFeatureStatus()))
      // Record event timing only. Capturing input text, terminal output or a full trace
      // would interfere with the load and could disclose commands.
      await page.evaluate(() => {
        const marks: string[] = []
        const mark = (event: string, at = performance.now()) => {
          if (marks.length < 120) marks.push(Math.round(at) + '/' + event)
        }
        for (const kind of ['pointerdown', 'pointerup', 'click']) {
          document.addEventListener(kind, event => {
            if (!(event.target instanceof Element) || !event.target.closest('[data-testid="sidebar-workspace-select"]')) return
            mark(kind)
            if (kind === 'click') requestAnimationFrame(() => mark('frame'))
          }, true)
        }
        new PerformanceObserver(list => {
          for (const item of list.getEntries()) if (item.duration > 150) mark('busy-' + Math.round(item.duration), item.startTime)
        }).observe({ type: 'longtask' })
        Object.assign(window, { __oxeSwitchMarks: marks })
      })
      // The second workspace first: the measured one (10 panes) is then the active one.
      await createWorkspace(page, join(root, 'beta-repo'), 1)
      await createWorkspace(page, join(root, 'alpha-repo'), 10)
      const host = page.locator('.workspace-host:not(.workspace-host-hidden)')
      const paneIds = await host.getByTestId('terminal-pane').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-pane-id') ?? ''))
      expect(paneIds.filter(Boolean)).toHaveLength(10)
      const loaders = paneIds.slice(0, LOADERS)
      const idle = paneIds[LOADERS]
      // A running PTY can still be initializing its shell profile. Only retry a harmless probe.
      await expect.poll(async () => {
        // Echo timing also needs a ready shell on the idle pane.
        const pending = [...loaders, idle].map((paneId, i) => ({ paneId, file: join(root, 'shell-' + i) }))
          .filter(({ file }) => !existsSync(file))
        for (const { paneId, file } of pending) {
          await page.evaluate(({ paneId, data }) => window.oxe.terminal.write({ paneId, data }),
            { paneId, data: `echo ready > "${file}"\r` })
        }
        return pending.length
      }, { timeout: 60_000, intervals: [1500, 3000] }).toBe(0)
      const hasLoop = await startLoopRecorder(app)
      if (!hasLoop) console.log('[LOAD] main:loop — not measured: process.getBuiltinModule is missing in this Electron')
      else console.log(`[LOAD] main:loop — net of the recorder's ${LOOP_RESOLUTION_MS} ms tick, as the performance journal reads it (OXE-386; the raw series before 22/11 is not comparable)`)

      for (let round = 1; round <= ROUNDS; round++) {
        await countBytes(page, loaders, round)
        const flag = `${loader}.${round}`
        for (const [index, paneId] of loaders.entries()) {
          await page.evaluate(({ paneId, command }) => window.oxe.terminal.write({ paneId, data: command }),
            { paneId, command: `node "${loader}" ${round} ${index}\r` })
        }
        await expect.poll(() => loaders.filter((_, i) => existsSync(`${flag}.${i}.ready`)).length,
          { timeout: 45_000, message: 'every generator reached its starting barrier' }).toBe(LOADERS)
        const workspaceButton = (label: string) => page.getByTestId('sidebar-workspace-item')
          .filter({ hasText: label }).getByTestId('sidebar-workspace-select')
        // Focus is setup. Do it while all generators are waiting at the barrier.
        await host.locator(`[data-testid="terminal-pane"][data-pane-id="${idle}"]`).click({ timeout: 5_000 })
        if (hasLoop) await startLoopRecorder(app)
        writeFileSync(`${flag}.go`, '')
        const startedAt = Date.now()
        let peak = 0
        sampler = setInterval(() => { void workingSetMb(app).then(mb => { peak = Math.max(peak, mb) }).catch(() => undefined) }, 1000)

        // Every sample is taken while the 8 panes are still printing; a sample past the load would measure nothing.
        const loaded = (): boolean => Date.now() - startedAt < (LOAD_SECONDS - 1) * 1000
        for (let i = 0; i < 5 && loaded(); i++) await measure(page, 'key echo (idle pane)', 'ms', () => keyEcho(page, idle))
        for (let i = 0; i < 3 && loaded(); i++) {
          // The palette opens with an empty search and lists nothing until a letter is typed (1.5.2), so its first
          // item is the first result: Ctrl K, then "a", until an option is painted. Closed again whatever happened,
          // or it would cover the window for every later sample.
          await measure(page, 'Ctrl K → first item', 'ms', async () => {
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
          })
        }
        // A round trip is indivisible. Starting a switch near the cutoff used to strand the
        // next round in beta, with parked panes delivering only background notifications.
        if (!ATTACHED_ONLY && loaded()) {
          const profile = process.platform === 'win32' && round === 1
          if (profile) await app.evaluate(async ({BrowserWindow}) => {
            const client = BrowserWindow.getAllWindows().find(w=>w.isVisible())!.webContents.debugger
            client.attach('1.3')
            await client.sendCommand('Profiler.enable')
            await client.sendCommand('Profiler.setSamplingInterval',{interval:4000})
            await client.sendCommand('Profiler.start')
          })
          for (const label of ['beta-repo', 'alpha-repo']) {
            if (!loaded()) break
            await measure(page, 'workspace switch → grid', 'ms', async () => {
              await armInputTimerUntil(page, [{ selector: '[data-testid="sidebar-workspace-item"][data-active]', text: label }])
              const started = Date.now()
              try { await workspaceButton(label).click({ timeout: 5_000 }) }
              finally { console.log('[LOAD] switch click elapsed', label, Date.now() - started) }
              return await readInputTimer(page, 5_000)
            })
          }
          if (profile) console.log('[LOAD] profile', await app.evaluate(async ({BrowserWindow}) => {
            const client = BrowserWindow.getAllWindows().find(w=>w.isVisible())!.webContents.debugger
            try {
              const {profile} = await client.sendCommand('Profiler.stop')
              type Node = { id:number; hitCount:number; children?:number[]; callFrame:{url:string; functionName:string; lineNumber:number;columnNumber:number} }
              const nodes: Node[] = profile.nodes
              const parents = new Map<number,Node>()
              for (const n of nodes) for (const c of n.children ?? []) parents.set(c,n)
              const loc = (n:Node) => n.callFrame.url.split('/').pop()?.split('?')[0].slice(-35)+'@'+(n.callFrame.lineNumber+1)+':'+(n.callFrame.columnNumber+1)+' '+n.callFrame.functionName.slice(0,40)
              return nodes.sort((a,b)=>b.hitCount-a.hitCount).slice(0,15).map(n=>{
                const chain = [loc(n)]
                for (let p=parents.get(n.id); p && chain.length<6;p=parents.get(p.id)) chain.push(loc(p))
                return n.hitCount+' '+chain.join(' < ')
              })
            } finally {client.detach()}
          }))
          // Recovery is deliberately outside the timed samples.
          if (!(await host.locator(`[data-testid="terminal-pane"][data-pane-id="${idle}"]`).isVisible())) await workspaceButton('alpha-repo').click()
          await expect(host.getByTestId('terminal-pane')).toHaveCount(10)
        }

        // The load ends on its own; wait for it (and its last bytes), then the memory 10 s later.
        // Keep the original input timing window. Allow backpressured generators to drain
        // before starting another round and report this time separately.
        const deadline = startedAt + (LOAD_SECONDS + 70) * 1000
        console.log('[LOAD] switch timeline', await page.evaluate(() => {
          const marks = (window as unknown as { __oxeSwitchMarks: string[] }).__oxeSwitchMarks
          return marks.splice(0).join(' ')
        }))
        let last = -1, now = await readBytes(page)
        const finished = () => loaders.every((_, i) => existsSync(`${flag}.${i}.done`))
        while (Date.now() < deadline && (!finished() || now.panes.some(bytes => bytes < LOAD_BYTES * 0.9) || now.raw !== last)) {
          await page.waitForTimeout(1000)
          last = now.raw; now = await readBytes(page)
        }
        clearInterval(sampler)
        console.log('[LOAD] drain', { elapsedMs: Date.now() - startedAt, raw: now.raw, perPane: now.panes, background: now.background })
        if (ATTACHED_ONLY) expect(now.background.every(count => count === 0), 'all generators stayed attached').toBe(true)
        expect(finished(), 'all generators flushed stdout').toBe(true)
        bytesPerRound.push(now.total)
        deliveredPerPane.push(now.panes)
        if (hasLoop) {
          const loop = await readLoop(app)
          add('main:loop p95', 'ms', loop.p95)
          add('main:loop max', 'ms', loop.max)
        }
        add('working set at peak', 'MB', Math.max(peak, await workingSetMb(app)))
        await page.waitForTimeout(10_000)
        add('working set 10 s after', 'MB', await workingSetMb(app))
        console.log(`[LOAD] round ${round}: ${(now.total / 2 ** 20).toFixed(1)} MiB of unique records, ${(now.raw / 2 ** 20).toFixed(1)} Mi characters raw, ${now.repeated} repeated markers, ${((Date.now() - startedAt) / 1000).toFixed(0)} s`, now.panes)
      }
    } catch (error) {
      failures.push(error)
    } finally {
      clearInterval(sampler)
      // The Playwright config owns the close deadline. Never start a competing
      // process-tree kill from this spec or look up a potentially recycled PID.
      if (launched) {
        try {
          const child = launched.process()
          await launched.close()
          expect(child.exitCode, 'load test app exited normally').toBe(0)
        } catch (error) { failures.push(error) }
      }
      // Chromium can briefly retain a profile lock after Windows signals process exit.
      try {
        rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
      } catch (error) { failures.push(error) }
    }
    if (failures.length === 1) throw failures[0]
    if (failures.length) throw new AggregateError(failures, 'Load test and teardown failed')
  })

  test('medidas sob carga', () => {
    for (const metric of ['main:loop p95', 'key echo (idle pane)', 'Ctrl K → first item', 'workspace switch → grid', 'working set at peak', 'working set 10 s after']) {
      if (ATTACHED_ONLY && metric === 'workspace switch → grid') continue
      expect(samples[metric]?.values.length ?? 0, `${metric} was measured`).toBeGreaterThan(0)
    }
  })

  test('saída [LOAD]', () => {
    const lines = [...loadLines(samples), `[LOAD] bytes per round ${bytesPerRound.map(bytes => (bytes / 2 ** 20).toFixed(1)).join(' / ')} MiB (expected ${(LOADERS * LOAD_BYTES / 2 ** 20).toFixed(0)})`]
    for (const line of lines) console.log(line)
    mkdirSync(dirname(RESULTS), { recursive: true })
    writeFileSync(RESULTS, `${lines.join('\n')}\n`)
    expect(lines.filter(line => /^\[LOAD\] .+ median=[\d.]+ p95=[\d.]+ (ms|MB)/.test(line)).length).toBeGreaterThanOrEqual(ATTACHED_ONLY ? 5 : 6)
  })

  test('carga real', () => {
    // Proof that the load happened: the 8 panes received within 10% of 8 × 20 MB in every round.
    expect(bytesPerRound).toHaveLength(ROUNDS)
    for (const panes of deliveredPerPane) {
      expect(panes).toHaveLength(LOADERS)
      for (const bytes of panes) expect(bytes).toBeGreaterThanOrEqual(LOAD_BYTES * 0.9)
    }
    for (const bytes of bytesPerRound) expect(Math.abs(bytes - LOADERS * LOAD_BYTES) / (LOADERS * LOAD_BYTES)).toBeLessThanOrEqual(0.1)
  })

  test('modo relatório', () => {
    // No limits until the first 5 runs on main set them (CA-5): the numbers above are reported, never enforced.
    expect(existsSync(LIMITS_FILE), 'e2e/perf-load-limits.json comes from the first 5 runs on main').toBe(false)
  })

  test('sem dados do usuário', () => {
    expect(Object.keys(launchEnv).filter(key => INHERITED.test(key)).sort()).toEqual(['OXESPACE_DB_PATH', 'OXESPACE_DISABLE_SINGLE_INSTANCE', 'OXESPACE_E2E_MOCK_NATIVE'])
    expect(launchEnv.OXESPACE_DB_PATH.startsWith(tmpdir())).toBe(true)
  })
})
