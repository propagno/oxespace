import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { exitSpans } from './quit-exits'
import { processEnd } from './pty-host'
import { daemonQuit, daemonTiming, quitLines, type DaemonQuit } from './quit-lines'
import { preparePerfProfile, syntheticPerfEnv } from './perf-profile'

// Only durations and fixed roles leave the observer. Never include raw process details.
export function parseWindowExit(stdout: string, exitEpoch?: number) {
  const { elapsedMs, alive, left, times, clockGapMs, epochMs, wallMs, timedOut } = JSON.parse(stdout)
  const valid = (value: number) => Number.isSafeInteger(value) && value >= 0
  const roles = ['Browser', 'PTY owner', 'shell', 'GPU', 'Renderer', 'Utility']
  if (![elapsedMs, alive, left].every(valid) || !Array.isArray(times) || times.length > 64 ||
      (timedOut !== undefined && typeof timedOut !== 'boolean') ||
      (clockGapMs !== undefined && !valid(clockGapMs)) ||
      !times.every(t => t && roles.includes(t.role) && (t.ms === null || valid(t.ms)))) {
    throw Error('Invalid Windows exit observation')
  }
  // Use the OS clock at both ends. The stopwatch deadline also includes
  // the time Windows takes to schedule the waiting observer after exit.
  const browsers = times.filter(t => t.role === 'Browser')
  const browser = browsers.length === 1 ? browsers[0].ms : null
  const browserToObservationMs = valid(browser) && valid(wallMs) && wallMs >= browser &&
    clockGapMs < 25 && Math.abs(wallMs - elapsedMs) === clockGapMs ? wallMs - browser : null
  const samples = times.map(({ role, ms, cpuMs }) => ({
    role, ms: clockGapMs >= 25 ? null : ms, ...(valid(cpuMs) ? { cpuMs } : {})
  }))
  // Only correlate a JS exit captured by this child with a trusted OS
  // interval. Never fall back to the time the pipe happened to deliver it.
  const offset = exitEpoch !== undefined && valid(exitEpoch) && valid(epochMs) &&
    valid(clockGapMs) && clockGapMs < 25 ? exitEpoch - epochMs : null
  const jsExitMs = offset !== null && offset >= 0 && offset <= elapsedMs ? offset : null
  return { elapsedMs, alive, left, timedOut: timedOut === true, ...(clockGapMs === undefined ? {} : { clockGapMs }),
    browserToObservationMs, times: samples, ...exitSpans(samples, jsExitMs) }
}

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
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
  const trace: { state: DaemonQuit } = { state: 'unobserved' }
  const timing = daemonTiming()
  child.stdout.on('data', quitLines(line => {
    trace.state = daemonQuit(trace.state, line)
    timing.observe(line)
  }))
  try {
    await once(child, 'spawn')
    const shell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script = join(process.cwd(), 'e2e', 'helpers', 'quit-window.ps1')
    const { stdout } = await promisify(execFile)(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script], {
      windowsHide: true, timeout: 90_000, maxBuffer: 8192,
      env: { ...env, OXE_CLOSE_CHILD: String(child.pid), OXE_CLOSE_EXE: exe, OXE_CLOSE_PROFILE: profile }
    })
    const observation = () => ({
      ...parseWindowExit(stdout, timing.exitEpoch()), lastPhase: timing.lastPhase(),
      confirmed: trace.state === 'confirmed', daemon: trace.state,
      ...timing.result(), internal: timing.windowSpans(), code: child.exitCode
    })
    // Preserve the observation before reclaiming this fixture. The deadline
    // failed even if the application happens to exit during pipe cleanup.
    const atDeadline = observation()
    if (atDeadline.timedOut) {
      console.error('[native-close] process timeout', JSON.stringify(atDeadline))
      throw Error('Package did not exit within 20000 ms')
    }
    // An inherited pipe can outlive the process. Do not wait for the whole
    // Playwright timeout and lose the opportunity to reclaim detached PTYs.
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([closed, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('Windows package stdio did not close')), 3_000)
      })])
    } catch (error) {
      // Keep the independent OS evidence even if the pipe never drains.
      console.error('[native-close] stdio timeout', JSON.stringify(observation()))
      throw error
    } finally {
      clearTimeout(timer)
    }
    return observation()
  } catch (error) {
    const running = child.pid !== undefined && child.exitCode === null && child.signalCode === null
    console.error('[native-close] observer failed', {
      running, daemon: trace.state, lastPhase: timing.lastPhase(),
      ...timing.result(), internal: timing.windowSpans(), code: child.exitCode
    })
    if (running) {
      child.kill()
      if ((await processEnd(child, 5000)).hung) {
        throw new AggregateError([error], 'Windows package still alive after observer failure: ' + String(error), { cause: error })
      }
    }
    throw error
  } finally {
    child.stdout.destroy()
  }
}
