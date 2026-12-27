// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { resolveRustDaemonExecutable } from '../../electron/main/services/terminal/daemon-pty'
import { NODE_EXECUTABLE } from '../helpers/node-child'
import { daemonStarter, isPidAlive, waitFor } from '../helpers/rust-daemon-fixture'

const binary = resolveRustDaemonExecutable()
it.skipIf(!binary && process.env.OXESPACE_REQUIRE_RUST_DAEMON !== '1')(
  'reclaims a running PTY after daemon loss and accepts a fresh session without replay', async () => {
    if (!binary) throw Error('Missing required Rust daemon')
    const dir = mkdtempSync(join(tmpdir(), 'oxe-loss-'))
    const cleanups: Array<() => Promise<void> | void> = []
    const start = daemonStarter(binary, cleanups)
    const options = {
      sessionId: 'probe', file: NODE_EXECUTABLE, cwd: dir, cols: 80, rows: 24,
      args: ['-e', "console.log('ready');setTimeout(() => process.exit(0), 20000)"]
    }
    try {
      const { client, child } = await start(dir, 'loss')
      const before = await client.spawnSession(options)
      const { pty, ringTail } = await client.attachSession(options.sessionId)
      let output = ringTail
      pty.onData(data => { output += data })
      await waitFor(() => output.includes('ready'))
      expect(before.pid).toBeGreaterThan(1)
      expect(isPidAlive(before.pid)).toBe(true)
      // Only terminate the child we spawned. The PTY has its own bounded lifetime.
      expect(child.kill('SIGKILL')).toBe(true)
      await waitFor(() => !client.connected && !isPidAlive(before.pid))
      const { client: fresh } = await start(dir, 'fresh')
      expect(await fresh.listSessions()).toEqual([])
      const after = await fresh.spawnSession(options)
      expect(after.alive).toBe(true)
      expect((await fresh.shutdown()).terminated).toBe(1)
      await waitFor(() => !isPidAlive(after.pid))
    } finally {
      for (const cleanup of cleanups.reverse()) await Promise.resolve().then(cleanup).catch(() => undefined)
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    }
  }, 30_000
)
