// @vitest-environment node
import { mkdtempSync } from 'node:fs'
import { freemem, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, test } from 'vitest'
import { DaemonPtyClient } from '../../electron/main/services/terminal/daemon-pty'
import { daemonStarter, isPidAlive, waitFor } from '../helpers/rust-daemon-fixture'
import { removeTempDir } from '../helpers/removeTempDir'

// Isolates the RPC and native process tree. The separate Electron end-to-end
// suite owns browser exit, inherited pipes and automation deadlines.
const enabled = process.env.OXE_DAEMON_QUIT_CYCLES === '1'
test.runIf(enabled)('16 shells, fresh and reattached, ten alternating pairs', async () => {
  const binary = process.env.OXESPACE_RUST_PTY_DAEMON
  if (!binary) throw Error('Set OXESPACE_RUST_PTY_DAEMON to the release binary under test')
  const windows = process.platform === 'win32'
  for (let block = 0; block < 10; block++) {
    for (const restored of [block % 2 === 1, block % 2 === 0]) {
      const freeMiB = Math.floor(freemem() / 2 ** 20)
      expect(freeMiB).toBeGreaterThan(2048)
      const dir = mkdtempSync(join(tmpdir(), 'oxe-quit-'))
      const cleanups: Array<() => Promise<void> | void> = []
      try {
        const { child, client, endpoint, token } = await daemonStarter(binary, cleanups)(dir, 'quit')
        const sessions = []
        for (let n = 0; n < 16; n++) {
          sessions.push(await client.spawnSession({
            sessionId: 'shell-' + n, file: windows ? 'cmd.exe' : '/bin/sh',
            args: windows ? ['/d', '/q'] : [], cwd: dir, cols: 80, rows: 24
          }))
        }
        expect(new Set(sessions.map(session => session.pid)).size).toBe(16)
        let owner = client
        if (restored) {
          await client.detachClient('quit')
          owner = new DaemonPtyClient({ endpoint, token })
          cleanups.push(() => owner.detachClient())
          await owner.connect()
        }
        for (const session of sessions) {
          const { pty } = await owner.attachSession(session.sessionId)
          expect(pty.pid).toBe(session.pid)
          expect(pty.pid).toBeGreaterThan(1)
          expect(isPidAlive(pty.pid)).toBe(true)
        }
        const start = performance.now()
        let exited: { code: number | null; ms: number } | undefined
        child.once('exit', code => { exited = { code, ms: performance.now() - start } })
        const reply = await owner.shutdown()
        const shutdownMs = performance.now() - start
        const result = await waitFor(() => exited ?? null, 5000, 10)
        await waitFor(() => sessions.every(session => !isPidAlive(session.pid)), 5000, 10)
        const allGoneMs = performance.now() - start
        console.log('[daemon-cycle]', JSON.stringify({ block, restored, freeMiB, shutdownMs,
          exitMs: result.ms, code: result.code, terminated: reply.terminated, allGoneMs }))
        expect(reply.terminated).toBe(16)
        expect(result.code).toBe(0)
        expect.soft(shutdownMs).toBeLessThanOrEqual(800)
        expect.soft(result.ms).toBeLessThanOrEqual(2000)
        expect.soft(allGoneMs).toBeLessThanOrEqual(2000)
      } finally {
        for (const cleanup of cleanups.reverse()) await cleanup()
        removeTempDir(dir)
      }
      await delay(300)
    }
  }
}, 180_000)
