import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DaemonPtyClient } from '../../electron/main/services/terminal/daemon-pty'
import { generateDaemonToken } from '../../electron/main/services/terminal/pty-daemon-protocol'

function makeEndpoint(dir: string, tag: string): string {
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\oxespace-rust-pty-${tag}-${randomUUID()}`
    : join(dir, `oxespace-rust-pty-${tag}.sock`)
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    return false
  }
}

export async function waitFor<T>(fn: () => Promise<T | null | false> | T | null | false, timeoutMs = 5_000, stepMs = 50): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const val = await fn()
    if (val) return val
    await new Promise(r => setTimeout(r, stepMs))
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`)
}

export function daemonStarter(rustBin: string, cleanups: Array<() => Promise<void> | void>) {
  return async function startRustDaemon(dir: string, tag: string, idleMs = 60_000) {
    const endpoint = makeEndpoint(dir, tag)
    const token = generateDaemonToken()
    const child = spawn(rustBin, [], {
      stdio: 'ignore',
      windowsHide: true,
      env: {
        ...process.env,
        OXESPACE_PTY_DAEMON_ENDPOINT: endpoint,
        OXESPACE_PTY_DAEMON_TOKEN: token,
        OXESPACE_PTY_DAEMON_IDLE_MS: String(idleMs)
      }
    })
    cleanups.push(() => { try { child.kill() } catch { /* already gone */ } })

    const client = await waitFor(async () => {
      try {
        const c = new DaemonPtyClient({ endpoint, token, connectTimeoutMs: 500 })
        await c.connect()
        return c
      } catch {
        return null
      }
    }, 5_000, 80)
    cleanups.push(() => client.detachClient())
    return { endpoint, token, child, client }
  }
}
