/**
 * PROBE for OXE-496 (v1.6.3 release blocker: TUI pane blank or half-drawn on reveal), from OXE-495: a full-screen TUI pane must show its
 * whole frame again when it is revealed. Scratch branch; runs on CI through manual-ops.yml `acceptance`.
 *
 * The stand-in TUI enters the alt screen, draws a full frame (header `TUI-FRAME <n> HEAD`, footer `TUI-FRAME <n> FOOT`)
 * and redraws the WHOLE frame only when its size changes (the resize event, and a 50 ms size poll because ConPTY may
 * not signal it). Otherwise it writes small deltas
 * (a spinner and a counter in row 2) at ~100 KB/s, so a hidden pane passes the 256 KB pause cap within ~3 s.
 *
 * Cases, each timed from the input event of the reveal to the first frame whose VISIBLE xterm rows hold both the
 * header and the footer (read from the xterm buffer, found through the React fiber of the pane's TerminalView).
 * Every round gets a fresh workspace, pane and TUI, so one broken pane never carries into the next round:
 *  1. warm: switch workspace A → B, wait 5 s, back to A (2 fresh panes × 3 hides);
 *  2. evicted: a fresh pane hidden 5 s, then 65 s (past the 60 s warm TTL);
 *  3. mode: OxeCode → OxeChat, wait 5 s, back to OxeCode (2 fresh panes × 3 cycles).
 * A case fails when the full frame does not come back within REVEAL_LIMIT_MS. On failure the probe records what the
 * visible rows held and whether a real window resize brings the frame back.
 * Output: `[TUI] <case> round=<k> pass|FAIL reveal→full-frame=<ms>` and a summary; results in test-results/perf-tui/.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { launchForPerf } from '../helpers/perf-launch'
import { modeButton } from '../helpers/modes'

const RESULTS = join(process.cwd(), 'test-results', 'perf-tui', 'results.txt')
const INHERITED = /^(OXESPACE_|AI_MEMORY_)/i
const REVEAL_LIMIT_MS = Number(process.env.TUI_REVEAL_LIMIT_MS ?? 3000)
const WARM_WAIT_MS = 5_000
const EVICT_WAIT_MS = 65_000

const TUI = `
const out = process.stdout
let frame = 0, tick = 0
const spin = '|/-\\\\'
const size = () => { try { const s = out.getWindowSize ? out.getWindowSize() : [out.columns, out.rows]; return [s[0] || 80, s[1] || 24] } catch { return [out.columns || 80, out.rows || 24] } }
let lastSize = ''
const draw = () => {
  frame++
  const [cols, rows] = size()
  lastSize = cols + 'x' + rows
  const line = (text) => (text + ' '.repeat(cols)).slice(0, cols)
  let s = '\\x1b[?25l\\x1b[H\\x1b[2J'
  s += '\\x1b[1;1H' + line('TUI-FRAME ' + frame + ' HEAD ' + cols + 'x' + rows)
  for (let r = 3; r < rows; r++) s += '\\x1b[' + r + ';1H' + line('body row ' + r + ' ' + 'abcdefghijklmnopqrstuvwxyz'.repeat(3))
  s += '\\x1b[' + rows + ';1H' + line('TUI-FRAME ' + frame + ' FOOT')
  out.write(s)
}
out.write('\\x1b[?1049h')
draw()
out.on('resize', draw)
// Under ConPTY node may not signal 'resize'; poll the size too and redraw the whole frame when it changes.
setInterval(() => { const [c, r] = size(); if (c + 'x' + r !== lastSize) draw() }, 50)
setInterval(() => {
  let s = ''
  const [c, r] = size()
  for (let i = 0; i < 25; i++) { tick++; s += '\\x1b[2;1H' + spin[tick % 4] + ' tick ' + String(tick).padStart(9, '0') + ' sz=' + c + 'x' + r + ' f=' + frame + '\\x1b[K' }
  out.write(s)
}, 10)
process.on('SIGINT', () => { out.write('\\x1b[?1049l\\x1b[?25h'); process.exit(0) })
`

const lines: string[] = []
const T0 = Date.now()
const stamp = (): string => `t=+${((Date.now() - T0) / 1000).toFixed(2)}s`
const log = (line: string): void => { const out = `${line} ${stamp()}`; lines.push(out); console.log(out) }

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

async function createWorkspace(page: Page, dir: string): Promise<string> {
  mkdirSync(dir, { recursive: true })
  await page.getByTestId('btn-new-workspace').click()
  await page.getByTestId('wizard-dir-input').fill(dir)
  await page.getByTestId('wizard-layout-card-1').click()
  await page.getByTestId('wizard-launch-btn').click()
  const host = page.locator('.workspace-host:not(.workspace-host-hidden)')
  await expect(host.getByTestId('terminal-pane')).toHaveCount(1, { timeout: 60_000 })
  await expect(host.getByTestId('terminal-status-label').filter({ hasText: 'running' })).toHaveCount(1, { timeout: 60_000 }).catch(() => undefined)
  return (await host.getByTestId('terminal-pane').first().getAttribute('data-pane-id')) ?? ''
}

/** Installs window.__tuiRows(paneId): the visible rows of that pane's xterm buffer, via the TerminalView's useRef. */
async function installReader(page: Page): Promise<void> {
  await page.evaluate(() => {
    type Term = { rows: number; cols: number; buffer: { active: { viewportY: number; getLine: (y: number) => { translateToString: (trim?: boolean) => string } | undefined; type?: string } } }
    const isTerm = (o: unknown): o is Term => {
      const t = o as Term | null
      return !!t && typeof t === 'object' && typeof t.rows === 'number' && !!t.buffer?.active && typeof t.buffer.active.getLine === 'function'
    }
    const find = (paneId: string): Term | null => {
      const pane = document.querySelector(`[data-testid="terminal-pane"][data-pane-id="${paneId}"]`)
      if (!pane) return null
      const nodes = [pane.querySelector('.xterm'), pane.querySelector('.terminal-view'), ...Array.from(pane.querySelectorAll('div')).slice(0, 40)].filter(Boolean) as Element[]
      for (const node of nodes) {
        const key = Object.keys(node).find(k => k.startsWith('__reactFiber$'))
        if (!key) continue
        let fiber = (node as unknown as Record<string, unknown>)[key] as { memoizedState?: unknown; memoizedProps?: Record<string, unknown>; return?: unknown; stateNode?: unknown } | undefined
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
    ;(window as unknown as { __tuiRows: (id: string) => { found: boolean; rows: string[]; buffer: string } }).__tuiRows = (paneId: string) => {
      const term = find(paneId)
      if (!term) return { found: false, rows: [], buffer: '' }
      const active = term.buffer.active
      const rows: string[] = []
      for (let y = 0; y < term.rows; y++) rows.push(active.getLine(active.viewportY + y)?.translateToString(true) ?? '')
      return { found: true, rows, buffer: active.type ?? '', cols: term.cols, termRows: term.rows }
    }
  })
}

const hasFrame = (rows: string[]): boolean => rows.some(r => /TUI-FRAME \d+ HEAD/.test(r)) && rows.some(r => /TUI-FRAME \d+ FOOT/.test(r))

/** Arms an in-page timer: starts on the next pointerdown, stops on the first frame where the pane shows the full frame. */
async function armReveal(page: Page, paneId: string, limit: number): Promise<void> {
  await page.evaluate(({ paneId, limit }) => {
    type R = { start: number | null; done: number | null; last: string[]; stop: () => void }
    const scope = window as unknown as { __rev?: R; __tuiRows: (id: string) => { found: boolean; rows: string[] } }
    scope.__rev?.stop()
    const rev: R = { start: null, done: null, last: [], stop: () => undefined }
    const begin = (e: Event): void => { if (rev.start === null) rev.start = e.timeStamp }
    window.addEventListener('pointerdown', begin, true)
    let raf = 0
    const check = (): void => {
      if (rev.start !== null) {
        const pane = document.querySelector(`[data-testid="terminal-pane"][data-pane-id="${paneId}"]`) as HTMLElement | null
        const shown = !!pane && pane.offsetParent !== null
        const read = scope.__tuiRows(paneId)
        rev.last = read.rows
        const full = read.rows.some(r => /TUI-FRAME \d+ HEAD/.test(r)) && read.rows.some(r => /TUI-FRAME \d+ FOOT/.test(r))
        if (shown && full) { rev.done = performance.now(); rev.stop(); return }
        if (performance.now() - rev.start > limit) { rev.stop(); return }
      }
      raf = requestAnimationFrame(check)
    }
    rev.stop = () => { cancelAnimationFrame(raf); window.removeEventListener('pointerdown', begin, true) }
    scope.__rev = rev
    raf = requestAnimationFrame(check)
  }, { paneId, limit })
}
async function readReveal(page: Page, limit: number): Promise<{ ms: number | null; last: string[] }> {
  await page.waitForFunction((limit) => { const r = (window as unknown as { __rev: { start: number | null; done: number | null } }).__rev; return r.done !== null || (r.start !== null && performance.now() - r.start > limit + 50) }, limit, { timeout: limit + 10_000 })
  return await page.evaluate(() => { const r = (window as unknown as { __rev: { start: number; done: number | null; last: string[] } }).__rev; return { ms: r.done === null ? null : r.done - r.start, last: r.last } })
}

async function selectWorkspace(page: Page, name: string): Promise<void> {
  await page.getByTestId('sidebar-workspace-item').filter({ hasText: name }).getByTestId('sidebar-workspace-select').click({ timeout: 5_000 })
}

const summary: Record<string, { pass: number; fail: number; ms: number[] }> = {}
const firstScreen: number[] = []

async function record(app: ElectronApplication, page: Page, paneId: string, kase: string, round: number, result: { ms: number | null; last: string[] }): Promise<void> {
  const s = (summary[kase] ??= { pass: 0, fail: 0, ms: [] })
  if (result.ms !== null) { s.pass++; s.ms.push(result.ms); log(`[TUI] ${kase} round=${round} pass reveal→full-frame=${result.ms.toFixed(1)} ms; head=${JSON.stringify((result.last.find(r => r.includes('HEAD')) ?? '').trim())}`); return }
  s.fail++
  const nonEmpty = result.last.filter(r => r.trim()).length
  log(`[TUI] ${kase} round=${round} FAIL no full frame within ${REVEAL_LIMIT_MS} ms; visible rows non-empty=${nonEmpty}/${result.last.length}; head=${JSON.stringify(result.last.find(r => r.includes('HEAD')) ?? null)} foot=${JSON.stringify(result.last.find(r => r.includes('FOOT')) ?? null)} row1=${JSON.stringify((result.last[0] ?? '').slice(0, 60))} row2=${JSON.stringify((result.last[1] ?? '').trim().slice(0, 70))}`)
  await page.screenshot({ path: join(dirname(RESULTS), `${kase}-r${round}.png`) }).catch(() => undefined)
  type Read = { rows: string[]; cols?: number; termRows?: number }
  const readRows = (): Promise<Read> => page.evaluate((id) => (window as unknown as { __tuiRows: (id: string) => Read }).__tuiRows(id), paneId)
  const status = async (): Promise<string> => JSON.stringify(await page.evaluate(async (id) => { try { const s = await window.oxe.terminal.status(id); return { running: s.running, seq: s.seq, altScreen: s.altScreen } } catch (e) { return { error: String(e) } } }, paneId))
  const waitFrame = async (ms: number): Promise<string | null> => {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      const read = await readRows()
      if (hasFrame(read.rows)) return (read.rows.find(r => r.includes('HEAD')) ?? '').trim()
      await page.waitForTimeout(200)
    }
    return null
  }
  const describe = async (): Promise<string> => { const r = await readRows(); return `xterm=${r.cols}x${r.termRows} row2=${JSON.stringify((r.rows[1] ?? '').trim().slice(0, 70))}` }
  log(`[TUI] ${kase} round=${round} diag at failure: ${await describe()} pty=${await status()}`)
  // A: a real window resize (the bug report says only that cures it), waiting up to 10 s (the user's video: 3.4 s).
  let cured: string | null = null
  try {
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const [x, y] = w.getSize(); w.setSize(x - 40, y) })
    await page.waitForTimeout(1_500)
    log(`[TUI] ${kase} round=${round} diag window −40 px: ${await describe()}`)
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const [x, y] = w.getSize(); w.setSize(x + 40, y) })
    cured = await waitFrame(10_000)
  } catch { /* measured as not cured */ }
  log(`[TUI] ${kase} round=${round} after a real window resize: ${cured ? `full frame back (${cured})` : 'still missing'}; ${await describe()}`)
  if (cured) return
  // B: resize the PTY directly through the app's IPC. If the stand-in's sz= changes now, the PTY path works and the
  // window resize was not forwarded; if it does not, the size never reaches the process under the pseudoconsole.
  try {
    const now = await readRows()
    const cols = now.cols ?? 80, rows = now.termRows ?? 24
    await page.evaluate(({ paneId, cols, rows }) => window.oxe.terminal.resize({ paneId, cols, rows }), { paneId, cols: cols - 3, rows })
    await page.waitForTimeout(2_000)
    log(`[TUI] ${kase} round=${round} diag direct terminal.resize to ${cols - 3}x${rows}: ${await describe()}`)
    await page.evaluate(({ paneId, cols, rows }) => window.oxe.terminal.resize({ paneId, cols, rows }), { paneId, cols, rows })
    const direct = await waitFrame(6_000)
    log(`[TUI] ${kase} round=${round} after a direct terminal.resize: ${direct ? `full frame back (${direct})` : 'still missing'}; ${await describe()}`)
  } catch (error) { log(`[TUI] ${kase} round=${round} direct terminal.resize failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`) }
}

test('TUI pane shows its whole frame again on reveal', async () => {
  test.setTimeout(14 * 60_000)
  const link = join(process.cwd(), 'e2e', 'out')
  if (!existsSync(link)) { try { symlinkSync(join(process.cwd(), 'out'), link, 'junction') } catch { /* exists */ } }
  const root = mkdtempSync(join(tmpdir(), 'oxe-tui-'))
  const env = cleanEnv(root)
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true }); mkdirSync(env.CODEX_HOME, { recursive: true })
  const tui = join(root, 'tui.cjs')
  writeFileSync(tui, TUI)
  const app = await launchForPerf(env)
  // [DIAG-RESIZE] lines from main and the utility pty-host (diag/oxe-496-resize-trace), timestamped next to each step.
  let diagCount = 0
  for (const stream of [app.process().stdout, app.process().stderr]) {
    let pending = ''
    stream?.on('data', (chunk: Buffer) => {
      pending += chunk.toString('utf8')
      const parts = pending.split(/\r?\n/)
      pending = parts.pop() ?? ''
      for (const part of parts) if (part.includes('[DIAG-RESIZE]') && diagCount++ < 3000) log(`[TUI-DIAG] ${part.trim().slice(0, 220)}`)
    })
  }
  try {
    const page = await app.firstWindow()
    await createWorkspace(page, join(root, 'bravo-tui'))
    await installReader(page)
    // One fresh workspace + pane + TUI per round, so a broken pane never carries into the next round.
    let logged = false
    const freshTui = async (name: string): Promise<string> => {
      const paneId = await createWorkspace(page, join(root, name))
      expect(paneId).not.toBe('')
      await installReader(page)
      // First screen of a fresh shell (why OXE-484 turned conptyInheritCursor on): the prompt belongs on row 1.
      {
        const deadline = Date.now() + 15_000
        let firstRow = -1, text = ''
        while (Date.now() < deadline) {
          const read = await page.evaluate((id) => (window as unknown as { __tuiRows: (id: string) => { rows: string[] } }).__tuiRows(id), paneId)
          firstRow = read.rows.findIndex(r => r.trim().length > 0)
          if (firstRow >= 0) { text = read.rows[firstRow].trim().slice(0, 60); await page.waitForTimeout(500); const again = await page.evaluate((id) => (window as unknown as { __tuiRows: (id: string) => { rows: string[] } }).__tuiRows(id), paneId); firstRow = again.rows.findIndex(r => r.trim().length > 0); text = (again.rows[firstRow] ?? '').trim().slice(0, 60); break }
          await page.waitForTimeout(200)
        }
        firstScreen.push(firstRow)
        log(`[TUI] first-screen ${name}: first non-empty row=${firstRow + 1} text=${JSON.stringify(text)}`)
      }
      await page.evaluate(({ paneId, command }) => window.oxe.terminal.write({ paneId, data: command }), { paneId, command: `node "${tui}"\r` })
      await expect.poll(async () => hasFrame((await page.evaluate((id) => (window as unknown as { __tuiRows: (id: string) => { rows: string[] } }).__tuiRows(id), paneId)).rows), { timeout: 30_000, message: `the TUI in ${name} draws its first full frame` }).toBe(true)
      if (!logged) {
        logged = true
        const initial = await page.evaluate((id) => (window as unknown as { __tuiRows: (id: string) => { found: boolean; rows: string[]; buffer: string } }).__tuiRows(id), paneId)
        log(`[TUI] setup: TUI running, buffer=${initial.buffer}, rows=${initial.rows.length}, header=${JSON.stringify((initial.rows.find(r => r.includes('HEAD')) ?? '').trim())}`)
        const webgl = await page.evaluate(() => document.querySelectorAll('.xterm-screen canvas.xterm-webgl, .xterm-screen > canvas:not(.xterm-link-layer)').length)
        log(`[TUI] setup: renderer canvases in the window: ${webgl}`)
      }
      // Let the hidden-pane pause path engage with data flowing: at least 2 s visible before hiding.
      await page.waitForTimeout(2_000)
      return paneId
    }

    // Control: can the stand-in see a resize at all on this OS/build? A fresh pane, never hidden: window −40 px, then +40,
    // and a direct terminal.resize; each step should bump the frame number (f=) and change sz=.
    {
      const ctrl = await freshTui('tui-control')
      const show = async (): Promise<string> => {
        const r = await page.evaluate((id) => (window as unknown as { __tuiRows: (id: string) => { rows: string[]; cols?: number; termRows?: number } }).__tuiRows(id), ctrl)
        return `xterm=${r.cols}x${r.termRows} head=${JSON.stringify((r.rows.find(x => x.includes('HEAD')) ?? '').trim())} row2=${JSON.stringify((r.rows[1] ?? '').trim().slice(0, 60))}`
      }
      log(`[TUI] control start: ${await show()}`)
      await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const [x, y] = w.getSize(); w.setSize(x - 40, y) })
      await page.waitForTimeout(2_500)
      log(`[TUI] control after window −40 px: ${await show()}`)
      await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const [x, y] = w.getSize(); w.setSize(x + 40, y) })
      await page.waitForTimeout(2_500)
      log(`[TUI] control after window +40 px: ${await show()}`)
      const r = await page.evaluate((id) => (window as unknown as { __tuiRows: (id: string) => { cols?: number; termRows?: number } }).__tuiRows(id), ctrl)
      await page.evaluate(({ paneId, cols, rows }) => window.oxe.terminal.resize({ paneId, cols, rows }), { paneId: ctrl, cols: (r.cols ?? 80) - 5, rows: r.termRows ?? 24 })
      await page.waitForTimeout(2_500)
      log(`[TUI] control after direct terminal.resize to ${(r.cols ?? 80) - 5}: ${await show()}`)
      await page.evaluate(({ paneId, cols, rows }) => window.oxe.terminal.resize({ paneId, cols, rows }), { paneId: ctrl, cols: r.cols ?? 80, rows: r.termRows ?? 24 })
      await page.waitForTimeout(1_500)
    }

    // The first run (46157729931…) passed every FIRST hide of a pane and failed from the second on, so each round is a
    // fresh pane hidden and revealed several times in a row; the summary is kept per cycle (cycle1 = first hide).
    const switchCycle = async (name: string, paneId: string, kase: string, round: number, cycle: number, awayMs: number): Promise<void> => {
      await selectWorkspace(page, 'bravo-tui')
      await page.waitForTimeout(awayMs)
      await armReveal(page, paneId, REVEAL_LIMIT_MS)
      await selectWorkspace(page, name)
      await record(app, page, paneId, `${kase}-cycle${cycle}`, round, await readReveal(page, REVEAL_LIMIT_MS))
      await page.waitForTimeout(1_000)
    }
    // Case 1: warm workspace switch, 2 fresh panes × 3 hides of 5 s.
    for (let round = 1; round <= 2; round++) {
      const name = `tui-c1-r${round}`
      const paneId = await freshTui(name)
      for (let cycle = 1; cycle <= 3; cycle++) await switchCycle(name, paneId, 'case1-warm-5s', round, cycle, WARM_WAIT_MS)
    }
    // Case 2: a fresh pane hidden 5 s (cycle1), then 65 s, past the warm TTL (cycle2).
    {
      const name = 'tui-c2-r1'
      const paneId = await freshTui(name)
      await switchCycle(name, paneId, 'case2-evicted', 1, 1, WARM_WAIT_MS)
      await switchCycle(name, paneId, 'case2-evicted', 1, 2, EVICT_WAIT_MS)
    }
    // Case 3: OxeCode → OxeChat → OxeCode, 2 fresh panes × 3 cycles of 5 s.
    for (let round = 1; round <= 2; round++) {
      const paneId = await freshTui(`tui-c3-r${round}`)
      for (let cycle = 1; cycle <= 3; cycle++) {
        await modeButton(page, 'thread').click()
        await page.waitForTimeout(WARM_WAIT_MS)
        await armReveal(page, paneId, REVEAL_LIMIT_MS)
        await modeButton(page, 'code').click()
        await record(app, page, paneId, `case3-code-chat-code-cycle${cycle}`, round, await readReveal(page, REVEAL_LIMIT_MS))
        await page.waitForTimeout(1_000)
      }
    }
  } finally {
    log(`[TUI-SUMMARY] first-screen prompt rows (1 = top): ${JSON.stringify(firstScreen.map(r => r + 1))} on row 1: ${firstScreen.filter(r => r === 0).length}/${firstScreen.length} (${process.platform})`)
    for (const [kase, s] of Object.entries(summary)) {
      const sorted = [...s.ms].sort((a, b) => a - b)
      log(`[TUI-SUMMARY] ${kase} pass=${s.pass} fail=${s.fail}${sorted.length ? ` median=${sorted[Math.floor(sorted.length / 2)].toFixed(1)} max=${sorted[sorted.length - 1].toFixed(1)} ms` : ''} (${process.platform})`)
    }
    mkdirSync(dirname(RESULTS), { recursive: true })
    writeFileSync(RESULTS, `${lines.join('\n')}\n`)
    await killApp(app)
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
  const failed = Object.values(summary).reduce((n, s) => n + s.fail, 0)
  expect(failed, 'every reveal shows the full TUI frame').toBe(0)
})
