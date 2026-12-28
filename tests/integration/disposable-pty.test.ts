// @vitest-environment node
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { claimProfile, disposableRoot, withPackagedQuitProfile } from '../../e2e/acceptance/owned-pty'
import { connectOrStartPtyDaemon, resolveRustDaemonExecutable } from '../../electron/main/services/terminal/daemon-pty'
import { isPidAlive, waitFor } from '../helpers/rust-daemon-fixture'

const roots: string[] = []
function profile() {
  const root = disposableRoot('cleanup')
  roots.push(root)
  const db = join(root, 'oxespace.sqlite3')
  const userDataPath = join(root, 'user-data')
  mkdirSync(userDataPath)
  return { root, db, userDataPath, descriptor: join(userDataPath, 'pty-daemon.json') }
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it('refuses unknown, redirected or overlapping leases and ignores duplicate releases', async () => {
  const { root, db } = profile()
  expect(() => claimProfile(process.cwd(), join(process.cwd(), 'oxespace.sqlite3'))).toThrow('Unowned')
  expect(() => claimProfile(root, join(root, 'other'))).toThrow('Unowned')
  const release = claimProfile(root, db)
  expect(() => claimProfile(root, db)).toThrow('in use')
  await release()
  const next = claimProfile(root, db)
  await release()
  expect(() => claimProfile(root, db)).toThrow('in use')
  await next()
})

it('refuses a descriptor for another profile before sending the handshake', async () => {
  const { root, db, descriptor } = profile()
  const release = claimProfile(root, db)
  writeFileSync(descriptor, JSON.stringify({ endpoint: 'foreign', pid: process.pid, token: 'a'.repeat(64) }))
  await expect(release()).rejects.toThrow('Invalid acceptance PTY descriptor')
})

it('keeps the original failure and descriptor if packaged cleanup cannot verify ownership', async () => {
  const primary = Error('window observer interrupted')
  let descriptor = ''
  const run = withPackagedQuitProfile(async root => {
    roots.push(root)
    descriptor = join(root, 'pty-daemon.json')
    writeFileSync(descriptor, JSON.stringify({ endpoint: 'foreign', pid: process.pid, token: 'a'.repeat(64) }))
    throw primary
  })
  await expect(run).rejects.toMatchObject({ errors: [primary, expect.objectContaining({ message: 'Invalid acceptance PTY descriptor' })] })
  expect(existsSync(descriptor)).toBe(true)
})

const rustExecutable = resolveRustDaemonExecutable()
it.skipIf(!rustExecutable && process.env.OXESPACE_REQUIRE_RUST_DAEMON !== '1')(
  'reclaims a detached packaged daemon on observer failure and preserves that failure',
  async () => {
    if (!rustExecutable) throw Error('Missing Rust PTY daemon')
    const primary = Error('window observer interrupted')
    let profile = ''
    const pids: number[] = []
    const run = withPackagedQuitProfile(async root => {
      profile = root
      const client = await connectOrStartPtyDaemon({ userDataPath: root, rustExecutable, entryPath: '' })
      try {
        pids.push(JSON.parse(readFileSync(join(root, 'pty-daemon.json'), 'utf8')).pid)
        const shell = await client.spawnSession({
          sessionId: 'interrupted', cwd: root, cols: 80, rows: 24,
          file: process.platform === 'win32' ? 'cmd.exe' : '/bin/sh',
          args: process.platform === 'win32' ? ['/d'] : ['-i']
        })
        pids.push(shell.pid)
      } finally {
        await client.detachClient()
      }
      expect(pids.every(isPidAlive)).toBe(true)
      throw primary
    })
    await expect(run).rejects.toBe(primary)
    expect(pids).toHaveLength(2)
    await waitFor(() => pids.every(pid => !isPidAlive(pid)), 5000)
    expect(existsSync(profile)).toBe(false)
  }, 30_000)

it.skipIf(!rustExecutable && process.env.OXESPACE_REQUIRE_RUST_DAEMON !== '1')(
  'reclaims detached shells and daemon after a client disappears, without targeting the next generation',
  async () => {
    if (!rustExecutable) throw Error('Missing Rust PTY daemon')
    const { root, db, userDataPath, descriptor } = profile()
    const count = process.env.OXE_BENCH_QUIT_16 === '1' ? 16 : 1
    const cycles = process.env.OXE_PTY_CYCLES === '10' ? 10 : 2
    let prior: (() => Promise<void>) | undefined
    for (let cycle = 0; cycle < cycles; cycle++) {
      const release = claimProfile(root, db)
      const client = await connectOrStartPtyDaemon({ userDataPath, rustExecutable, entryPath: '' })
      try {
        const daemon = JSON.parse(readFileSync(descriptor, 'utf8')) as { pid: number }
        await prior?.()
        expect(isPidAlive(daemon.pid)).toBe(true)
        const sessions = await Promise.all(Array.from({ length: count }, (_, i) => client.spawnSession({
          sessionId: `test-${cycle}-${i}`, cwd: root, cols: 80, rows: 24,
          file: process.platform === 'win32' ? 'cmd.exe' : '/bin/sh',
          args: process.platform === 'win32' ? ['/d'] : ['-i']
        })))
        expect(sessions.every(s => s.alive && s.pid > 1 && isPidAlive(s.pid))).toBe(true)
        if (process.env.OXE_VERIFY_PRIVATE_MEMORY === '1' && process.platform === 'win32') {
          const report = await client.getResourceUsage(sessions.map(session => session.pid))
          for (const { pid } of [...sessions, daemon]) {
            const sample = report.samples?.find(row => row.pid === pid)
            expect(sample?.privateCommitBytes).toBeGreaterThan(0)
            expect(sample?.privateResidentBytes).toBeGreaterThan(0)
          }
        }
        await client.detachClient()
        expect(isPidAlive(daemon.pid)).toBe(true)
        await Promise.all([release(), release()])
        expect(isPidAlive(daemon.pid)).toBe(false)
        await waitFor(() => sessions.every(s => !isPidAlive(s.pid)), 5000)
        prior = release
      } finally {
        await client.detachClient()
        await release()
      }
    }
  }, 180_000)
