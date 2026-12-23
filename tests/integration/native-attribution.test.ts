// @vitest-environment node
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { daemonStarter, isPidAlive } from '../helpers/rust-daemon-fixture'
import { NODE_EXECUTABLE } from '../helpers/node-child'
import { readPaneBranch } from '../../electron/main/services/terminal/pane-branch'
import { GitService } from '../../electron/main/services/git.service'
import { resolveRustDaemonExecutable, setActivePtyDaemonClient } from '../../electron/main/services/terminal/daemon-pty'

const rustBin = resolveRustDaemonExecutable()
const requireRustDaemon = process.env.OXESPACE_REQUIRE_RUST_DAEMON === '1'

describe.skipIf(!rustBin && !requireRustDaemon)('native discovery and resource attribution', () => {
  if (requireRustDaemon && !rustBin) {
    it('requires compiled oxe-pty-daemon binary in CI', () => {
      throw new Error('oxe-pty-daemon binary missing in CI (run `npm run build:rust-daemon` before running integration tests)')
    })
    return
  }
  const cleanups: Array<() => Promise<void> | void> = []

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      try { await fn() } catch { /* ignore */ }
    }
  })

  const startRustDaemon = daemonStarter(rustBin!, cleanups)

  it('rebuilds the monitor scope on every request without duplicate PIDs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-scope-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const { client } = await startRustDaemon(dir, 'scope')
    try {
      const expanded = await client.getResourceUsage([process.pid, process.pid])
      const pids = expanded.samples?.map(sample => sample.pid)
      expect(pids).toEqual(expect.arrayContaining([process.pid, expanded.daemonPid]))
      expect(new Set(pids).size).toBe(pids?.length)
      // The runner is an ancestor of the daemon, outside the explicit empty scope.
      const scoped = await client.getResourceUsage([])
      const rows = new Map(scoped.samples?.map(s => [s.pid, s]))
      expect(rows.has(scoped.daemonPid)).toBe(true)
      expect(rows.has(process.pid)).toBe(false)
      // A daemon can have OS children, e.g. a console host on Windows.
      for (const row of rows.values()) {
        let pid = row.pid
        const visited = new Set<number>()
        while (pid !== scoped.daemonPid && !visited.has(pid)) {
          visited.add(pid)
          pid = rows.get(pid)?.ppid ?? 0
        }
        expect(pid).toBe(scoped.daemonPid)
      }
      expect(scoped.totalProcesses).toBe(expanded.totalProcesses)
      const full = await client.getResourceUsage()
      expect(full.samples?.some(s => s.pid === process.pid)).toBe(true)
    } finally {
      await client.shutdown()
    }
  }, 15_000)

  it('honors the Git discovery ceiling in the workspace and terminal with an active daemon', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-ceiling-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const outer = join(dir, 'parent')
    const ceiling = join(outer, 'boundary')
    const child = join(ceiling, 'folder')
    mkdirSync(child, { recursive: true })
    execFileSync('git', ['init', '-q', '-b', 'outer'], { cwd: outer })
    const { client } = await startRustDaemon(dir, 'ceiling')
    const saved = process.env.GIT_CEILING_DIRECTORIES
    setActivePtyDaemonClient(client)
    try {
      const service = new GitService()
      process.env.GIT_CEILING_DIRECTORIES = ceiling
      expect((await service.getBranch(child)).branch).toBeNull()
      expect(await readPaneBranch(child)).toBeNull()
      execFileSync('git', ['init', '-q', '-b', 'inner'], { cwd: child })
      expect((await service.getBranch(child)).branch).toBe('inner')
      expect(await readPaneBranch(child)).toBe('inner')
    } finally {
      if (saved === undefined) delete process.env.GIT_CEILING_DIRECTORIES
      else process.env.GIT_CEILING_DIRECTORIES = saved
      setActivePtyDaemonClient(null)
      await client.shutdown()
    }
  })

  it.runIf(process.platform === 'win32' && process.env.OXE_BENCH_RESOURCE_CHURN === '1')(
    'keeps private counters during short lived process churn', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'oxe-churn-'))
      cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
      const { client } = await startRustDaemon(dir, 'churn', 90_000)
      const groupId = 'agent:churn'
      const done = join(dir, 'done')
      const script = [
        "const { execFileSync } = require('node:child_process')",
        "process.stdin.once('data', () => {",
        "for (let i = 0; i < 60; i++) execFileSync(process.env.ComSpec, ['/d', '/c', 'exit 0'], { windowsHide: true })",
        "require('node:fs').writeFileSync('done', 'ok')",
        "setInterval(() => {}, 1000) })"
      ].join('\n')
      const parent = spawn(NODE_EXECUTABLE, ['-e', script], {
        windowsHide: true, cwd: dir, stdio: ['pipe', 'ignore', 'ignore']
      })
      cleanups.push(() => { if (parent.exitCode == null && !parent.killed) parent.kill() })
      const pid = parent.pid!
      expect(pid).toBeGreaterThan(1)
      await client.trackProcess({ groupId, pid, kind: 'agent', label: 'churn' })
      let frames = 0
      let incomplete = 0
      let older = 0
      const deadline = Date.now() + 45_000
      parent.stdin.write('start\n')
      while (!existsSync(done) && Date.now() < deadline && parent.exitCode === null) {
        const usage = await client.getResourceUsage([pid])
        const members = usage.groups.find(g => g.groupId === groupId)?.pids ?? []
        const rows = (usage.samples ?? []).filter(row => members.includes(row.pid))
        const root = rows.find(row => row.pid === pid)
        expect(root?.started).toBeGreaterThan(0)
        expect(rows.length).toBe(members.length)
        const missing = rows.filter(row => row.privateResidentBytes == null || row.privateCommitBytes == null)
        if (missing.length) {
          incomplete++
          console.log('missing counter', JSON.stringify(missing.map(row => ({
            started: row.started, parent: row.ppid === pid, live: isPidAlive(row.pid),
            commit: row.privateCommitBytes != null, resident: row.privateResidentBytes != null
          }))))
        }
        if (rows.some(row => row.ppid === pid && row.started < root!.started)) older++
        frames++
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      console.log('resource churn', JSON.stringify({ frames, incomplete, older }))
      expect(existsSync(done)).toBe(true)
      expect(frames).toBeGreaterThan(0)
      expect(older).toBe(0)
      expect(incomplete).toBe(0)
      await client.shutdown()
    }, 90_000)
})
