import { execFile, spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { preparePerfProfile } from './perf-profile'
import { createRequire } from 'node:module'
import { _electron, type ElectronApplication } from '@playwright/test'

const { installNativeDialogStubs } = createRequire(import.meta.url)('./native-dialogs.cjs') as { installNativeDialogStubs: (dialog: unknown, env: NodeJS.ProcessEnv) => boolean }

/**
 * Playwright treats an Electron app as closed when its process emits 'close', which needs the
 * process to exit AND every stdio pipe to close. On Windows CI two things kept close() waiting
 * until the test timed out ("Worker teardown timeout"):
 *  - a child the app started (a shell's console host, node-pty's console-list agent) inherits
 *    those pipes and outlives the app: once Electron has exited, close our end of them;
 *  - Electron itself sometimes does not exit after quit(): after CLOSE_GRACE_MS, report whether
 *    its main process still answers (the diagnostic for the app-side fix) and end the process
 *    tree, then fail the test rather than silently crediting a forced exit.
 * OXE-500: a stuck close also lists the processes of the app's tree still alive (which child held the
 * pipes), and a close of a second or more prints the app's own quit trace (`[quit] …`, one line per
 * step of its shutdown) so a slow quit says which step held it.
 *
 * Loaded from the Playwright configs, which every worker imports, so each spec's
 * `_electron.launch` gets it without changing the specs.
 */
const PIPE_GRACE_MS = 2_000
const CLOSE_GRACE_MS = 15_000
const SLOW_CLOSE_MS = 1_000
const patched = Symbol.for('oxespace.e2e.electronClose')
type Launch = typeof _electron.launch

const wait = <T>(ms: number, value: T): Promise<T> => new Promise(resolve => setTimeout(() => resolve(value), ms).unref())

async function endTree(pid: number | undefined): Promise<void> {
  if (!pid) return
  if (process.platform !== 'win32') {
    try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
    return
  }
  try {
    await promisify(execFile)('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 2_000 })
  } catch {
    console.warn('[electron-close] could not confirm test tree termination')
  }
}

/** Processes still alive that descend from `root` (by parent pid) or, off Windows, sit in its process group. */
export async function survivorsOf(root: number | undefined): Promise<string[]> {
  if (!root) return []
  try {
    const rows = process.platform === 'win32'
      ? (await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) 0 $($_.Name)" }'], { encoding: 'utf8', windowsHide: true, timeout: 2_000 })).stdout
      : spawnSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,comm='], { encoding: 'utf8', timeout: 5_000 }).stdout
    const table = String(rows ?? '').split(/\r?\n/).map(line => line.trim().split(/\s+/)).filter(f => f.length >= 4 && /^\d+$/.test(f[0]))
      .map(([pid, ppid, pgid, ...name]) => ({ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), name: name.join(' ') }))
    const found = new Set<number>([root])
    for (let grew = true; grew;) {
      grew = false
      for (const row of table) {
        if (found.has(row.pid)) continue
        if (found.has(row.ppid) || (process.platform !== 'win32' && row.pgid === root)) { found.add(row.pid); grew = true }
      }
    }
    return table.filter(row => row.pid !== root && found.has(row.pid)).slice(0, 25).map(row => `${row.pid}:${row.name}`)
  } catch {
    return []
  }
}

const run = (file: string, args: string[]): string => {
  try { return String(spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 10_000 }).stdout ?? '') } catch { return '' }
}

/** Linux: every process holding one of `links` (e.g. 'pipe:[123]') as an open fd, or carrying `marker` in its environment. */
function linuxHolders(links: string[], marker: string | undefined): string[] {
  const found: string[] = []
  let pids: string[]
  try { pids = readdirSync('/proc').filter(name => /^\d+$/.test(name) && Number(name) !== process.pid) } catch { return found }
  for (const pid of pids) {
    let why = ''
    try { for (const fd of readdirSync(`/proc/${pid}/fd`)) { if (links.includes(readlinkSync(`/proc/${pid}/fd/${fd}`))) { why = 'holds a stdio pipe'; break } } } catch { /* gone or not ours */ }
    if (!why && marker) { try { if (readFileSync(`/proc/${pid}/environ`, 'utf8').includes(marker)) why = 'launched by the app' } catch { /* gone or not ours */ } }
    if (why) { let name = '?'; try { name = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim().slice(0, 120) } catch { /* gone */ } found.push(`${pid} (${why}): ${name}`) }
    if (found.length >= 25) break
  }
  return found
}

/** The processes at the other end of this test process's established loopback TCP connections (the CDP and inspector sockets). */
async function socketPeers(): Promise<string[]> {
  if (process.platform === 'win32') {
    const script = `Get-NetTCPConnection -OwningProcess ${process.pid} -State Established -ErrorAction SilentlyContinue | ForEach-Object { $p = $_.RemotePort; Get-NetTCPConnection -LocalPort $p -State Established -ErrorAction SilentlyContinue | ForEach-Object { "port $p held by $($_.OwningProcess) $((Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName)" } }`
    try {
      const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
        { windowsHide: true, timeout: 2_000, encoding: 'utf8' })
      return stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 25)
    } catch { return ['unavailable'] }
  }
  const rows = run('ss', ['-tanpH', 'state', 'established']).split(/\r?\n/).filter(Boolean)
  const mine = rows.filter(row => row.includes(`pid=${process.pid},`))
  const ports = new Set(mine.map(row => row.trim().split(/\s+/)[3]?.split(':').pop()).filter(Boolean))
  return rows.filter(row => !row.includes(`pid=${process.pid},`) && [...ports].some(port => row.trim().split(/\s+/)[2]?.endsWith(`:${port}`)))
    .map(row => row.trim().replace(/\s+/g, ' ')).slice(0, 25)
}

function guard(app: ElectronApplication): void {
  const child = app.process()
  const closePipes = (): void => {
    for (const stream of [child.stdin, child.stdout, child.stderr, ...child.stdio.slice(3)]) {
      if (stream && !stream.destroyed) stream.destroy()
    }
  }
  let exitedAt = 0
  child.once('exit', () => { exitedAt = Date.now(); setTimeout(closePipes, PIPE_GRACE_MS).unref() })
  // When each part of Playwright's close came: every stdio pipe closed, the app's 'close', its context's 'close'.
  const stages: Record<string, number> = {}
  child.once('close', () => { stages.pipes = Date.now() })
  app.once('close', () => { stages.app = Date.now() })
  try { app.context().once('close', () => { stages.context = Date.now() }) } catch { /* no context */ }
  // Linux: this process's ends of the app's stdio pipes, to find who else holds them on a stuck close.
  const pipeLinks: string[] = []
  if (process.platform === 'linux') {
    for (const stream of [child.stdout, child.stderr, ...child.stdio.slice(3)]) {
      const fd = (stream as unknown as { _handle?: { fd?: number } } | null)?._handle?.fd
      if (typeof fd === 'number' && fd >= 0) { try { pipeLinks.push(readlinkSync(`/proc/self/fd/${fd}`)) } catch { /* not readable */ } }
    }
  }
  // The app's quit trace (electron/main/quit-shutdown.ts), printed only for a slow close.
  const quitLines: string[] = []
  const keepQuitLines = (chunk: Buffer | string): void => {
    for (const line of String(chunk).split(/\r?\n/)) if (line.includes('[quit] ') && quitLines.push(line.trim()) > 5) quitLines.shift()
  }
  child.stdout?.on('data', keepQuitLines)
  child.stderr?.on('data', keepQuitLines)

  const close = app.close.bind(app)
  app.close = async () => {
    const started = Date.now()
    const closing = close()
    const report = (): void => {
      const took = Date.now() - started
      if (took < SLOW_CLOSE_MS) return
      const exit = exitedAt ? `process exit after ${exitedAt - started} ms` : 'process exit not seen'
      const after = Object.entries(stages).map(([name, at]) => `${name} ${at - started} ms`).join(', ') || 'none'
      console.warn(`[electron-close] close() took ${took} ms (${exit}; then: ${after}); app: ${quitLines.join(' / ') || 'no quit trace'}`)
    }
    if (await Promise.race([closing.then(() => true, () => true), wait(CLOSE_GRACE_MS, false)])) { report(); return closing }
    // Report the original deadline before collecting diagnostics. The process can
    // exit while the probes are running, so never reuse their PIDs for teardown.
    report()
    const diagnosticStart = performance.now()
    const exited = child.exitCode !== null || child.signalCode !== null
    const answers = exited ? 'exited' : await Promise.race([app.evaluate(() => 'yes').catch(() => 'error'), wait(2_000, 'no')])
    // A Windows load run may coexist with an installed app. Use the original
    // child handle only, never a PID lookup after the process or its pipes exit.
    if (process.platform === 'win32' && launchMarkers.get(app)?.includes('oxe-load-')) {
      console.warn(`[electron-close] load test exceeded ${CLOSE_GRACE_MS} ms, child exited: ${exited}, main: ${answers}`)
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      closePipes()
      await Promise.race([closing.catch(() => undefined), wait(5_000, undefined)])
      throw new Error('Load test exceeded the normal shutdown deadline')
    }
    const [survivors, peers] = await Promise.all([survivorsOf(child.pid), socketPeers()])
    const elapsed = Math.round(performance.now() - diagnosticStart)
    const stillRunning = child.exitCode === null && child.signalCode === null
    const marker = launchMarkers.get(app)
    const holders = process.platform === 'linux' ? linuxHolders(pipeLinks, marker) : []
    console.warn(`[electron-close] diagnostics +${elapsed} ms: socket peers of this test process: ${peers.join(' / ') || 'none'}; ${process.platform === 'linux' ? `pipe holders and app-launched processes: ${holders.join(' / ') || 'none'}` : ''}`)
    console.warn(`[electron-close] exceeded ${CLOSE_GRACE_MS} ms, main: ${answers}, running now: ${stillRunning}, descendants: ${survivors.join(', ') || 'none confirmed'}`)
    if (stillRunning) {
      await endTree(child.pid)
      // If taskkill stalled or failed, fall back to the original launcher handle.
      if (process.platform === 'win32' && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    if (process.platform !== 'win32') {
      for (const entry of survivors) { const pid = Number(entry.split(':')[0]); if (pid) await endTree(pid) }
    }
    closePipes()
    await Promise.race([closing.catch(() => undefined), wait(5_000, undefined)])
    throw new Error('Electron exceeded the normal shutdown deadline')
  }
}

/** The launch's own OXESPACE_DB_PATH, which every process the app starts inherits: finds them after setsid or reparenting. */
const launchMarkers = new WeakMap<ElectronApplication, string>()

const electron = _electron as typeof _electron & { [patched]?: true }
if (!electron[patched]) {
  electron[patched] = true
  const launch: Launch = electron.launch.bind(electron)
  electron.launch = (async (...args: Parameters<Launch>) => {
    const options = args[0] as { args?: string[]; executablePath?: string; env?: NodeJS.ProcessEnv } | undefined
    if (options?.executablePath && options.executablePath === process.env.OXESPACE_PACKAGED_EXECUTABLE) {
      const profile = options.args?.find(arg => arg.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length)
      if (!profile) throw Error('Packaged tests require a temporary profile')
      mkdirSync(profile, { recursive: true })
      preparePerfProfile(join(profile, 'oxespace.sqlite3'))
    }
    const app = await launch(...args)
    // A packaged executable does not go through e2e/electron-main.cjs: stub its dialogs as soon as main answers.
    const dbPath = options?.env?.OXESPACE_DB_PATH
    if (dbPath) launchMarkers.set(app, `OXESPACE_DB_PATH=${dbPath}`)
    guard(app)
    const viaEntry = (options?.args ?? []).some(arg => /electron-main\.cjs$/.test(arg))
    const env = options?.env ?? process.env
    if (!viaEntry && env.OXESPACE_E2E_NATIVE_DIALOGS !== '1') {
      await app.evaluate(({ dialog }, source) => { (0, eval)(`(${source})`)(dialog, {}) }, installNativeDialogStubs.toString()).catch(() => undefined)
    }
    return app
  }) as Launch
}
