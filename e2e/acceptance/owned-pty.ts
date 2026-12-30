import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readJson } from '../../electron/main/services/private-json'
import { DaemonPtyClient } from '../../electron/main/services/terminal/daemon-pty'
import { daemonUserHash, defaultPtyDaemonEndpoint, PTY_DAEMON_PROTOCOL_VERSION } from '../../electron/main/services/terminal/pty-daemon-protocol'

const disposable = new Set<string>()
const active = new Set<string>()

export function disposableRoot(prefix: string): string {
  if (!/^[a-z0-9_-]+$/i.test(prefix)) throw Error('Invalid acceptance profile prefix')
  const root = mkdtempSync(join(tmpdir(), `oxe-acc-${prefix}-`))
  disposable.add(root)
  return root
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}

// The descriptor lives outside Electron's process tree. Do not start or reconnect
// a daemon, follow a foreign endpoint or terminate any process by PID.
async function shutdownProfile(userData: string): Promise<void> {
  const { endpoint, token, pid } = await readJson(join(userData, 'pty-daemon.json'))
  if (endpoint === undefined && token === undefined && pid === undefined) return
  if (endpoint !== defaultPtyDaemonEndpoint(daemonUserHash(userData), userData) ||
    typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 1 ||
    typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token)) throw Error('Invalid acceptance PTY descriptor')
  if (!alive(pid)) return
  const client = new DaemonPtyClient({ endpoint, token, connectTimeoutMs: 1000 })
  try {
    const hello = await client.connect()
    if (hello.pid !== pid || hello.protocolVersion !== PTY_DAEMON_PROTOCOL_VERSION) throw Error('Unexpected acceptance PTY identity')
    await client.shutdown(5000)
  } catch (error) {
    // Normal quit can race with the final handshake.
    if (alive(pid)) throw error
  } finally {
    await client.detachClient()
  }
  const deadline = Date.now() + 3000
  while (alive(pid)) {
    if (Date.now() >= deadline) throw Error('Acceptance PTY did not exit')
    await delay(25)
  }
}

// In a packaged test --user-data-dir points to the profile itself. Keep its
// descriptor until authenticated cleanup finishes, including after a failed
// observer. The test measures and asserts survivors before this fallback runs.
export async function withPackagedQuitProfile(run: (profile: string) => Promise<void>): Promise<void> {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-native-window-')))
  const failures: unknown[] = []
  try {
    await run(profile)
  } catch (error) {
    failures.push(error)
  }
  try {
    if (realpathSync.native(profile) !== profile) throw Error('Packaged quit profile changed')
    await shutdownProfile(profile)
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
  } catch (error) {
    if (failures.length) {
      throw new AggregateError([...failures, error], 'Window test and profile cleanup failed: ' + String(failures[0]), { cause: error })
    }
    throw error
  }
  if (failures.length) throw failures[0]
}

/** One lease per Electron launch. Late callbacks cannot shut down the next generation. */
export function claimProfile(root: string, db: string): () => Promise<void> {
  if (!disposable.has(root) || db !== join(root, 'oxespace.sqlite3')) throw Error('Unowned acceptance profile')
  if (active.has(root)) throw Error('Acceptance profile in use')
  active.add(root)
  let closing: Promise<void> | undefined
  return () => closing ??= shutdownProfile(join(root, 'user-data')).finally(() => { active.delete(root) })
}
