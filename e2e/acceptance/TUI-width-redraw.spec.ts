/**
 * OXE-540 · An agent pane must show its new width right after the width changes (split, close of a neighbour, reveal
 * after a workspace switch, window resize), for a normal-buffer TUI (Ink: Antigravity, Gemini, Claude Code) and an
 * alternate-screen TUI. Runs on CI through manual-ops.yml `acceptance`; compare product_ref=main with the fix branch.
 *
 * Stand-ins (Node, written to a temp folder):
 *  - ink: prints a long conversation (~1,400 turns, ~330 KB, tables every 25 turns), every visual line tagged with the
 *    width it was laid out for (`W<cols>|`), then a prompt and a footer `READY<gen> W<cols>`. On a size change (resize
 *    event, or a 50 ms size poll) it waits 300 ms like Gemini CLI, clears the screen and scrollback, prints the
 *    `? for shortcuts` stub, then after 150 ms the whole history again at the new width, then prompt and footer.
 *  - alt: the OXE-496 full-screen frame, `TUI-FRAME <n> HEAD <cols>x<rows>` … `TUI-FRAME <n> FOOT`, redrawn on resize.
 * Each stand-in logs its resize and redraw times (and how long its writes blocked) to a JSON-lines file.
 *
 * A measure starts right before the action and ends on the first animation frame where the pane's VISIBLE xterm rows
 * are all at the current width and the footer (ink) / frame (alt) is there. It also counts frames that showed the old
 * width (stale) or a blank stub (≤ 2 non-empty rows), long tasks, and xterm "task queue exceeded" warnings.
 * Output: `[TUIRZ] <tui> <case> round=<k> correct=<ms> …`, a summary per case, test-results/tui-width/results.txt.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { launchForPerf } from '../helpers/perf-launch'

const RESULTS = join(process.cwd(), 'test-results', 'tui-width', 'results.txt')
const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i
const LIMIT_MS = Number(process.env.TUIRZ_LIMIT_MS ?? 2000)
const MEASURE_TIMEOUT_MS = 20_000

const INK = `
const fs = require('fs')
const out = process.stdout
const LOG = process.argv[2]
const log = (o) => { try { fs.appendFileSync(LOG, JSON.stringify(Object.assign({ t: Date.now() }, o)) + '\\n') } catch {} }
const size = () => { try { const s = out.getWindowSize(); return [s[0] || 80, s[1] || 24] } catch { return [out.columns || 80, out.rows || 24] } }
const WORDS = 'the agent laid this turn out for the width the pane had when it printed it and wraps it again on resize'.split(' ')
const wrap = (tag, text, cols) => {
  const lines = []
  let cur = ''
  for (const w of text.split(' ')) {
    const next = cur ? cur + ' ' + w : w
    if (tag.length + next.length > cols - 1 && cur) { lines.push(tag + cur); cur = w } else cur = next
  }
  if (cur) lines.push(tag + cur)
  return lines
}
const turn = (i, cols) => {
  const tag = 'W' + cols + '| '
  if (i % 25 === 0) {
    const cw = Math.max(6, Math.floor((cols - tag.length - 2) / 3))
    const cell = (s) => (s + ' '.repeat(cw)).slice(0, cw)
    return [tag + cell('OXE-' + i) + cell('Mergeado') + cell('verde no CI'), tag + '-'.repeat(Math.max(1, Math.min(cols - tag.length - 1, cw * 3)))]
  }
  const text = 'turn ' + i + ': ' + WORDS.slice(i % 5).join(' ') + ' ' + WORDS.slice(0, 8 + (i % 7)).join(' ')
  return wrap(tag, text, cols).map((line, k) => '\\x1b[3' + ((i + k) % 6 + 1) + 'm' + line + '\\x1b[0m')
}
let gen = 0
const write = (s) => { const t0 = Date.now(); out.write(s); return Date.now() - t0 }
const render = (withStub) => {
  const g = gen++
  const [cols, rows] = size()
  log({ ev: 'redraw-start', gen: g, cols, rows })
  let blocked = write('\\x1b[?2026h\\x1b[2J\\x1b[3J\\x1b[H? for shortcuts\\x1b[?2026l')
  const body = () => {
    const lines = []
    for (let i = 1; i <= 1400; i++) for (const l of turn(i, cols)) lines.push(l)
    // Like Ink's log-update: erase the stub line, then the static history, then the live prompt and footer.
    const text = '\\r\\x1b[2K' + lines.join('\\r\\n') + '\\r\\n\\r\\n> Type your message or @path/to/file\\r\\n? for shortcuts      READY' + g + ' W' + cols
    let bytes = 0
    for (let i = 0; i < text.length; i += 16384) { const part = text.slice(i, i + 16384); bytes += part.length; blocked += write(part) }
    log({ ev: 'redraw-end', gen: g, cols, bytes, blocked })
  }
  if (withStub) setTimeout(body, 150); else body()
}
let lastSize = size().join('x'), timer = null
const onSize = () => {
  const now = size().join('x')
  if (now === lastSize) return
  lastSize = now
  log({ ev: 'winch', size: now })
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => { timer = null; render(true) }, 300)
}
out.on('resize', onSize)
setInterval(onSize, 50)
render(false)
process.stdin.resume()
`

const ALT = `
const fs = require('fs')
const out = process.stdout
const LOG = process.argv[2]
const log = (o) => { try { fs.appendFileSync(LOG, JSON.stringify(Object.assign({ t: Date.now() }, o)) + '\\n') } catch {} }
const size = () => { try { const s = out.getWindowSize(); return [s[0] || 80, s[1] || 24] } catch { return [out.columns || 80, out.rows || 24] } }
let frame = 0, tick = 0, lastSize = ''
const draw = () => {
  frame++
  const [cols, rows] = size()
  lastSize = cols + 'x' + rows
  log({ ev: 'redraw-start', gen: frame, cols, rows })
  const line = (text) => (text + ' '.repeat(cols)).slice(0, cols)
  let s = '\\x1b[?25l\\x1b[H\\x1b[2J\\x1b[1;1H' + line('TUI-FRAME ' + frame + ' HEAD ' + cols + 'x' + rows)
  for (let r = 3; r < rows; r++) s += '\\x1b[' + r + ';1H' + line('body row ' + r + ' ' + 'abcdefghijklmnopqrstuvwxyz'.repeat(3))
  s += '\\x1b[' + rows + ';1H' + line('TUI-FRAME ' + frame + ' FOOT')
  const t0 = Date.now()
  out.write(s)
  log({ ev: 'redraw-end', gen: frame, cols, bytes: s.length, blocked: Date.now() - t0 })
}
out.write('\\x1b[?1049h')
draw()
const onSize = () => { const [c, r] = size(); if (c + 'x' + r !== lastSize) { log({ ev: 'winch', size: c + 'x' + r }); draw() } }
out.on('resize', onSize)
setInterval(onSize, 50)
setInterval(() => { tick++; out.write('\\x1b[2;1H' + '|/-\\\\'[tick % 4] + ' tick ' + tick + ' f=' + frame + '\\x1b[K') }, 100)
process.stdin.resume()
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

/** window.__rz(paneId): the pane's xterm cols and visible rows, read through the TerminalView's refs (React fiber). */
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
    const scope = window as unknown as Record<string, unknown>
    scope.__rz = (paneId: string) => {
      const term = find(paneId)
      if (!term) return { found: false, cols: 0, rows: [] as string[] }
      const active = term.buffer.active
      const rows: string[] = []
      for (let y = 0; y < term.rows; y++) rows.push(active.getLine(active.viewportY + y)?.translateToString(true) ?? '')
      return { found: true, cols: term.cols, rows }
    }
    const longTasks: number[][] = []
    scope.__rzLong = longTasks
    try { new PerformanceObserver(list => { for (const e of list.getEntries()) longTasks.push([performance.timeOrigin + e.startTime, e.duration]) }).observe({ type: 'longtask' }) } catch { /* no longtask support */ }
  })
}

type Verdict = { ms: number | null; stale: number; blank: number; frames: number; last: string[]; cols: number }

/** Polls every animation frame from `startEpoch` until the pane shows the new width (3 frames in a row) or the timeout. */
async function measure(page: Page, paneId: string, kind: 'ink' | 'alt', startEpoch: number, fromCols = -1): Promise<Verdict> {
  return await page.evaluate(({ paneId, kind, startEpoch, timeout, fromCols }) => new Promise<Verdict>((resolve) => {
    const read = (window as unknown as { __rz: (id: string) => { found: boolean; cols: number; rows: string[] } }).__rz
    let stale = 0, blank = 0, frames = 0, good = 0, firstGood: number | null = null
    const tick = (): void => {
      const now = performance.timeOrigin + performance.now()
      const r = read(paneId)
      frames++
      const nonEmpty = r.rows.filter(x => x.trim()).length
      let ok: boolean
      if (kind === 'ink') {
        const tags = r.rows.map(x => /W(\d+)\|/.exec(x)).filter((m): m is RegExpExecArray => m !== null)
        const old = tags.some(m => Number(m[1]) !== r.cols)
        const ready = r.rows.some(x => new RegExp(`READY\\d+ W${r.cols}\\b`).test(x))
        if (old) stale++
        ok = ready && !old && tags.length >= 3
      } else {
        const head = r.rows.find(x => /TUI-FRAME \d+ HEAD/.test(x)) ?? ''
        const m = /HEAD (\d+)x/.exec(head)
        if (m && Number(m[1]) !== r.cols) stale++
        ok = !!m && Number(m[1]) === r.cols && r.rows.some(x => /TUI-FRAME \d+ FOOT/.test(x))
      }
      if (nonEmpty <= 2) blank++
      // The width has to change first: until the fit lands, the old screen is still right for the old width.
      if (r.cols === fromCols) ok = false
      if (ok) { if (firstGood === null) firstGood = now; good++ } else { good = 0; firstGood = null }
      if (good >= 3 || now - startEpoch > timeout) { resolve({ ms: good >= 3 && firstGood !== null ? firstGood - startEpoch : null, stale, blank, frames, last: r.rows.filter(x => x.trim()).slice(-4), cols: r.cols }); return }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }), { paneId, kind, startEpoch, timeout: MEASURE_TIMEOUT_MS, fromCols })
}

const summary: Record<string, { pass: number; fail: number; ms: number[] }> = {}
let taskQueueWarnings = 0

function tuiLog(file: string, since: number): string {
  if (!existsSync(file)) return 'no stand-in log'
  const events = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { t: number; ev: string; gen?: number; cols?: number; bytes?: number; blocked?: number; size?: string }).filter(e => e.t >= since)
  const winch = events.find(e => e.ev === 'winch')
  const starts = events.filter(e => e.ev === 'redraw-start')
  const ends = events.filter(e => e.ev === 'redraw-end')
  const last = ends[ends.length - 1]
  const lastStart = last ? starts.find(s => s.gen === last.gen) : undefined
  return `winch=${winch ? `+${winch.t - since}ms(${winch.size})` : 'none'} redraws=${starts.length} last-redraw=${last && lastStart ? `${last.t - lastStart.t}ms blocked=${last.blocked}ms bytes=${last.bytes}` : 'none'}`
}

async function record(page: Page, tui: 'ink' | 'alt', kase: string, round: number, startEpoch: number, verdict: Verdict, logFile: string): Promise<void> {
  const key = `${tui}-${kase}`
  const s = (summary[key] ??= { pass: 0, fail: 0, ms: [] })
  const long = await page.evaluate((since) => ((window as unknown as { __rzLong: number[][] }).__rzLong ?? []).filter(([t]) => t >= since).map(([, d]) => d), startEpoch)
  const longInfo = `longtasks=${long.length} max=${long.length ? Math.max(...long).toFixed(0) : 0}ms`
  const pass = verdict.ms !== null && verdict.ms <= LIMIT_MS
  if (verdict.ms !== null) s.ms.push(verdict.ms)
  if (pass) s.pass++; else s.fail++
  log(`[TUIRZ] ${tui} ${kase} round=${round} ${pass ? 'pass' : 'FAIL'} correct=${verdict.ms === null ? `>${MEASURE_TIMEOUT_MS}` : verdict.ms.toFixed(0)}ms stale-frames=${verdict.stale} blank-frames=${verdict.blank}/${verdict.frames} cols=${verdict.cols} ${longInfo} tui: ${tuiLog(logFile, startEpoch)}`)
  if (!pass) {
    log(`[TUIRZ] ${tui} ${kase} round=${round} last rows: ${JSON.stringify(verdict.last.map(r => r.trim().slice(0, 70)))}`)
    await page.screenshot({ path: join(dirname(RESULTS), `${key}-r${round}.png`) }).catch(() => undefined)
  }
}

async function paneIds(page: Page): Promise<string[]> {
  return await shownHost(page).getByTestId('terminal-pane').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-pane-id') ?? ''))
}

async function paneMenu(page: Page, paneId: string): Promise<void> {
  const container = shownHost(page).locator(`[data-testid="pane-container"][data-pane-id="${paneId}"]`)
  await container.getByRole('button', { name: 'More pane actions' }).click()
  await expect(page.getByTestId('pane-actions-menu')).toBeVisible()
}

test('TUI pane shows the new width right after split, close, reveal and window resize', async () => {
  test.setTimeout(25 * 60_000)
  const link = join(process.cwd(), 'e2e', 'out')
  if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
  const root = mkdtempSync(join(tmpdir(), 'oxe-tuirz-'))
  const env = cleanEnv(root)
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.CODEX_HOME, { recursive: true })
  writeFileSync(join(root, 'ink.cjs'), INK)
  writeFileSync(join(root, 'alt.cjs'), ALT)
  const app = await launchForPerf(env)
  try {
    const page = await app.firstWindow()
    page.on('console', msg => { if (msg.text().includes('task queue exceeded')) { taskQueueWarnings++; if (taskQueueWarnings <= 20) log(`[TUIRZ] console: ${msg.text().slice(0, 160)}`) } })
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1500, 900) })
    await createWorkspace(page, join(root, 'bravo'))
    const resizeWindow = async (dx: number): Promise<void> => { await app.evaluate(({ BrowserWindow }, dx) => { const w = BrowserWindow.getAllWindows()[0]; const [x, y] = w.getSize(); w.setSize(x + dx, y) }, dx) }

    for (const tui of ['ink', 'alt'] as const) {
      const name = `rz-${tui}`
      const paneId = await createWorkspace(page, join(root, name))
      await installReader(page)
      const logFile = join(root, `${tui}.log`)
      await page.evaluate(({ paneId, command }) => window.oxe.terminal.write({ paneId, data: command }), { paneId, command: `node "${join(root, `${tui}.cjs`)}" "${logFile}"\r` })
      const first = await measure(page, paneId, tui, Date.now())
      log(`[TUIRZ] ${tui} setup first-screen=${first.ms === null ? 'none' : `${first.ms.toFixed(0)}ms`} cols=${first.cols} last=${JSON.stringify(first.last.map(r => r.trim().slice(0, 60)))}`)
      expect(first.ms, `the ${tui} stand-in draws its first screen`).not.toBeNull()
      await page.waitForTimeout(1_500)
      const step = async (kase: string, round: number, action: () => Promise<void>): Promise<void> => {
        const fromCols = (await page.evaluate((id) => (window as unknown as { __rz: (id: string) => { cols: number } }).__rz(id).cols, paneId))
        const start = Date.now()
        await action()
        await record(page, tui, kase, round, start, await measure(page, paneId, tui, start, fromCols), logFile)
        await page.waitForTimeout(1_500)
      }
      const rounds = tui === 'ink' ? 3 : 2
      for (let round = 1; round <= rounds; round++) {
        // Split: the agent pane loses half its width.
        await paneMenu(page, paneId)
        await step('split', round, async () => { await page.getByRole('menuitem', { name: 'Split pane right', exact: true }).click() })
        await expect.poll(async () => (await paneIds(page)).length).toBe(2)
        const other = (await paneIds(page)).find(id => id !== paneId) ?? ''
        // Close the neighbour: the agent pane gets the whole width back.
        await paneMenu(page, other)
        await step('close', round, async () => { await page.getByTestId('pane-actions-menu').locator('.pane-actions-popover-item.danger').click() })
        await expect.poll(async () => (await paneIds(page)).length).toBe(1)
        // Window resize, narrower then back.
        await step('window-narrow', round, () => resizeWindow(-260))
        await step('window-widen', round, () => resizeWindow(260))
        // Reveal: the width changes while another workspace is shown.
        await selectWorkspace(page, 'bravo')
        await page.waitForTimeout(800)
        await resizeWindow(-200)
        await page.waitForTimeout(1_200)
        await step('reveal', round, () => selectWorkspace(page, name))
        await step('window-restore', round, () => resizeWindow(200))
      }
      await page.evaluate((paneId) => window.oxe.terminal.write({ paneId, data: '\x03' }), paneId)
    }
  } finally {
    log(`[TUIRZ-SUMMARY] xterm "task queue exceeded" warnings=${taskQueueWarnings} (${process.platform})`)
    for (const [kase, s] of Object.entries(summary)) {
      const sorted = [...s.ms].sort((a, b) => a - b)
      log(`[TUIRZ-SUMMARY] ${kase} pass=${s.pass} fail=${s.fail}${sorted.length ? ` median=${sorted[Math.floor(sorted.length / 2)].toFixed(0)} max=${sorted[sorted.length - 1].toFixed(0)} ms` : ''} (${process.platform})`)
    }
    mkdirSync(dirname(RESULTS), { recursive: true })
    writeFileSync(RESULTS, `${lines.join('\n')}\n`)
    await killApp(app)
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
  const failed = Object.values(summary).reduce((n, s) => n + s.fail, 0)
  expect(failed, `every width change shows the new width within ${LIMIT_MS} ms`).toBe(0)
})
