import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { once } from 'node:events'
import { createInterface } from 'node:readline'

interface Role { pid: number; type: string }

// Compare OS exit timestamps only. A missing handle, an incomplete set of
// shells, or reversed exit order cannot establish a positive tail duration.
export function exitSpans(times: Array<{ role: string; ms: number | null }>, jsExitMs?: number | null) {
  const last = (role: string) => {
    const values = times.filter(t => t.role === role).map(t => t.ms)
    return values.length && values.every((v): v is number => v !== null && Number.isSafeInteger(v) && v >= 0)
      ? Math.max(...values) : null
  }
  const delta = (start: number | null, end: number | null) =>
    start !== null && end !== null && end >= start ? end - start : null
  const lastShellMs = last('shell')
  const owner = last('PTY owner')
  const browser = last('Browser')
  return {
    ...(jsExitMs === undefined ? {} : {
      jsExitMs,
      jsToBrowserMs: delta(jsExitMs, browser),
      jsToUtilityMs: delta(jsExitMs, last('Utility')),
      jsToRendererMs: delta(jsExitMs, last('Renderer')),
      rendererToBrowserMs: delta(last('Renderer'), browser),
      jsToGpuMs: delta(jsExitMs, last('GPU')),
      gpuToBrowserMs: delta(last('GPU'), browser)
    }),
    lastShellMs,
    lastShellToOwnerMs: delta(lastShellMs, owner),
    ownerToBrowserMs: delta(owner, browser),
    browserToLauncherMs: delta(browser, last('launcher'))
  }
}

// Manual Windows diagnostics only. Capture handles before the quit timer.
// Start the bounded wait separately so a slow setup cannot exhaust it.
export function startQuitObserver() {
  const executable = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = join(process.cwd(), 'e2e', 'helpers', 'quit-exits.ps1')
  const observer = execFile(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script], {
    windowsHide: true, timeout: 190_000, maxBuffer: 8192
  })
  const lines = createInterface({ input: observer.stdout!, crlfDelay: Infinity })
  const output: string[] = []
  lines.on('line', line => output.push(line))
  const done = new Promise<boolean>(resolve => {
    observer.on('error', () => resolve(false))
    observer.on('close', code => resolve(code === 0))
    observer.stdin?.on('error', () => resolve(false))
  })
  return {
    dispose() {
      lines.close()
      if (observer.exitCode === null && !observer.killed) observer.kill()
    },
    begin() {
      observer.stdin!.end('quit\n')
    },
    async arm(roles: Role[]) {
      if (!roles.length || roles.length > 64 || roles.some(r => !Number.isSafeInteger(r.pid) || r.pid < 2)) {
        throw Error('Invalid set of quit observer processes')
      }
      const armed = once(lines, 'line', { signal: AbortSignal.timeout(5_000) })
      observer.stdin!.write(roles.map(r => r.pid).join(',') + '\n')
      if (!await Promise.race([armed.then(([line]) => line === 'armed'), done.then(() => false)])) {
        throw Error('Windows quit observer could not acquire the test processes')
      }
      return async (started: number) => {
        if (!await done) throw Error('Windows quit observer failed')
        const stamps = output.slice(1).map(value => /^\d+$/.test(value) ? Number(value) : NaN)
        if (stamps.length !== roles.length || !stamps.every(Number.isSafeInteger)) throw Error('Invalid Windows exit times')
        return roles.map(({ type }, i) => ({ role: type, ms: stamps[i] ? stamps[i] - started : null }))
      }
    }
  }
}
