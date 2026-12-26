// @vitest-environment node
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { daemonStarter, isPidAlive, waitFor } from '../helpers/rust-daemon-fixture'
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
    vi.unstubAllEnvs()
    for (const fn of cleanups.splice(0).reverse()) {
      try { await fn() } catch { /* ignore */ }
    }
  })

  const startRustDaemon = daemonStarter(rustBin!, cleanups)

  it.runIf(process.platform === 'win32' && process.env.OXE_BENCH_JOB_HANDLES === '1')(
    'measures handles after repeated short lived agent groups', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'oxe-handles-'))
      cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
      const { client, child } = await startRustDaemon(dir, 'handles')
      const handles = () => Number(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive',
        '-Command', `(Get-Process -Id ${child.pid} -ErrorAction Stop).HandleCount`], { windowsHide: true }))
      const counts: number[] = []
      for (let batch = 0; batch <= 3; batch++) {
        for (let n = 0; n < (batch ? 12 : 2); n++) {
          const agent = spawn(NODE_EXECUTABLE, ['-e', 'process.stdin.resume()'], { windowsHide: true })
          const exited = new Promise(resolve => agent.once('exit', resolve))
          try {
            await client.trackProcess({ groupId: `agent:${batch}:${n}`, pid: agent.pid!, kind: 'agent', label: 'probe' })
          } finally {
            agent.stdin.end()
            await exited
          }
        }
        const usage = await client.getResourceUsage([process.pid])
        expect(usage.groups.filter(g => g.kind === 'agent')).toHaveLength(0)
        counts.push(handles())
      }
      console.log('[job-handles]', JSON.stringify(counts))
      expect(counts[0]).toBeGreaterThan(0)
      expect(counts[3] - counts[0]).toBeLessThan(12)
    }, 60_000
  )

  it.runIf(process.platform === 'win32' && process.env.OXE_BENCH_JOB_HANDLES === '1')(
    'keeps a tracked job while a descendant outlives its agent', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'oxe-descendant-'))
      cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
      const { client } = await startRustDaemon(dir, 'descendant')
      const agent = spawn(NODE_EXECUTABLE, ['-e', `
        process.stdin.once('data', () => {
          const child = require('node:child_process').spawn(process.argv[1],
            ['-e', 'setTimeout(() => {}, 4000)'], { detached: true, windowsHide: true, stdio: 'ignore' })
          console.log(child.pid)
          child.unref()
        })
      `, NODE_EXECUTABLE], { windowsHide: true })
      let result = ''
      agent.stdout.on('data', chunk => { result += chunk })
      const closed = new Promise(resolve => agent.once('close', resolve))
      const groupId = 'agent:survivor'
      try {
        await client.trackProcess({ groupId, pid: agent.pid!, kind: 'agent', label: 'probe' })
        agent.stdin.write('start')
      } finally {
        agent.stdin.end()
        await closed
      }
      const pid = Number(result.trim())
      expect(pid).toBeGreaterThan(1)
      for (let i = 0; i < 2; i++) {
        expect(isPidAlive(pid)).toBe(true)
        const usage = await client.getResourceUsage([])
        expect(usage.groups.find(g => g.groupId === groupId)?.pids).toContain(pid)
        expect(isPidAlive(pid)).toBe(true)
      }
      await waitFor(() => !isPidAlive(pid), 8000)
      expect((await client.getResourceUsage([])).groups.some(g => g.groupId === groupId)).toBe(false)
    }, 15_000
  )

  it.runIf(process.env.OXE_BENCH_RESOURCE_COLD === '1').each([1, 2, 3, 4, 5])(
    'isolates daemon readiness from scoped cold and warm resource requests (%i)', async round => {
      const dir = mkdtempSync(join(tmpdir(), 'oxe-cold-'))
      cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
      const start = performance.now()
      const { client } = await startRustDaemon(dir, 'cold')
      const readyMs = performance.now() - start
      const requests: number[] = []
      for (let i = 0; i < 7; i++) {
        const before = performance.now()
        const usage = await client.getResourceUsage([process.pid])
        requests.push(performance.now() - before)
        const pids = new Set(usage.samples?.map(s => s.pid))
        expect(pids.has(process.pid)).toBe(true)
        expect(pids.has(usage.daemonPid)).toBe(true)
        if (i < 6) await new Promise(resolve => setTimeout(resolve, 250))
      }
      const [coldMs, ...warmMs] = requests
      console.log('[resource-cold]', JSON.stringify({ round, readyMs, coldMs, warmMs }))
    }, 30_000
  )

  it.each(['0', '1'])('limits MCP hints to requested tracked agent trees (roles=%s)', async enabled => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-roles-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
    vi.stubEnv('OXESPACE_AGENT_ROLES', enabled)
    const { client } = await startRustDaemon(dir, 'roles')
    const folder = join(dir, 'bin')
    mkdirSync(folder)
    const entry = join(folder, 'oxespace-mcp.cjs')
    writeFileSync(entry, 'setTimeout(() => {}, 30000)')
    const child = spawn(NODE_EXECUTABLE, [entry, 'private-marker'], { windowsHide: true, stdio: 'ignore' })
    cleanups.push(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill()
      if (child.pid) await waitFor(() => !isPidAlive(child.pid!))
    })
    const pid = child.pid!
    expect(pid).toBeGreaterThan(1)
    const untracked = await client.getResourceUsage([pid])
    expect(untracked.samples?.find(s => s.pid === pid)).toBeDefined()
    expect(untracked.samples?.some(s => s.agentRole)).toBe(false)
    await client.trackProcess({ groupId: 'agent:roles', kind: 'agent', label: 'fixture', pid })
    const empty = await client.getResourceUsage([])
    expect(empty.samples?.some(s => s.agentRole)).toBe(false)
    const scoped = await client.getResourceUsage([pid])
    const row = scoped.samples?.find(s => s.pid === pid)
    expect(row).toBeDefined()
    expect(row?.agentRole).toBe(enabled === '1' ? 'mcpOxeSpace' : undefined)
    // Windows can attach a console host to this Node process. Every hint
    // must stay within the tracked group, including its real descendants.
    const group = scoped.groups.find(g => g.groupId === 'agent:roles')!
    const tagged = scoped.samples!.filter(s => s.agentRole !== undefined)
    expect(new Set(tagged.map(s => s.pid))).toEqual(new Set(enabled === '1' ? group.pids : []))
    expect(tagged.some(s => s.pid === scoped.daemonPid)).toBe(false)
    for (const member of tagged) {
      if (member.pid !== pid) expect(group.pids).toContain(member.ppid)
    }
    expect(JSON.stringify(scoped)).not.toMatch(/private-marker|oxespace-mcp\.cjs|oxe-roles-/)
    if (process.env.OXE_BENCH_AGENT_ROLES === '1') {
      // Wait out the ambiguous birth second, then prime the steady-state read.
      await new Promise(resolve => setTimeout(resolve, 1100))
      await client.getResourceUsage([pid])
      const elapsedMs: number[] = []
      for (let i = 0; i < 12; i++) {
        const before = performance.now()
        const result = await client.getResourceUsage([pid])
        elapsedMs.push(Number((performance.now() - before).toFixed(2)))
        const sample = result.samples?.find(s => s.pid === pid)
        expect(sample?.started).toBe(row!.started)
        expect(sample?.agentRole).toBe(row!.agentRole)
      }
      console.log('[agent-roles]', JSON.stringify({ enabled, elapsedMs, roles: tagged.map(s => s.agentRole) }))
    }
  }, 20_000)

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
