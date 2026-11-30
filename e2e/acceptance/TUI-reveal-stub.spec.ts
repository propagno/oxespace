/**
 * Lane M3 · A TUI pane revealed by a workspace switch must show a whole frame (its last good one, or the new one)
 * within ~100 ms, never a cleared screen with one line (latencia.mp4, 27.5 → 30.5 s: Antigravity's "? for shortcuts"
 * alone at the top of an empty pane for ~3 s). Runs on CI through manual-ops.yml `acceptance`.
 *
 * Stand-ins (Node), modelled on Antigravity CLI: on a size change (resize event or a 50 ms size poll) it clears the
 * screen, prints the `? for shortcuts` stub, and draws its whole frame only STUB_MS (3 s) later.
 *  - agy-alt: alternate screen; the frame is `AGY-FRAME <n> HEAD <cols>x<rows>` … `? for shortcuts  READY<n>`.
 *  - agy-ink: normal buffer; clears screen and scrollback, then prints a long history and the prompt (like Ink's <Static>).
 * Cases (one fresh workspace per stand-in, each revealed from the other workspace by a sidebar click):
 *  warm-same (away 5 s), warm-resized (window −180 px while away), evicted-same (away 65 s, past the warm TTL),
 *  evicted-resized. Each reveal is watched for 5 s, every animation frame: when a whole frame first shows (old or new)
 *  and how many frames showed the stub alone or an empty pane.
 * Output: `[REVEAL] <tui> <case> whole=<ms> stub-frames=<n> blank-frames=<n> …` and a summary.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { launchForPerf } from '../helpers/perf-launch'

const RESULTS = join(process.cwd(), 'test-results', 'tui-reveal', 'results.txt')
const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i
const WATCH_MS = 5_000
const WHOLE_LIMIT_MS = Number(process.env.REVEAL_LIMIT_MS ?? 300)

const COMMON = `
const fs = require('fs')
const out = process.stdout
const LOG = process.argv[2]
const STUB_MS = 3000
const log = (o) => { try { fs.appendFileSync(LOG, JSON.stringify(Object.assign({ t: Date.now() }, o)) + '\\n') } catch {} }
const size = () => { try { const s = out.getWindowSize(); return [s[0] || 80, s[1] || 24] } catch { return [out.columns || 80, out.rows || 24] } }
let gen = 0, lastSize = size().join('x'), stubTimer = null
const stub = () => out.write('\\x1b[?2026h\\x1b[2J\\x1b[3J\\x1b[H? for shortcuts      auto · Gemini 4 Neon · high\\x1b[?2026l')
const onSize = () => {
  const now = size().join('x')
  if (now === lastSize) return
  lastSize = now
  log({ ev: 'winch', size: now })
  stub()
  if (stubTimer) clearTimeout(stubTimer)
  stubTimer = setTimeout(() => { stubTimer = null; draw() }, STUB_MS)
}
out.on('resize', onSize)
setInterval(onSize, 50)
process.stdin.resume()
`

const ALT = `${COMMON}
const draw = () => {
  const g = ++gen
  const [cols, rows] = size()
  const line = (text) => (text + ' '.repeat(cols)).slice(0, cols)
  let s = '\\x1b[?2026h\\x1b[H\\x1b[2J\\x1b[1;1H' + line('AGY-FRAME ' + g + ' HEAD ' + cols + 'x' + rows)
  for (let r = 2; r < rows; r++) s += '\\x1b[' + r + ';1H' + line('conversation row ' + r + ' ' + 'lorem ipsum dolor '.repeat(4))
  s += '\\x1b[' + rows + ';1H' + line('? for shortcuts  READY' + g) + '\\x1b[?2026l'
  out.write(s)
  log({ ev: 'frame', gen: g, cols, rows })
}
out.write('\\x1b[?1049h')
draw()
`

const INK = `${COMMON}
const draw = () => {
  const g = ++gen
  const [cols] = size()
  const lines = []
  for (let i = 1; i <= 600; i++) lines.push(('W' + cols + '| turn ' + i + ' the agent laid this turn out for its width ' + 'x'.repeat(40)).slice(0, cols - 1))
  out.write('\\r\\x1b[2K' + lines.join('\\r\\n') + '\\r\\n\\r\\n> Type your message\\r\\n? for shortcuts      READY' + g + ' W' + cols)
  log({ ev: 'frame', gen: g, cols })
}
draw()
`

const lines: string[] = []
const T0 = Date.now()
const log = (line: string): void => { const out = `${line} t=+${((Date.now() - T0) / 1000).toFixed(2)}s`; lines.push(out); console.log(out) }

function cleanEnv(root: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !INHERITED.test(key)) env[key] = value
  return { ...env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: join(root, 'oxespace.sqlite3'),
    CLAUDE_CONFIG_DIR: join(root, 'claude-home'), CODEX_HOME: join(root, 'codex-home'), GIT_CEILING_DIRECTORIES: root }
}

async function killApp(app: ElectronApplication): Promise<void> {
  const pid = app.process().pid
  await Promise.race([app.close().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 8_000))])
  if (!pid) return
  try { process.kill(pid, 0) } catch { return }
  try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGKILL') } catch { /* gone */ }
}

const shownHost = (page: Page) => page.locator('.workspace-host:not(.workspace-host-hidden)')

async function createWorkspace(page: Page, dir: string): Promise<string> {
  mkdirSync(dir, { recursive: true })
  await page.getByTestId('btn-new-workspace').click()
  await page.getByTestId('wizard-dir-input').fill(dir)
  await page.getByTestId('wizard-layout-card-1').click()
  await page.getByTestId('wizard-launch-btn').click()
  await expect(shownHost(page).getByTestId('terminal-pane')).toHaveCount(1, { timeout: 60_000 })
  await expect(shownHost(page).getByTestId('terminal-status-label').filter({ hasText: 'running' })).toHaveCount(1, { timeout: 60_000 }).catch(() => undefined)
  return (await shownHost(page).getByTestId('terminal-pane').first().getAttribute('data-pane-id')) ?? ''
}

async function selectWorkspace(page: Page, name: string): Promise<void> {
  await page.getByTestId('sidebar-workspace-item').filter({ hasText: name }).getByTestId('sidebar-workspace-select').click({ timeout: 5_000 })
}

/** window.__rv(paneId): the pane's visible xterm rows and buffer type, through the TerminalView's refs (React fiber). */
async function installReader(page: Page): Promise<void> {
  await page.evaluate(() => {
    type Term = { rows: number; cols: number; buffer: { active: { viewportY: number; type?: string; getLine: (y: number) => { translateToString: (trim?: boolean) => string } | undefined } } }
    const isTerm = (o: unknown): o is Term => { const t = o as Term | null; return !!t && typeof t === 'object' && typeof t.rows === 'number' && !!t.buffer?.active && typeof t.buffer.active.getLine === 'function' }
    const find = (paneId: string): Term | null => {
      const pane = document.querySelector(`[data-testid="terminal-pane"][data-pane-id="${paneId}"]`)
      if (!pane) return null
      const nodes = [pane.querySelector('.xterm'), ...Array.from(pane.querySelectorAll('div')).slice(0, 40)].filter(Boolean) as Element[]
      for (const node of nodes) {
        const key = Object.keys(node).find(k => k.startsWith('__reactFiber$'))
        if (!key) continue
        let fiber = (node as unknown as Record<string, unknown>)[key] as { memoizedState?: unknown; return?: unknown } | undefined
        for (let depth = 0; fiber && depth < 60; depth++) {
          let hook = fiber.memoizedState as { memoizedState?: unknown; next?: unknown } | null | undefined
          for (let i = 0; hook && typeof hook === 'object' && i < 80; i++) {
            const value = hook.memoizedState as { current?: unknown } | undefined
            if (isTerm(value)) return value
            if (value && typeof value === 'object' && isTerm(value.current)) return value.current
            hook = hook.next as typeof hook
          }
          fiber = fiber.return as typeof fiber
        }
      }
      return null
    }
    ;(window as unknown as Record<string, unknown>).__rv = (paneId: string) => {
      const term = find(paneId)
      if (!term) return { found: false, cols: 0, type: '', rows: [] as string[] }
      const active = term.buffer.active
      const rows: string[] = []
      for (let y = 0; y < term.rows; y++) rows.push(active.getLine(active.viewportY + y)?.translateToString(true) ?? '')
      return { found: true, cols: term.cols, type: active.type ?? '', rows }
    }
  })
}

type Watch = { whole: number | null; stub: number; blank: number; frames: number; firstGen: string; lastGen: string; type: string; shown: number | null }

/** Every animation frame for WATCH_MS from `startEpoch`: when a whole frame first shows, and the stub-only / empty frames. */
async function watch(page: Page, paneId: string, kind: 'alt' | 'ink', startEpoch: number): Promise<Watch> {
  return await page.evaluate(({ paneId, kind, startEpoch, windowMs }) => new Promise<Watch>((resolve) => {
    const read = (window as unknown as { __rv: (id: string) => { found: boolean; cols: number; type: string; rows: string[] } }).__rv
    const w: Watch = { whole: null, stub: 0, blank: 0, frames: 0, firstGen: '', lastGen: '', type: '', shown: null }
    const tick = (): void => {
      const now = performance.timeOrigin + performance.now()
      const pane = document.querySelector(`[data-testid="terminal-pane"][data-pane-id="${paneId}"]`) as HTMLElement | null
      if (pane && pane.offsetParent !== null) {
        if (w.shown === null) w.shown = now - startEpoch
        const r = read(paneId)
        w.frames++
        w.type = r.type
        const filled = r.rows.filter(x => x.trim())
        const ready = r.rows.map(x => /READY(\d+)/.exec(x)).find(Boolean)
        const whole = kind === 'alt'
          ? r.rows.some(x => /AGY-FRAME \d+ HEAD/.test(x)) && !!ready
          : !!ready && r.rows.filter(x => /W\d+\|/.test(x)).length >= 3
        if (whole) {
          if (w.whole === null) { w.whole = now - startEpoch; w.firstGen = ready?.[1] ?? '' }
          w.lastGen = ready?.[1] ?? ''
        } else if (filled.length === 0) w.blank++
        else if (filled.length <= 2 && filled.some(x => x.includes('? for shortcuts'))) w.stub++
      }
      if (now - startEpoch > windowMs) { resolve(w); return }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }), { paneId, kind, startEpoch, windowMs: WATCH_MS })
}

const summary: Record<string, { pass: number; fail: number }> = {}

test('a TUI pane revealed by a workspace switch shows a whole frame, never the stub alone', async () => {
  test.setTimeout(20 * 60_000)
  const link = join(process.cwd(), 'e2e', 'out')
  if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
  const root = mkdtempSync(join(tmpdir(), 'oxe-reveal-'))
  const env = cleanEnv(root)
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.CODEX_HOME, { recursive: true })
  writeFileSync(join(root, 'alt.cjs'), ALT)
  writeFileSync(join(root, 'ink.cjs'), INK)
  const app = await launchForPerf(env)
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(1400, 880) })
    await createWorkspace(page, join(root, 'other'))
    const resizeWindow = async (dx: number): Promise<void> => { await app.evaluate(({ BrowserWindow }, dx) => { const w = BrowserWindow.getAllWindows()[0]; const [x, y] = w.getSize(); w.setSize(x + dx, y) }, dx) }
    for (const tui of ['alt', 'ink'] as const) {
      const name = `rv-${tui}`
      const paneId = await createWorkspace(page, join(root, name))
      await installReader(page)
      const logFile = join(root, `${tui}.log`)
      await page.evaluate(({ paneId, command }) => window.oxe.terminal.write({ paneId, data: command }), { paneId, command: `node "${join(root, `${tui}.cjs`)}" "${logFile}"\r` })
      await expect.poll(async () => (await watch(page, paneId, tui, Date.now() - 4_000)).whole !== null, { timeout: 30_000, message: `${tui} draws its first frame` }).toBe(true)
      for (const [kase, awayMs, dx] of [['warm-same', 5_000, 0], ['warm-resized', 5_000, -180], ['evicted-same', 65_000, 0], ['evicted-resized', 65_000, 180]] as const) {
        await selectWorkspace(page, 'other')
        await page.waitForTimeout(800)
        if (dx) await resizeWindow(dx)
        await page.waitForTimeout(awayMs)
        const start = Date.now()
        await selectWorkspace(page, name)
        const w = await watch(page, paneId, tui, start)
        const events = existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { t: number; ev: string }).filter(e => e.t >= start) : []
        const winch = events.find(e => e.ev === 'winch')
        const pass = w.whole !== null && w.whole <= WHOLE_LIMIT_MS && w.stub === 0 && w.blank === 0
        const s = (summary[`${tui}-${kase}`] ??= { pass: 0, fail: 0 })
        if (pass) s.pass++; else s.fail++
        log(`[REVEAL] ${tui} ${kase} ${pass ? 'pass' : 'FAIL'} whole=${w.whole === null ? 'never' : `${w.whole.toFixed(0)}ms`} frame=${w.firstGen}->${w.lastGen} stub-frames=${w.stub} blank-frames=${w.blank}/${w.frames} shown=${w.shown?.toFixed(0)}ms buffer=${w.type} tui-winch=${winch ? `+${winch.t - start}ms` : 'none'}`)
        if (!pass) await page.screenshot({ path: join(dirname(RESULTS), `${tui}-${kase}.png`) }).catch(() => undefined)
        await page.waitForTimeout(4_000)
      }
      await page.evaluate((paneId) => window.oxe.terminal.write({ paneId, data: '\x03' }), paneId)
    }
  } finally {
    for (const [kase, s] of Object.entries(summary)) log(`[REVEAL-SUMMARY] ${kase} pass=${s.pass} fail=${s.fail} (${process.platform})`)
    mkdirSync(dirname(RESULTS), { recursive: true })
    writeFileSync(RESULTS, `${lines.join('\n')}\n`)
    await killApp(app)
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
  const failed = Object.values(summary).reduce((n, s) => n + s.fail, 0)
  expect(failed, 'every reveal shows a whole frame at once, never the stub alone').toBe(0)
})
