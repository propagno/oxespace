import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { preparePerfProfile, syntheticPerfEnv } from './perf-profile'

// A Playwright inspection copy prepares the fixture. The actual close uses
// the unmodified package and Windows' normal close request, without a debugger.
export async function nativeWindowClose(executable: string, profile: string) {
  const exe = realpathSync.native(executable)
  const db = join(profile, 'oxespace.sqlite3')
  const env = syntheticPerfEnv({
    ...process.env, OXESPACE_DB_PATH: db, OXESPACE_DISABLE_SINGLE_INSTANCE: '1',
    OXESPACE_DISABLE_AUTO_UPDATE: '1', OXESPACE_UPDATE_FEED_URL: 'http://127.0.0.1:1/', OXESPACE_QUIT_TRACE: '1'
  })
  const child = spawn(exe, ['--user-data-dir=' + preparePerfProfile(db)], { env, stdio: ['ignore', 'pipe', 'ignore'] })
  const exited = new Promise<void>(resolve => child.once('close', () => resolve()))
  let confirmed = false
  let tail = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    const text = tail + chunk
    if (text.includes('[quit] {"phase":"daemon-reply"')) confirmed = true
    tail = text.slice(-40)
  })
  try {
    await once(child, 'spawn')
    const shell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script = join(process.cwd(), 'e2e', 'helpers', 'quit-window.ps1')
    const { stdout } = await promisify(execFile)(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script], {
      windowsHide: true, timeout: 90_000, maxBuffer: 8192,
      env: { ...env, OXE_CLOSE_CHILD: String(child.pid), OXE_CLOSE_EXE: exe, OXE_CLOSE_PROFILE: profile }
    })
    await exited
    if (!/^\d+ \d+ \d+$/.test(stdout.trim())) throw Error('Invalid Windows exit observation')
    const [elapsedMs, alive, left] = stdout.trim().split(' ').map(Number)
    return { elapsedMs, alive, left, confirmed, code: child.exitCode }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
}
