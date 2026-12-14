// OXE-500: quitting with many shells is quick and leaves nothing behind. On 1.6.3 a quit right after creating 8
// workspaces with 18 shells (the OXE-495 heavy-user probe) did not end in 15 s on Windows or Linux: Electron exited,
// but the PTY host stayed alive with the app's stdio. With the same shells restored from the previous run, the quit
// took about 300 ms. Here 16 real shells are created in the session (a 12-pane and a 4-pane workspace) and the app
// quits as soon as the panes mount, without waiting for the shells; then the same profile reopens, the 16 shells come
// back and the app quits again. Each quit must end the process within 2 s, leave neither the PTY host nor a known
// shell alive, and release the app's stdio within 1 s of the exit (no child holding it).
import type { ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readlinkSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { withoutLiveApp } from './helpers/live-app-env'
import { ptyHost } from './helpers/pty-host'

const QUIT_MS = 2_000
const PIPES_AFTER_EXIT_MS = 1_000
const LAYOUTS = [12, 4]
const TOTAL = LAYOUTS.reduce((sum, panes) => sum + panes, 0)

const root = mkdtempSync(join(tmpdir(), 'oxe-quit-many-'))
const repos = LAYOUTS.map((_, index) => join(root, `repo-${index}`))
for (const repo of repos) mkdirSync(repo, { recursive: true })

interface Launched { app: ElectronApplication; page: Page; child: ChildProcess }
async function launch(): Promise<Launched> {
  const app = await electron.launch({ args: [join(process.cwd(), 'e2e', 'electron-main.cjs')], env: {
    ...withoutLiveApp(process.env), TZ: 'UTC', OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_QUIT_TRACE: '1', OXESPACE_LOCALE: 'en-US',
    OXESPACE_DB_PATH: join(root, 'oxespace.sqlite3'), CLAUDE_CONFIG_DIR: join(root, 'claude-config'), CODEX_HOME: join(root, 'codex-home'),
    GIT_CEILING_DIRECTORIES: root, ANTHROPIC_API_KEY: '', OPENAI_API_KEY: ''
  } })
  // Kept at launch: Playwright stops answering app.process() once the app has gone.
  const child = app.process()
  const page = await app.firstWindow()
  await page.waitForLoadState('load')
  await page.setViewportSize({ width: 1600, height: 1000 })
  return { app, page, child }
}

const visibleHost = (page: Page) => page.locator('.workspace-host:not(.workspace-host-hidden)')

async function createWorkspace(page: Page, dir: string, panes: number): Promise<void> {
  await page.getByTestId('btn-new-workspace').first().click()
  await page.getByTestId('wizard-dir-input').fill(dir)
  if (panes > 6) await page.getByTestId('wizard-more-layouts-btn').click()
  await page.getByTestId(`wizard-layout-card-${panes}`).click()
  await page.getByTestId('wizard-launch-btn').click()
  await expect(visibleHost(page).getByTestId('terminal-pane')).toHaveCount(panes, { timeout: 60_000 })
}

/** Every terminal pane of every workspace, and the pid of each shell that has reported one. */
async function shells(page: Page): Promise<{ ids: string[]; running: number; pids: number[] }> {
  return await page.evaluate(async () => {
    const ids = (await window.oxe.workspace.list()).flatMap(workspace => workspace.panes.filter(pane => pane.type === 'terminal').map(pane => pane.id))
    let running = 0
    const pids: number[] = []
    for (const id of ids) {
      try {
        const status = await window.oxe.terminal.status(id)
        if (status.running) running++
        if (status.pid && status.pid > 0) pids.push(status.pid)
      } catch { /* not started */ }
    }
    return { ids, running, pids }
  })
}

const wait = <T>(ms: number, value: T): Promise<T> => new Promise(resolve => setTimeout(() => resolve(value), ms))
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' } }

interface QuitResult { closeState: 'resolved' | 'rejected' | 'timeout' | 'no-exit'; observed: number; exitMs: number | null; code: number | null; signal: string | null; pipesMs: number | null; closeMs: number | null; left: number[] }

/** app.quit() as a person's Quit does it; times the exit and the release of every stdio pipe, then looks for survivors. */
async function quitTimed({ app, page, child }: Launched, pids: number[]): Promise<QuitResult> {
  // On Windows Playwright launches via cmd.exe. Keep the original launcher
  // deadline and measure Chromium roles separately in diagnostic runs.
  const roles = process.env.OXE_QUIT_ROLES === '1'
    ? await app.evaluate(({ app }) => app.getAppMetrics().map(({ pid, type }) => ({ pid, type })))
    : []
  const links = new Map<string, number>()
  if (process.platform === 'linux' && child.pid) {
    for (const fd of [0, 1, 2, 3, 4, 5]) {
      try {
        const link = readlinkSync('/proc/' + child.pid + '/fd/' + fd)
        if (/^(socket|pipe):/.test(link)) links.set(link, fd)
      } catch { /* already closed */ }
    }
  }
  const started = Date.now()
  const remaining = new Map(roles.map(({ pid, type }) => [pid, type]))
  const times: Array<{ role: string; ms: number }> = []
  const sample = (): void => {
    for (const [pid, role] of remaining) {
      try { process.kill(pid, 0) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue
        times.push({ role, ms: Date.now() - started })
        remaining.delete(pid)
      }
    }
  }
  const timer = roles.length ? setInterval(sample, 25) : undefined
  const trace = (chunk: Buffer): void => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (line.startsWith('[quit] ')) console.log('[quit-many-shells] +' + (Date.now() - started) + ' ms ' + line)
    }
  }
  child.stdout?.on('data', trace)
  const exited = new Promise<{ at: number; code: number | null; signal: string | null }>(resolve => {
    child.once('exit', (code, signal) => resolve({ at: Date.now(), code, signal }))
  })
  const closed = new Promise<number>(resolve => { child.once('close', () => resolve(Date.now())) })
  // Observe shells still starting, without delaying quit or waiting on a destroyed renderer.
  const observed = new Set(pids)
  let collecting = true
  void (async () => {
    while (collecting && !page.isClosed()) {
      const sample = await shells(page).catch(() => null)
      if (!sample || !collecting) return
      for (const pid of sample.pids) observed.add(pid)
      await wait(50, undefined)
    }
  })()
  await app.evaluate(({ app: electronApp }) => {
    const start = Date.now()
    const mark = (event: string): void => { console.info('[quit] ' + event + ' +' + (Date.now() - start) + ' ms') }
    electronApp.once('will-quit', () => mark('will-quit'))
    electronApp.once('window-all-closed', () => mark('windows closed'))
    process.once('exit', () => mark('process exit'))
    setTimeout(() => electronApp.quit(), 0)
  }).catch(() => undefined)
  // If the app asks before quitting (F26 close guard), the person goes ahead. Plain shells never ask.
  void page.getByTestId('running-turns-proceed').or(page.getByTestId('unsaved-work-discard')).click({ timeout: 3_000 }).catch(() => undefined)
  const exit = await Promise.race([exited, wait(15_000, null)])
  collecting = false
  if (timer) {
    clearInterval(timer)
    sample()
    console.log('[quit-roles]', JSON.stringify({ times, unconfirmed: [...remaining.values()] }))
  }
  const known = [...observed]
  if (!exit) return { closeState: 'no-exit', observed: known.length, exitMs: null, code: null, signal: null, pipesMs: null, closeMs: null, left: known.filter(alive) }
  const traceOwner = links.size && setTimeout(() => {
    const matching: string[] = []
    for (const pid of readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
      try {
        const dir = '/proc/' + pid
        for (const fd of readdirSync(dir + '/fd')) {
          const original = links.get(readlinkSync(dir + '/fd/' + fd))
          if (original === undefined) continue
          const name = readFileSync(dir + '/comm', 'utf8').trim()
          const role = readFileSync(dir + '/cmdline', 'utf8').match(/--type=([a-z-]+)/)?.[1] ?? ''
          matching.push([pid, name, role, fd, original].join(':'))
        }
      } catch { /* gone */ }
    }
    console.log('[quit-fd]', links.size, matching)
  }, 450)
  const closedAt = await Promise.race([closed, wait(PIPES_AFTER_EXIT_MS + 500, 0)])
  if (traceOwner) clearTimeout(traceOwner)
  // Playwright's close, what the heavy-user probe times: it also waits for the app's CDP and inspector sockets.
  const close = await Promise.race([
    app.close().then(() => ({ state: 'resolved' as const, at: Date.now() }), () => ({ state: 'rejected' as const, at: 0 })),
    wait(5_000, { state: 'timeout' as const, at: 0 })
  ])
  const closeDone = close.at
  // A process gone with its parent can take a moment to be reaped: up to a second.
  let left = known.filter(alive)
  for (let tries = 0; left.length && tries < 10; tries++) { await wait(100, undefined); left = left.filter(alive) }
  return { closeState: close.state, observed: known.length, exitMs: exit.at - started, code: exit.code, signal: exit.signal, pipesMs: closedAt ? closedAt - exit.at : null, closeMs: closeDone ? closeDone - exit.at : null, left }
}

function expectQuick(result: QuitResult, what: string): void {
  const said = `${what}: ${JSON.stringify(result)}`
  console.log(`[quit-many-shells] ${process.platform} ${said}`)
  expect(result.exitMs, `${said} (the process must end)`).not.toBeNull()
  expect(result.exitMs!, said).toBeLessThanOrEqual(QUIT_MS)
  expect(result.code, said).toBe(0)
  expect(result.signal, said).toBeNull()
  expect(result.left, `${said} (PTY host and shells still alive)`).toEqual([])
  expect(result.pipesMs, `${said} (a child kept the app's stdio after it exited)`).not.toBeNull()
  expect(result.pipesMs!, said).toBeLessThanOrEqual(PIPES_AFTER_EXIT_MS)
  expect(result.closeState, said).toBe('resolved')
  expect(result.closeMs, `${said} (Playwright's close() still waiting after the exit)`).not.toBeNull()
  expect(result.closeMs!, said).toBeLessThanOrEqual(PIPES_AFTER_EXIT_MS)
}

test.describe.configure({ mode: 'serial' })

test('sair com 16 shells criados nesta sessão leva até 2 s e não deixa processo', async () => {
  test.setTimeout(180_000)
  const launched = await launch()
  try {
    for (const [index, panes] of LAYOUTS.entries()) await createWorkspace(launched.page, repos[index], panes)
    // Keep the immediate-close regression by default. The extra qualification
    // waits for 16 distinct live shells before starting the same stopwatch.
    const full = process.env.OXE_BENCH_QUIT_16 === '1'
    if (full) await expect.poll(async () => {
      const { running, pids } = await shells(launched.page)
      return running === TOTAL ? new Set(pids.filter(alive)).size : 0
    }, { timeout: 30_000 }).toBe(TOTAL)
    const host = await ptyHost(launched.app)
    const { ids, pids } = await shells(launched.page)
    expect(ids).toHaveLength(TOTAL)
    if (full) expect(new Set(pids.filter(alive)).size).toBe(TOTAL)
    const result = await quitTimed(launched, [...(host.pid ? [host.pid] : []), ...pids])
    expectQuick(result, `${TOTAL} shells created in this session (${pids.length} with a pid, PTY host ${host.pid ?? 'absent'})`)
  } finally {
    // Quick when the app has already gone; otherwise ends it (e2e/helpers/electron-close.ts).
    await launched.app.close().catch(() => undefined)
  }
})

test('os 16 shells voltam na reabertura e sair de novo leva até 2 s', async () => {
  test.setTimeout(180_000)
  const launched = await launch()
  try {
    // The session was saved: both workspaces and all their panes are back.
    await expect.poll(async () => (await launched.page.evaluate(async () => (await window.oxe.workspace.list()).length)), { timeout: 30_000 }).toBe(LAYOUTS.length)
    await expect.poll(async () => (await shells(launched.page)).ids.length, { timeout: 30_000 }).toBe(TOTAL)
    // Restored shells running, as in the probe's warm boots: at least the visible workspace's, then a settle.
    // The list comes back over IPC before the visible workspace's panes mount: wait for them (count() does not wait).
    const visiblePanes = visibleHost(launched.page).getByTestId('terminal-pane')
    await expect(visiblePanes.first()).toBeVisible({ timeout: 30_000 })
    const visible = await visiblePanes.count()
    expect(visible).toBeGreaterThan(0)
    await expect.poll(async () => (await shells(launched.page)).running, { timeout: 90_000 }).toBeGreaterThanOrEqual(visible)
    await launched.page.waitForTimeout(2_000)
    const host = await ptyHost(launched.app)
    const { pids, running } = await shells(launched.page)
    const result = await quitTimed(launched, [...(host.pid ? [host.pid] : []), ...pids])
    expectQuick(result, `${TOTAL} shells restored (${running} running, PTY host ${host.pid ?? 'absent'})`)
  } finally {
    // Quick when the app has already gone; otherwise ends it (e2e/helpers/electron-close.ts).
    await launched.app.close().catch(() => undefined)
  }
})
