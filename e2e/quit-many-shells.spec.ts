// OXE-500: quitting with many shells is quick and leaves nothing behind. On 1.6.3 a quit right after creating 8
// workspaces with 18 shells (the OXE-495 heavy-user probe) did not end in 15 s on Windows or Linux: Electron exited,
// but the PTY host stayed alive with the app's stdio. With the same shells restored from the previous run, the quit
// took about 300 ms. Here 16 real shells are created in the session (a 12-pane and a 4-pane workspace) and the app
// quits as soon as the panes mount, without waiting for the shells; then the same profile reopens, the 16 shells come
// back and the app quits again. Each quit must end the process within 2 s, leave neither the PTY host nor a known
// shell alive, and release the app's stdio within 1 s of the exit (no child holding it).
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { freemem, tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { launchForPerf, packagedExecutable } from './helpers/perf-launch'
import { syntheticPerfEnv } from './helpers/perf-profile'
import { exitSpans, startQuitObserver } from './helpers/quit-exits'
import { daemonQuit, daemonTiming, quitLines, type DaemonQuit } from './helpers/quit-lines'
import { observeQuitPipes, type QuitPipe } from './helpers/quit-pipes'
import { ptyHost } from './helpers/pty-host'
import { modeButton } from './helpers/modes'

const QUIT_MS = 2_000
const PIPES_AFTER_EXIT_MS = 1_000
const LAYOUTS = [12, 4]
const TOTAL = LAYOUTS.reduce((sum, panes) => sum + panes, 0)

// Only the create/restore pair shares a profile. Listing tests must not leave temporary directories.
let root: string | undefined
function pairProfile(): string {
  return root ??= realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-quit-many-')))
}
test.afterAll(() => {
  if (root && realpathSync.native(root) === root) rmSync(root, { recursive: true, force: true, maxRetries: 3 })
})

type Observer = ReturnType<typeof startQuitObserver>
interface Launched {
  app: ElectronApplication
  page: Page
  child: ChildProcess
  observer?: Observer
  early?: Awaited<ReturnType<Observer['arm']>>
}

const appRoles = (app: ElectronApplication) =>
  app.evaluate(({ app }) => app.getAppMetrics().map(({ pid, type }) => ({ pid, type })))

async function launch(profile: string, diagnostic?: 'disable-gpu'): Promise<Launched> {
  // Run the same probe against another locally built worktree without touching its test files.
  const control = process.env.OXE_QUIT_BUILD_ROOT
  if (diagnostic && control) throw Error('GPU diagnostic cannot use a different build root')
  const entry = join(control || process.cwd(), 'e2e', 'electron-main.cjs')
  if (control && packagedExecutable()) throw new Error('Choose a control build or a packaged executable, never both')
  const env = {
    ...process.env,
    ...(control ? { OXESPACE_RUST_PTY_DAEMON: realpathSync.native(join(control, 'out', 'native',
      process.platform === 'win32' ? 'oxe-pty-daemon.exe' : 'oxe-pty-daemon')) } : {}),
    TZ: 'UTC', OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_QUIT_TRACE: process.env.OXE_QUIT_MARKS === '0' ? '0' : '1', OXESPACE_LOCALE: 'en-US',
    OXESPACE_DB_PATH: join(profile, 'oxespace.sqlite3'), GIT_CEILING_DIRECTORIES: profile
  }
  const app = control
    ? await electron.launch({ args: [entry], env: syntheticPerfEnv(env) })
    : await launchForPerf(env, undefined, false, diagnostic)
  // Kept at launch: Playwright stops answering app.process() once the app has gone.
  const child = app.process()
  let observer: Observer | undefined
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('load')
    await page.setViewportSize({ width: 1600, height: 1000 })
    const mode = process.platform === 'win32' && process.env.OXE_QUIT_WIN_TIMES
    if (mode === '1' || mode === 'early') observer = startQuitObserver()
    // Observe only the roles already present. No extra round trip at quit.
    const early = mode === 'early'
      ? await observer!.arm([{ pid: child.pid!, type: 'launcher' }, ...await appRoles(app)])
      : undefined
    return { app, page, child, observer, early }
  } catch (error) {
    observer?.dispose()
    await app.close()
    throw error
  }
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

// The standalone Rust daemon does not appear in Electron's utility metrics.
// Read only the PID from this test's private profile. Never log the descriptor.
async function terminalOwner(app: ElectronApplication): Promise<number | null> {
  const host = await ptyHost(app)
  if (host.pid) return host.pid
  const profile = await app.evaluate(({ app }) => app.getPath('userData'))
  const file = join(profile, 'pty-daemon.json')
  if (!existsSync(file)) return null
  const { pid } = JSON.parse(readFileSync(file, 'utf8')) as { pid?: number }
  if (!pid || !Number.isSafeInteger(pid) || pid < 2 || !alive(pid)) throw Error('Invalid test PTY daemon PID')
  return pid
}

interface QuitResult { tail?: { drainMs: number | null; startMs: number | null }; daemon: DaemonQuit; ackMs: number | null; detachedMs: number | null; pipes?: QuitPipe[]; closeState: 'resolved' | 'rejected' | 'timeout' | 'no-exit'; observed: number; exitMs: number | null; code: number | null; signal: string | null; pipesMs: number | null; closeMs: number | null; left: number[] }

/** Measure from the selected quit action through process exit, pipe release and survivor checks. */
async function quitTimed({ app, page, child, observer, early }: Launched, pids: number[], owner: number | null): Promise<QuitResult> {
  const source = process.env.OXE_QUIT_SOURCE ?? 'app'
  if (!['app', 'menu', 'window'].includes(source)) throw Error('Unknown quit action')
  if (source !== 'app' && process.platform === 'darwin') throw Error('Closing the last window keeps the application open on macOS')
  const exitItem = page.getByRole('menuitem', { name: 'Exit', exact: true })
  if (source === 'menu') {
    await page.locator('.app-menubar-inline').getByRole('button', { name: 'OXESpace', exact: true }).click()
    await expect(exitItem).toBeVisible()
  }
  // On Windows Playwright launches via cmd.exe. Keep the original launcher
  // deadline and measure Chromium roles separately in diagnostic runs.
  const setupStarted = observer ? performance.now() : 0
  const roles = (observer && !early) || process.env.OXE_QUIT_ROLES === '1' ? await appRoles(app) : []
  const readExits = early ?? await observer?.arm([
    { pid: child.pid!, type: 'launcher' }, ...roles,
    ...pids.map(pid => ({ pid, type: pid === owner ? 'PTY owner' : 'shell' }))
  ])
  observer?.begin()
  const observerSetupMs = observer ? Math.round(performance.now() - setupStarted) : undefined
  const pipes = observeQuitPipes(child)
  const started = Date.now()
  const remaining = new Map<number, string>(roles.map(({ pid, type }) => [pid, type]))
  // Include the standalone PTY and confirmed shells in the diagnostic timeline.
  // These samples are independent of the exit deadline and the survivor check.
  if (roles.length) for (const pid of pids) {
    if (pid === owner) remaining.set(pid, 'PTY owner')
    else if (!remaining.has(pid)) remaining.set(pid, 'shell')
  }
  let lastSample = performance.now()
  let longestSampleGapMs = 0
  const freeMiB = () => Math.round(freemem() / 2 ** 20)
  const freeAtQuit = roles.length || observer ? freeMiB() : undefined
  const times: Array<{ role: string; ms: number }> = []
  const sample = (): void => {
    const now = performance.now()
    longestSampleGapMs = Math.max(longestSampleGapMs, Math.round(now - lastSample))
    lastSample = now
    for (const [pid, role] of remaining) {
      try { process.kill(pid, 0) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue
        times.push({ role, ms: Date.now() - started })
        remaining.delete(pid)
      }
    }
  }
  const timer = roles.length && process.env.OXE_QUIT_ROLES === '1' ? setInterval(sample, 25) : undefined
  let debuggerWaitMs: number | null = null
  let tail = ''
  const inspector = (chunk: Buffer): void => {
    if (debuggerWaitMs !== null) return
    const line = tail + chunk.toString('latin1')
    if (line.includes('Waiting for the debugger to disconnect')) debuggerWaitMs = Date.now() - started
    tail = line.slice(-40)
  }
  if (readExits) child.stderr?.on('data', inspector)
  let daemon: DaemonQuit = 'unobserved'
  const timing = daemonTiming()
  let jsExitMs: number | null = null
  const trace = quitLines(line => {
    if (line.startsWith('[quit] js-exit-epoch ')) {
      const stamp = Number(line.slice('[quit] js-exit-epoch '.length))
      if (Number.isSafeInteger(stamp) && stamp >= started) jsExitMs = stamp - started
    }
    timing.observe(line)
    daemon = daemonQuit(daemon, line)
    console.log('[quit-many-shells] +' + (Date.now() - started) + ' ms ' + line)
  })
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
  await app.evaluate(({ app: electronApp, webContents, BrowserWindow }, action) => {
    const start = performance.now()
    const mark = (event: string): void => { console.info('[quit] ' + event + ' +' + Math.round(performance.now() - start) + ' ms') }
    if (process.env.OXESPACE_QUIT_TRACE === '1') {
      // Correlate the main clock with the external observations without treating
      // stdout delivery time as the time the event happened.
      console.info('[quit] ' + JSON.stringify({ phase: 'probe', atMs: Math.round(start) }))
      // The Windows observer also records UTC epoch milliseconds. Do not
      // compare performance.now() with an OS exit time or stdout arrival.
      const epoch = Date.now()
      process.once('exit', () => {
        const end = Date.now()
        if (Math.abs(end - epoch - (performance.now() - start)) < 25) console.info('[quit] js-exit-epoch ' + end)
      })
      for (const contents of webContents.getAllWebContents()) {
        const role = contents.getType()
        contents.once('destroyed', () => mark('surface ' + role + ' destroyed'))
      }
    }
    electronApp.once('will-quit', () => mark('will-quit'))
    electronApp.once('window-all-closed', () => mark('windows closed'))
    process.once('exit', () => mark('process exit'))
    if (action === 'app') setTimeout(() => electronApp.quit(), 0)
    if (action === 'window') {
      const target = BrowserWindow.getAllWindows().find(window => window.isVisible())
      if (!target) throw Error('No visible test window')
      setTimeout(() => target.close(), 0)
    }
  }, source)
  if (source === 'menu') {
    // A successful click may destroy the page before Playwright receives the reply.
    await exitItem.click({ timeout: 3000 }).catch(error => { if (!page.isClosed()) throw error })
  }
  // If the app asks before quitting (F26 close guard), the person goes ahead. Plain shells never ask.
  void page.getByTestId('running-turns-proceed').or(page.getByTestId('unsaved-work-discard')).click({ timeout: 3_000 }).catch(() => undefined)
  const exit = await Promise.race([exited, wait(15_000, null)])
  collecting = false
  if (timer) {
    clearInterval(timer)
    sample()
    console.log('[quit-roles]', JSON.stringify({
      times, unconfirmed: [...remaining.values()], longestSampleGapMs, freeAtQuit, freeAtExit: freeMiB()
    }))
  }
  if (readExits) child.stderr?.off('data', inspector)
  const known = [...observed]
  const atExit = pipes.snapshot()
  if (process.env.OXE_QUIT_MARKS !== '0') console.log('[quit-main-spans]', JSON.stringify(timing.spans()))
  if (!exit) {
    child.stdout?.off('data', trace)
    pipes.dispose()
    return { daemon, ...timing.result(), closeState: 'no-exit', observed: known.length, exitMs: null, code: null, signal: null, pipesMs: null, closeMs: null, left: known.filter(alive) }
  }
  const closedAt = await Promise.race([closed, wait(PIPES_AFTER_EXIT_MS + 500, 0)])
  // Capture before the harness's two-second cleanup can destroy the local streams.
  child.stdout?.off('data', trace)
  const atCheck = pipes.snapshot()
  pipes.dispose()
  if (observer || roles.length || !closedAt || closedAt - exit.at > PIPES_AFTER_EXIT_MS) {
    console.log('[quit-pipes]', JSON.stringify({ atExit, atCheck, launcherExitMs: exit.at - started }))
  }
  // Playwright's close, what the heavy-user probe times: it also waits for the app's CDP and inspector sockets.
  const close = await Promise.race([
    app.close().then(() => ({ state: 'resolved' as const, at: Date.now() }), () => ({ state: 'rejected' as const, at: 0 })),
    wait(5_000, { state: 'timeout' as const, at: 0 })
  ])
  const closeDone = close.at
  // A process gone with its parent can take a moment to be reaped: up to a second.
  let left = known.filter(alive)
  for (let tries = 0; left.length && tries < 10; tries++) { await wait(100, undefined); left = left.filter(alive) }
  if (readExits) {
    const times = await readExits(started)
    console.log('[quit-windows]', JSON.stringify({ times, ...exitSpans(times, jsExitMs), scope: early ? 'startup' : 'all', debuggerWaitMs, observerSetupMs, freeAtQuit, launcherEventMs: exit.at - started }))
  }
  return { daemon, ...timing.result(), pipes: atCheck, closeState: close.state, observed: known.length, exitMs: exit.at - started, code: exit.code, signal: exit.signal, pipesMs: closedAt ? closedAt - exit.at : null, closeMs: closeDone ? closeDone - exit.at : null, left }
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
  for (const pipe of result.pipes ?? []) {
    if (pipe.fd !== 1 && pipe.fd !== 2) continue
    expect(pipe.eofMs, `${said} (no EOF on fd ${pipe.fd})`).not.toBeNull()
  }
  expect(result.closeState, said).toBe('resolved')
  expect(result.closeMs, `${said} (Playwright's close() still waiting after the exit)`).not.toBeNull()
  expect(result.closeMs!, said).toBeLessThanOrEqual(PIPES_AFTER_EXIT_MS)
  // Allow a control build without trace support unless explicitly qualifying the daemon.
  if (result.daemon !== 'unobserved' || process.env.OXE_QUIT_REQUIRE_DAEMON_REPLY === '1') {
    expect(result.daemon, said).toBe('confirmed')
    expect(result.ackMs, said).not.toBeNull()
    expect(result.detachedMs, said).not.toBeNull()
    if (result.tail) {
      expect(process.platform, said).toBe('win32')
      expect(result.observed, said).toBeGreaterThanOrEqual(17) // 16 shells plus the owner
      expect(result.tail.drainMs, said).not.toBeNull()
      expect(result.tail.drainMs!, said).toBeLessThanOrEqual(800)
      expect(result.tail.startMs, said).not.toBeNull()
      expect(result.tail.startMs!, said).toBeGreaterThanOrEqual(result.tail.drainMs!)
    }
    const replyBudget = result.tail ? 1_000 : 800
    expect(result.ackMs!, said).toBeLessThanOrEqual(replyBudget)
    expect(result.detachedMs!, said).toBeLessThanOrEqual(replyBudget)
  }
}

test.describe.configure({ mode: 'serial' })

if (process.env.OXE_QUIT_CONTROL === '1') {
  test('Windows inspector control with 12 + 4 restored shells', async () => {
    test.skip(process.platform !== 'win32')
    if (packagedExecutable() || process.env.OXE_QUIT_BUILD_ROOT) throw Error('Use the local build for both arms')
    const { controlRestore } = await import('./helpers/quit-control')
    test.setTimeout(480_000)
    expect(freemem()).toBeGreaterThanOrEqual(4 * 2 ** 30)
    const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-quit-control-')))
    const arms = process.env.OXE_QUIT_INSPECT_FIRST === '1' ? [true, false, false, true] : [false, true, true, false]
    try {
      const seed = await launch(profile)
      try {
        for (const count of LAYOUTS) {
          const dir = join(profile, 'repo-' + count)
          mkdirSync(dir)
          await createWorkspace(seed.page, dir, count)
        }
        await expect.poll(async () => new Set((await shells(seed.page)).pids.filter(alive)).size, { timeout: 30000 }).toBe(TOTAL)
      } finally {
        seed.observer?.dispose()
        await seed.app.close()
      }
      for (const inspected of arms) await controlRestore(profile, inspected)
    } finally {
      if (realpathSync.native(profile) === profile) rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
    }
  })
}

if (process.env.OXE_QUIT_OUTPUT === '1') {
  test('quit during continuous PTY output reclaims the writer, shell and daemon', async () => {
    const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-quit-output-')))
    const repo = join(profile, 'repo')
    mkdirSync(repo)
    // The writer self-terminates even if setup fails or the harness disappears.
    writeFileSync(join(repo, 'pulse.cjs'), [
      "let sequence = 0",
      "const timer = setInterval(() => console.log('pulse:' + process.pid + ':' + ++sequence + ' ' + 'x'.repeat(256)), 25)",
      "setTimeout(() => clearInterval(timer), 20000)"
    ].join('\n'))
    const launched = await launch(profile)
    try {
      const { page, app } = launched
      await createWorkspace(page, repo, 1)
      await expect.poll(async () => (await shells(page)).pids.length, { timeout: 30_000 }).toBe(1)
      const { ids, pids } = await shells(page)
      const owner = await terminalOwner(app)
      expect(owner).not.toBeNull()
      const writer = await page.evaluate(async paneId => {
        const terminal = window.oxe.terminal
        return new Promise<number>((resolve, reject) => {
          let tail = ''
          const timeout = setTimeout(() => { stop(); reject(Error('No sustained PTY output')) }, 12_000)
          const stop = terminal.onData(paneId, event => {
            tail = (tail + event.data).slice(-4096)
            const match = /pulse:(\d+):10 /.exec(tail)
            if (match) { clearTimeout(timeout); stop(); resolve(Number(match[1])) }
          })
          void terminal.write({ paneId, data: 'node ./pulse.cjs\r' })
        })
      }, ids[0])
      const observed = [owner!, ...pids, writer]
      expect(new Set(observed.filter(alive)).size).toBe(3)
      expectQuick(await quitTimed(launched, observed, owner), 'continuous output')
    } finally {
      launched.observer?.dispose()
      await launched.app.close().catch(() => undefined)
      if (realpathSync.native(profile) === profile) rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
    }
  })
}

async function verifyCreated(profile: string, layouts: number[], full: boolean, diagnostic?: 'disable-gpu'): Promise<void> {
  const count = layouts.reduce((sum, panes) => sum + panes, 0)
  const repos = layouts.map((_, index) => join(profile, `repo-${index}`))
  for (const repo of repos) mkdirSync(repo, { recursive: true })
  const launched = await launch(profile, diagnostic)
  try {
    if (diagnostic) {
      expect(await launched.app.evaluate(({ app }) => app.commandLine.hasSwitch('disable-gpu'))).toBe(true)
      console.log('[quit-diagnostic] --disable-gpu, excluded from release qualification')
    }
    const started = performance.now()
    for (const [index, panes] of layouts.entries()) await createWorkspace(launched.page, repos[index], panes)
    if (full) await expect.poll(async () => {
      const { running, pids } = await shells(launched.page)
      return running === count ? new Set(pids.filter(alive)).size : 0
    }, { timeout: 30_000 }).toBe(count)
    const owner = await terminalOwner(launched.app)
    const { ids, pids } = await shells(launched.page)
    expect(ids).toHaveLength(count)
    if (full) {
      expect(owner, 'a confirmed PTY owner must be included in survivor checks').not.toBeNull()
      expect(new Set(pids.filter(alive)).size).toBe(count)
      console.log('[quit-ready]', { count, ms: Math.round(performance.now() - started) })
    }
    const result = await quitTimed(launched, [...(owner ? [owner] : []), ...pids], owner)
    expectQuick(result, `${count} shells created in this session (${pids.length} with a pid, PTY owner ${owner ?? 'absent'})`)
  } finally {
    launched.observer?.dispose()
    await launched.app.close().catch(() => undefined)
  }
}

if (process.platform === 'win32' && process.env.OXE_QUIT_NATIVE_EXECUTABLE) {
  test('Windows window close with 16 restored shells without a debugger', async () => {
    test.setTimeout(210_000)
    if (!packagedExecutable() || process.env.OXE_QUIT_BUILD_ROOT) throw Error('Prepare with the matching inspection copy')
    const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-native-window-')))
    try {
      const { execFileSync } = await import('node:child_process')
      execFileSync(process.execPath, ['scripts/check-fuses.mjs', '--app', packagedExecutable()!,
        '--test-copy-of', process.env.OXE_QUIT_NATIVE_EXECUTABLE!], { windowsHide: true })
      // Only the active workspace is guaranteed to restore without UI interaction.
      const prep = await launch(profile)
      try {
        const repo = join(profile, 'repo')
        mkdirSync(repo)
        await createWorkspace(prep.page, repo, TOTAL)
        await expect.poll(async () => (await shells(prep.page)).running, { timeout: 45_000 }).toBe(TOTAL)
      } finally {
        prep.observer?.dispose()
        await prep.app.close()
      }
      expect(prep.child.exitCode).toBe(0)
      const { nativeWindowClose } = await import('./helpers/quit-window')
      const result = await nativeWindowClose(process.env.OXE_QUIT_NATIVE_EXECUTABLE!, profile)
      console.log('[native-close]', JSON.stringify(result))
      expect(result).toMatchObject({ alive: TOTAL + 1, left: 0, confirmed: true, code: 0 })
      expect(result.elapsedMs).toBeLessThanOrEqual(QUIT_MS)
    } finally {
      if (realpathSync.native(profile) === profile) rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
    }
  })
}

if (process.env.OXE_QUIT_GPU_DIAG === '1') {
  test('diagnostic quit without GPU', async () => {
    test.setTimeout(180_000)
    const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-quit-gpu-')))
    try { await verifyCreated(profile, LAYOUTS, true, 'disable-gpu') }
    finally {
      if (realpathSync.native(profile) === profile) rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
    }
  })
}

// Manual qualification only. Serial mode stops escalation on the first failure.
// The existing immediate-close and restored-profile checks remain mandatory.
if (process.env.OXE_QUIT_LADDER === '1') {
  test('quit baseline with no shells after the monitor has opened', async () => {
    const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-quit-baseline-')))
    const launched = await launch(profile)
    try {
      // The empty Code welcome screen has no resource indicator. Open Chat
      // without starting any provider, terminal or project task.
      await modeButton(launched.page, 'thread').click({ timeout: 15_000 })
      const button = launched.page.getByRole('button', { name: 'OXESpace resources', exact: true })
      await button.click({ timeout: 30_000 })
      await expect(launched.page.getByTestId('resource-monitor')).toBeVisible()
      expect((await shells(launched.page)).ids).toHaveLength(0)
      const owner = await terminalOwner(launched.app)
      const result = await quitTimed(launched, owner ? [owner] : [], owner)
      expectQuick(result, 'monitor open, no shells')
    } finally {
      launched.observer?.dispose()
      await launched.app.close().catch(() => undefined)
      if (realpathSync.native(profile) === profile) rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
    }
  })

  for (const layouts of [[1], [4], [4, 4], LAYOUTS]) {
    const count = layouts.reduce((sum, panes) => sum + panes, 0)
    test(`quit ladder with ${count} confirmed live shells`, async () => {
      test.setTimeout(180_000)
      if (freemem() < 2 * 2 ** 30) throw Error('Insufficient free memory for the next shell count')
      const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-quit-ladder-')))
      await verifyCreated(profile, layouts, true)
      if (realpathSync.native(profile) === profile) rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
    })
  }
}

test('sair com 16 shells criados nesta sessão leva até 2 s e não deixa processo', async () => {
  test.setTimeout(180_000)
  await verifyCreated(pairProfile(), LAYOUTS, process.env.OXE_BENCH_QUIT_16 === '1')
})

test('os 16 shells voltam na reabertura e sair de novo leva até 2 s', async () => {
  test.setTimeout(180_000)
  const launched = await launch(pairProfile())
  try {
    // The session was saved: both workspaces and all their panes are back.
    await expect.poll(async () => (await launched.page.evaluate(async () => (await window.oxe.workspace.list()).length)), { timeout: 30_000 }).toBe(LAYOUTS.length)
    await expect.poll(async () => (await shells(launched.page)).ids.length, { timeout: 30_000 }).toBe(TOTAL)
    // A restored profile can open in Chat, where the terminal host is hidden.
    // Select Code before validating the actual panes and live shell processes.
    await modeButton(launched.page, 'code').click()
    await expect(modeButton(launched.page, 'code')).toHaveAttribute('aria-selected', 'true')
    // Restored shells running, as in the probe's warm boots: at least the visible workspace's, then a settle.
    // The list comes back over IPC before the visible workspace's panes mount: wait for them (count() does not wait).
    const visiblePanes = visibleHost(launched.page).getByTestId('terminal-pane')
    await expect(visiblePanes.first()).toBeVisible({ timeout: 30_000 })
    const visible = await visiblePanes.count()
    expect(visible).toBeGreaterThan(0)
    await expect.poll(async () => (await shells(launched.page)).running, { timeout: 90_000 }).toBeGreaterThanOrEqual(visible)
    if (process.env.OXE_BENCH_QUIT_16 === '1') {
      // Restoring a layout can leave hidden workspaces dormant. Activate each
      // through the sidebar, then require distinct live processes across both.
      const items = launched.page.getByTestId('sidebar-workspace-item')
      await expect(items).toHaveCount(LAYOUTS.length)
      for (const item of await items.all()) {
        await item.getByTestId('sidebar-workspace-select').click()
        await expect(item).toHaveAttribute('data-active', '')
        await expect(visibleHost(launched.page).getByTestId('terminal-pane').first()).toBeVisible()
      }
      await expect.poll(async () => {
        const { running, pids } = await shells(launched.page)
        return running === TOTAL ? new Set(pids.filter(alive)).size : 0
      }, { timeout: 60_000 }).toBe(TOTAL)
    }
    await launched.page.waitForTimeout(2_000)
    const owner = await terminalOwner(launched.app)
    const { pids, running } = await shells(launched.page)
    const live = new Set(pids.filter(alive)).size
    if (process.env.OXE_BENCH_QUIT_16 === '1') {
      expect(owner, 'a restored PTY owner must be included in survivor checks').not.toBeNull()
      expect(running).toBe(TOTAL)
      expect(live).toBe(TOTAL)
    }
    const result = await quitTimed(launched, [...(owner ? [owner] : []), ...pids], owner)
    expectQuick(result, `${TOTAL} panes restored (${running} running, ${live} live PIDs, PTY owner ${owner ?? 'absent'})`)
  } finally {
    // Quick when the app has already gone; otherwise ends it (e2e/helpers/electron-close.ts).
    launched.observer?.dispose()
    await launched.app.close().catch(() => undefined)
  }
})
