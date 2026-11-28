import { spawnSync } from 'node:child_process'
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
 *    tree, so one stuck shutdown cannot fail the run.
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

function endTree(pid: number | undefined): void {
  if (!pid) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  else { try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ } }
}

/** Processes still alive that descend from `root` (by parent pid) or, off Windows, sit in its process group. */
export function survivorsOf(root: number | undefined): string[] {
  if (!root) return []
  try {
    const rows = process.platform === 'win32'
      ? spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) 0 $($_.Name)" }'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 }).stdout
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

function guard(app: ElectronApplication): void {
  const child = app.process()
  const closePipes = (): void => {
    for (const stream of [child.stdin, child.stdout, child.stderr, ...child.stdio.slice(3)]) {
      if (stream && !stream.destroyed) stream.destroy()
    }
  }
  let exitedAt = 0
  child.once('exit', () => { exitedAt = Date.now(); setTimeout(closePipes, PIPE_GRACE_MS).unref() })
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
      console.warn(`[electron-close] close() took ${took} ms (${exit}); app: ${quitLines.join(' / ') || 'no quit trace'}`)
    }
    if (await Promise.race([closing.then(() => true, () => true), wait(CLOSE_GRACE_MS, false)])) { report(); return closing }
    const exited = child.exitCode !== null || child.signalCode !== null
    const answers = exited ? 'exited' : await Promise.race([app.evaluate(() => 'yes').catch(() => 'error'), wait(2_000, 'no')])
    const survivors = survivorsOf(child.pid)
    console.warn(`[electron-close] close() still waiting after ${CLOSE_GRACE_MS / 1000} s; Electron ${exited ? 'has exited (pipes held by a child)' : `is still running, main process answers: ${answers}`}; still alive in its tree: ${survivors.join(', ') || 'none found'}; ending process tree ${child.pid}`)
    report()
    endTree(child.pid)
    for (const entry of survivors) { const pid = Number(entry.split(':')[0]); if (pid) endTree(pid) }
    closePipes()
    await Promise.race([closing.catch(() => undefined), wait(5_000, undefined)])
  }
}

const electron = _electron as typeof _electron & { [patched]?: true }
if (!electron[patched]) {
  electron[patched] = true
  const launch: Launch = electron.launch.bind(electron)
  electron.launch = (async (...args: Parameters<Launch>) => {
    const app = await launch(...args)
    guard(app)
    // A packaged executable does not go through e2e/electron-main.cjs: stub its dialogs as soon as main answers.
    const options = args[0] as { args?: string[]; executablePath?: string; env?: NodeJS.ProcessEnv } | undefined
    const viaEntry = (options?.args ?? []).some(arg => /electron-main\.cjs$/.test(arg))
    const env = options?.env ?? process.env
    if (!viaEntry && env.OXESPACE_E2E_NATIVE_DIALOGS !== '1') {
      await app.evaluate(({ dialog }, source) => { (0, eval)(`(${source})`)(dialog, {}) }, installNativeDialogStubs.toString()).catch(() => undefined)
    }
    return app
  }) as Launch
}
