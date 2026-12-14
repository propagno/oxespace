// @vitest-environment node
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sendRawAndWaitForClose } from '../helpers/daemon-socket'
import { NODE_EXECUTABLE } from '../helpers/node-child'
import { measureParallelEcho } from '../helpers/parallel-pty-echo'
import { checkChatWaves } from '../helpers/chat-waves'
import { buildDiffSummaryFilesFromRaw, GitService } from '../../electron/main/services/git.service'
import type { PtyDaemonWorktreeDiffSummaryResult } from '../../electron/main/services/terminal/pty-daemon-protocol'
import { DaemonPtyClient, resolveRustDaemonExecutable, setActivePtyDaemonClient } from '../../electron/main/services/terminal/daemon-pty'
import { DaemonPaneScreen } from '../../electron/main/services/agent-state/screen'
import {
  PTY_DAEMON_PROTOCOL_VERSION,
  generateDaemonToken
} from '../../electron/main/services/terminal/pty-daemon-protocol'

function makeEndpoint(dir: string, tag: string): string {
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\oxespace-rust-pty-${tag}-${randomUUID()}`
    : join(dir, `oxespace-rust-pty-${tag}.sock`)
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitFor<T>(fn: () => Promise<T | null | false> | T | null | false, timeoutMs = 5_000, stepMs = 50): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const val = await fn()
    if (val) return val
    await new Promise(r => setTimeout(r, stepMs))
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`)
}

const rustBin = resolveRustDaemonExecutable()
const requireRustDaemon = process.env.OXESPACE_REQUIRE_RUST_DAEMON === '1'

describe.skipIf(!rustBin && !requireRustDaemon)('oxe-pty-daemon (Rust) — end-to-end contract, VT readScreen, Job Objects & resource metrics', () => {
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

  async function startRustDaemon(dir: string, tag: string, idleMs = 60_000) {
    const endpoint = makeEndpoint(dir, tag)
    const token = generateDaemonToken()
    const child = spawn(rustBin!, [], {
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

  it.each(['unstaged', 'staged-only', 'mixed', 'rename'])('worktreeDiffSummary matches Git HEAD or explicitly declines %s changes', async scenario => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-git-summary-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const repo = join(dir, 'repo')
    mkdirSync(repo)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
    git('init', '-q', '-b', 'main')
    git('config', 'core.autocrlf', 'false')
    writeFileSync(join(repo, 'base.txt'), 'first\nsecond\n')
    git('add', 'base.txt')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'base')

    if (scenario === 'staged-only' || scenario === 'mixed') {
      writeFileSync(join(repo, 'staged.txt'), 'staged\n')
      git('add', 'staged.txt')
    }
    if (scenario === 'unstaged' || scenario === 'mixed') {
      writeFileSync(join(repo, 'base.txt'), 'first\nreplacement\nthird\n')
    }
    if (scenario === 'rename') git('mv', 'base.txt', 'renamed file.txt')

    const expected = buildDiffSummaryFilesFromRaw(git('diff', '-M', '-z', '--raw', '--numstat', 'HEAD', '--'))
    expect(expected).toHaveLength(scenario === 'mixed' ? 2 : 1)
    if (scenario === 'rename') expect(expected[0]).toMatchObject({ status: 'R', oldPath: 'base.txt' })
    const additions = expected.reduce((total, file) => total + file.additions, 0)
    const deletions = expected.reduce((total, file) => total + file.deletions, 0)
    const { client } = await startRustDaemon(dir, 'summary')
    const legacy = process.env.OXESPACE_TEST_LEGACY_DAEMON === '1'
    expect(client.supportsCheckedWorktreeDiff).toBe(!legacy)
    setActivePtyDaemonClient(client)
    try {
      const result = await new GitService().getDiffSummary(repo, 'HEAD', true)
      expect(result.error).toBeUndefined()
      expect(result.files).toEqual(expected)
      expect(result.additions).toBe(additions)
      expect(result.deletions).toBe(deletions)
    } finally {
      setActivePtyDaemonClient(null)
    }

    // Older binaries can silently omit staged paths. Only verify the service fallback above.
    if (legacy) return
    let summary: PtyDaemonWorktreeDiffSummaryResult
    try {
      summary = await client.requestRpc<PtyDaemonWorktreeDiffSummaryResult>({ type: 'worktreeDiffSummary', root: repo }, 10_000)
    } catch (error) {
      if (scenario === 'unstaged') throw error
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toMatch(/^worktree_diff_unsupported: .+/)
      return
    }
    expect(summary.files).toEqual(expected)
    expect(summary.additions).toBe(additions)
    expect(summary.deletions).toBe(deletions)
  }, 30_000)

  it.runIf(process.env.OXE_BENCH_PTY_WIDTH === '1')('counts numbered output across PTY widths before Electron IPC', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-width-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const { client } = await startRustDaemon(dir, 'width')
    const script = join(dir, 'stream.cjs')
    writeFileSync(script, String.raw`
      process.stdin.once('data', () => {
        let n = 0
        const timer = setInterval(() => {
          let chunk = ''
          for (let i = 0; i < 500; i++, n++) {
            chunk += '\x1b[3' + (n % 7 + 1) + 'mL01' + String(n).padStart(6, '0') + 'load '.repeat(16) + '\x1b[0m\r\n'
          }
          process.stdout.write(chunk)
          if (n === 10000) {
            clearInterval(timer)
            process.stdout.write('WIDTH_DONE\r\n')
          }
        }, 50)
      })
      process.stdout.write('WIDTH_READY\r\n')
      setInterval(() => {}, 1000)
    `)
    for (const cols of [24, 36, 44, 60, 80, 120]) {
      const sessionId = 'width-' + cols
      await client.spawnSession({ sessionId, file: NODE_EXECUTABLE, args: [script], cwd: dir, cols, rows: 12 })
      const { pty, ringTail } = await client.attachSession(sessionId)
      let output = ringTail
      const listener = pty.onData(chunk => { output += chunk })
      try {
        await waitFor(() => output.includes('WIDTH_READY'))
        output = ''
        await client.write(sessionId, 'go\r')
        await waitFor(() => output.includes('WIDTH_DONE'), 20_000)
        const records = [...output.matchAll(/L01(\d{6})/g)].map(match => Number(match[1]))
        console.log({ cols, characters: output.length, records: records.length, unique: new Set(records).size })
        expect(records).toHaveLength(10_000)
        expect(records.every((record, index) => record === index)).toBe(true)
      } finally {
        listener.dispose()
        await client.killSession(sessionId)
      }
    }
    await client.shutdown()
  }, 180_000)

  it.runIf(process.env.OXE_CHAT_CONTRACT === '1')('checks chat waves on the native daemon', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-chat-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const { client } = await startRustDaemon(dir, 'chat', 180_000)
    try { await checkChatWaves(client) } finally { await client.shutdown() }
  }, 180_000)

  it.runIf(process.env.OXE_BENCH_PARALLEL_PTY === '1')('measures simultaneous echo on eight PTYs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-parallel-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const { client } = await startRustDaemon(dir, 'parallel')
    try {
      console.log('Parallel PTY echo', await measureParallelEcho(client, dir))
    } finally {
      await client.shutdown()
    }
  }, 90_000)

  it.runIf(process.env.OXE_BENCH_PTY_ROOT)('measures PTY echo while a worktree summary is running', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-echo-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const { client } = await startRustDaemon(dir, 'echo')
    const sessionId = 'echo'
    const code = "process.stdin.setRawMode(true);process.stdin.on('data',d=>process.stdout.write('ack'+d+'!'));console.log('ready')"
    await client.spawnSession({ sessionId, file: NODE_EXECUTABLE, args: ['-e', code], cwd: dir, cols: 120, rows: 24 })
    const { pty, ringTail } = await client.attachSession(sessionId)
    let output = ringTail
    let received = 0
    let marker = ''
    const listener = pty.onData(chunk => {
      output += chunk
      if (marker && !received && output.includes(marker)) received = performance.now()
    })
    cleanups.push(() => listener.dispose())
    await waitFor(() => output.includes('ready'), 5000, 5)
    const samples: number[] = []
    for (let i = 0; i < 92; i++) {
      const key = String.fromCharCode(33 + i)
      output = ''
      marker = 'ack' + key + '!'
      received = 0
      const start = performance.now()
      const summary = client.requestRpc<PtyDaemonWorktreeDiffSummaryResult>(
        { type: 'worktreeDiffSummary', root: process.env.OXE_BENCH_PTY_ROOT! }, 10_000)
      const [result] = await Promise.all([summary, client.write(sessionId, key), waitFor(() => received, 5000, 2)])
      expect(result.files).toHaveLength(40)
      if (i >= 2) samples.push(received - start)
    }
    await client.shutdown()
    samples.sort((a, b) => a - b)
    console.log('PTY echo', { p50: samples[44], p95: samples[85], max: samples[89] })
  }, 180_000)

  it('shuts down every live shell even when several PTY masters must close together', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-shutdown-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const { client } = await startRustDaemon(dir, 'shutdown')
    const sessions = await Promise.all(Array.from({ length: 4 }, (_, index) => client.spawnSession({
      sessionId: 'quit-' + index, file: NODE_EXECUTABLE, cwd: dir, cols: 80, rows: 24,
      args: ['-e', 'setInterval(() => {}, 1000)']
    })))
    expect(sessions.every(session => session.pid > 1 && session.alive)).toBe(true)
    expect((await client.shutdown()).terminated).toBe(sessions.length)
    await waitFor(async () => sessions.every(session => !isPidAlive(session.pid)))
  }, 30000)

  it('resubscribes after a lost pipe without restarting the PTY or replaying input', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-rebind-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const { endpoint, token, client } = await startRustDaemon(dir, 'rebind')
    const pane = new DaemonPtyClient({ endpoint, token, reconnect: async () => { throw Error('unexpected launch') } })
    cleanups.push(() => pane.detachClient())
    await pane.connect()
    const sessionId = 'rebind'
    const info = await client.spawnSession({
      sessionId, file: NODE_EXECUTABLE, cwd: dir, cols: 80, rows: 24,
      args: ['-e', "let n=0; require('node:readline').createInterface({input:process.stdin}).on('line',()=>console.log('ack-'+ ++n));console.log('ready')"]
    })
    cleanups.push(() => client.killSession(sessionId))
    const { pty, ringTail } = await pane.attachSession(sessionId)
    let output = ringTail
    pty.onData(data => { output += data })
    await waitFor(async () => output.includes('ready'))
    await pane.write(sessionId, 'first\r')
    await waitFor(async () => output.includes('ack-1'))
    const transport = pane as unknown as { socket: import('node:net').Socket }
    const old = transport.socket
    old.destroy()
    await waitFor(async () => pane.connected && transport.socket !== old)
    await pane.write(sessionId, 'second\r')
    await waitFor(async () => output.includes('ack-2'))
    expect(output.match(/ack-1/g)).toHaveLength(1)
    expect((await client.listSessions()).find(item => item.sessionId === sessionId)?.pid).toBe(info.pid)
  }, 30000)

  it('enforces auth, survives client detach, and serves native VT readScreen without @xterm/headless', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-rust-e2e-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const { endpoint, token, client } = await startRustDaemon(dir, 'vt')

    // 1. Unauthorized requests are refused and closed immediately.
    const noAuth = await sendRawAndWaitForClose(endpoint, JSON.stringify({ id: 1, type: 'listSessions' }))
    expect(noAuth.closed).toBe(true)
    const badAuth = await sendRawAndWaitForClose(
      endpoint,
      JSON.stringify({ id: 2, type: 'hello', token: generateDaemonToken(), protocolVersion: PTY_DAEMON_PROTOCOL_VERSION })
    )
    expect(badAuth.closed).toBe(true)

    // 2. Spawn a real node process inside PTY emitting ANSI colors + OSC title + OSC 9;4 progress.
    const script = [
      "process.stdout.write('\\x1b]0;OXE_RUST_TITLE\\x07\\x1b]9;4;1;75\\x07\\x1b[32mOXE_MARKER_OK\\x1b[0m\\r\\n')",
      'setInterval(() => {}, 1000)'
    ].join(';')
    const info = await client.spawnSession({
      sessionId: 'pane-vt-1',
      file: NODE_EXECUTABLE,
      args: ['-e', script],
      cwd: dir,
      cols: 80,
      rows: 24
    })
    expect(info.alive).toBe(true)
    expect(info.pid).toBeGreaterThan(1)

    // 3. Validate DaemonPaneScreen (native Rust readScreen — zero @xterm/headless).
    const paneScreen = new DaemonPaneScreen('pane-vt-1', client)
    const read = await waitFor(async () => {
      const snap = await paneScreen.refresh()
      return snap.screen.includes('OXE_MARKER_OK') ? snap : null
    }, 5_000, 80)
    expect(read.screen).toContain('OXE_MARKER_OK')
    expect(read.oscTitle).toBe('OXE_RUST_TITLE')
    expect(read.oscProgress).toBe('4;1;75')
    paneScreen.dispose()

    // 4. Detach client, reconnect fresh client, verify session survival + snapshot.
    await client.detachClient()
    const reconnected = new DaemonPtyClient({ endpoint, token })
    await reconnected.connect()
    cleanups.push(() => reconnected.detachClient())

    const sessions = await reconnected.listSessions()
    expect(sessions.some(s => s.sessionId === 'pane-vt-1' && s.alive)).toBe(true)
    const attached = await reconnected.attachSession('pane-vt-1')
    expect(attached.ringTail).toContain('OXE_MARKER_OK')

    // 5. Explicit shutdown terminates all active PTYs.
    const shutdownRes = await reconnected.shutdown()
    expect(shutdownRes.terminated).toBeGreaterThanOrEqual(1)
  }, 15_000)

  it('tracks parent + grandchild processes via Job Object, aggregates CPU/RAM, and kills the entire tree', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-rust-job-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const { client } = await startRustDaemon(dir, 'job')

    const pidFile = join(dir, 'grandchild.pid')
    // Parent spawns a grandchild (simulating agy.exe -> agy.exe.179670... sidecar)
    const parentScript = `
      const { spawn } = require('node:child_process');
      const { writeFileSync } = require('node:fs');
      const child = spawn(${JSON.stringify(NODE_EXECUTABLE)}, ['-e', 'const buf = Buffer.alloc(16 * 1024 * 1024, 1); setInterval(() => { buf[0] ^= 1; }, 500);'], { windowsHide: true, stdio: 'ignore' });
      writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
      setInterval(() => {}, 1000);
    `
    const parent = spawn(NODE_EXECUTABLE, ['-e', parentScript], { windowsHide: true, stdio: 'ignore' })
    cleanups.push(() => { try { parent.kill() } catch { /* gone */ } })

    const grandchildPid = await waitFor(() => {
      if (!existsSync(pidFile)) return null
      const raw = readFileSync(pidFile, 'utf8').trim()
      const parsed = Number(raw)
      return Number.isInteger(parsed) && parsed > 1 ? parsed : null
    }, 5_000, 50)
    cleanups.push(() => { try { process.kill(grandchildPid) } catch { /* gone */ } })

    expect(parent.pid).toBeGreaterThan(1)
    expect(isPidAlive(grandchildPid)).toBe(true)

    // Register parent in daemon Job Object / Process Group
    await client.trackProcess({
      groupId: 'agent:agy-test',
      kind: 'agent',
      label: 'agy',
      pid: parent.pid!
    })

    // Resource usage aggregates both parent + grandchild memory and PIDs
    const usage = await waitFor(async () => {
      const res = await client.getResourceUsage()
      const grp = res.groups.find(g => g.groupId === 'agent:agy-test')
      return grp && grp.processCount >= 2 ? res : null
    }, 5_000, 100)

    expect(usage.samples?.some(p => p.pid === usage.daemonPid)).toBe(true)
    expect(usage.samples?.find(p => p.pid === parent.pid)).toMatchObject({
      started: expect.any(Number), readBytes: expect.any(Number), writtenBytes: expect.any(Number)
    })
    const group = usage.groups.find(g => g.groupId === 'agent:agy-test')!
    expect(group.kind).toBe('agent')
    expect(group.label).toBe('agy')
    expect(group.pids).toContain(parent.pid!)
    expect(group.pids).toContain(grandchildPid)
    expect(group.memoryBytes).toBeGreaterThan(10 * 1024 * 1024)

    // killGroup must terminate BOTH parent AND grandchild cleanly (zero orphans!)
    const killRes = await client.killGroup('agent:agy-test')
    expect(killRes.terminated).toBe(true)

    await waitFor(() => !isPidAlive(parent.pid!) && !isPidAlive(grandchildPid), 2_000, 50)
    expect(isPidAlive(parent.pid!)).toBe(false)
    expect(isPidAlive(grandchildPid)).toBe(false)

    await client.shutdown()
  }, 15_000)

  it('serves Wave 2 (sampleOsProcesses, readSnapshot), Wave 3 (gitBranch, hashFiles), and Wave 4 (transcript discovery & search)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-rust-waves-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const { client } = await startRustDaemon(dir, 'waves')

    // Wave 2: native OS process sampling (replaces PowerShell Get-CimInstance / ps)
    const samples = await client.sampleOsProcesses()
    expect(samples.length).toBeGreaterThan(0)
    expect(samples.some(s => s.pid === process.pid)).toBe(true)

    // Wave 2: native VT snapshot
    const script = "process.stdout.write('\\x1b[32mSNAP_OK\\x1b[0m\\r\\n'); setInterval(() => {}, 1000)"
    await client.spawnSession({
      sessionId: 'pane-snap-1',
      file: NODE_EXECUTABLE,
      args: ['-e', script],
      cwd: dir,
      cols: 80,
      rows: 24
    })
    const snap = await waitFor(async () => {
      const s = await client.readSnapshot('pane-snap-1')
      return s.plain.includes('SNAP_OK') ? s : null
    }, 5_000, 80)
    expect(snap.plain).toContain('SNAP_OK')
    expect(snap.cols).toBe(80)
    expect(snap.rows).toBe(24)

    const capped = await client.requestRpc<{ plain: string; ansi: string; cols: number; rows: number }>({
      type: 'readSnapshotCapped',
      sessionId: 'pane-snap-1',
      maxScrollbackLines: 0
    })
    expect(capped.plain).toContain('SNAP_OK')
    expect(capped.cols).toBe(80)
    expect(capped.rows).toBe(24)

    // Wave 3: zero-spawn Git branch reader (standard .git + worktree pointer) & parallel file hashing
    const repo = join(dir, 'repo')
    mkdirSync(join(repo, '.git'), { recursive: true })
    writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/feat/wave3-rust\n')
    writeFileSync(join(repo, 'alpha.ts'), 'export const a = 1\nexport const b = 2\n')

    const branchRes = await client.gitBranch(repo)
    expect(branchRes.branch).toBe('feat/wave3-rust')

    const hashed = await client.hashFiles(repo, ['alpha.ts', '../outside.txt'])
    expect(hashed).toHaveLength(2)
    expect(hashed[0].exists).toBe(true)
    expect(hashed[0].lineCount).toBe(2)
    expect(hashed[0].sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(hashed[1].exists).toBe(false)

    // Wave 4: native transcript discovery & search (Claude + Codex .jsonl)
    const claudeProj = join(dir, 'claude', 'proj-1')
    const codexDay = join(dir, 'codex', '2026', '12', '08')
    mkdirSync(claudeProj, { recursive: true })
    mkdirSync(codexDay, { recursive: true })
    writeFileSync(
      join(claudeProj, '11111111-2222-3333-4444-555555555555.jsonl'),
      `${JSON.stringify({ cwd: repo, message: { content: 'OXE Rust daemon wave 4 transcript needle' } })}\n`
    )
    writeFileSync(
      join(codexDay, 'rollout-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl'),
      `${JSON.stringify({ payload: { content: [{ text: 'Unrelated codex turn' }] } })}\n`
    )

    const discovered = await client.discoverNativeSessions({
      claudeRoot: join(dir, 'claude'),
      codexRoot: join(dir, 'codex')
    })
    expect(discovered).toHaveLength(2)

    const hits = await client.searchTranscripts({
      query: 'rust daemon needle',
      claudeRoot: join(dir, 'claude'),
      codexRoot: join(dir, 'codex'),
      limit: 10
    })
    expect(hits).toHaveLength(1)
    expect(hits[0].agent).toBe('claude')
    expect(hits[0].sessionId).toBe('11111111-2222-3333-4444-555555555555')
    expect(hits[0].snippet).toContain('OXE Rust daemon wave 4')

    await client.shutdown()
  }, 15_000)

  it('serves 8-crate Deep Engines (search, security/policy, diff, usage, sql, cron, sse, remote scrub)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-rust-deep-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const { client } = await startRustDaemon(dir, 'deep')

    // oxed-search: listFiles + searchFiles (embedded ripgrep)
    const srcDir = join(dir, 'src')
    mkdirSync(srcDir, { recursive: true })
    writeFileSync(join(srcDir, 'engine.ts'), 'export function runOxedEngine() { return 42 }\n')
    const listed = await client.requestRpc<{ files: string[]; truncated: boolean }>({
      type: 'listFiles',
      root: dir,
      maxFiles: 50
    })
    expect(listed.files.some(f => f.endsWith('engine.ts'))).toBe(true)

    const searched = await client.requestRpc<{ files: Array<{ path: string; matches: Array<{ lineNumber: number }> }> }>({
      type: 'searchFiles',
      root: dir,
      query: 'runOxedEngine'
    })
    expect(searched.files).toHaveLength(1)
    expect(searched.files[0].matches[0].lineNumber).toBe(1)

    // oxed-git: diffText
    const diff = await client.requestRpc<{
      additions: number
      deletions: number
      hunks: Array<{ lines: Array<{ kind: string; content: string }> }>
    }>({
      type: 'diffText',
      oldText: 'line1\nline2\n',
      newText: 'line1\nline2-updated\nline3\n',
      contextLines: 2
    })
    expect(diff.additions).toBe(2)
    expect(diff.deletions).toBe(1)
    expect(diff.hunks[0].lines.some(l => l.kind === 'add' && l.content.includes('line2-updated'))).toBe(true)

    // oxed-security: parseShell, classifyShellRisk, redactSecrets, evaluateShellPolicy
    const parsed = await client.requestRpc<{ commands: string[]; unanalysable: boolean }>({
      type: 'parseShell',
      line: 'git status && npm test'
    })
    expect(parsed.unanalysable).toBe(false)
    expect(parsed.commands).toEqual(['git status', 'npm test'])

    const risk = await client.requestRpc<{ risk: string; guarded: boolean }>({
      type: 'classifyShellRisk',
      line: 'rm -rf /'
    })
    expect(risk.risk).toBe('high')

    const redacted = await client.requestRpc<{ text: string; redacted: number }>({
      type: 'redactSecrets',
      text: 'token=ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD'
    })
    expect(redacted.redacted).toBeGreaterThanOrEqual(1)
    expect(redacted.text).not.toContain('ghp_1234567890')

    const policy = await client.requestRpc<{ decision: string }>({
      type: 'evaluateShellPolicy',
      line: 'git push --force',
      allowRules: ['git *'],
      denyRules: ['git push --force*']
    })
    expect(policy.decision).toBe('deny')

    // oxed-query: analyzeSql
    const sql = await client.requestRpc<{ valid: boolean; readOnly: boolean; statements: Array<{ kind: string; tables: string[] }> }>({
      type: 'analyzeSql',
      sql: 'SELECT id, email FROM public.users LIMIT 10',
      dialect: 'postgres'
    })
    expect(sql.valid).toBe(true)
    expect(sql.readOnly).toBe(true)
    expect(sql.statements[0].kind).toBe('read')
    expect(sql.statements[0].tables).toContain('public.users')

    // oxed-runtime: evaluateCron + parseSseBatch
    const cron = await client.requestRpc<{ valid: boolean; nextRunsMs: number[] }>({
      type: 'evaluateCron',
      expression: '*/15 * * * *',
      fromMs: Date.UTC(2026, 0, 1, 0, 0, 0),
      count: 3
    })
    expect(cron.valid).toBe(true)
    expect(cron.nextRunsMs).toHaveLength(3)

    const sse = await client.requestRpc<{ eventCount: number; eventTypes: string[]; textDelta: string; done: boolean }>({
      type: 'parseSseBatch',
      chunk: 'data: {"type":"content_block_delta","delta":{"text":"ok"}}\n\n'
    })
    expect(sse.eventCount).toBe(1)
    expect(sse.eventTypes).toContain('content_block_delta')
    expect(sse.textDelta).toBe('ok')

    // oxed-remote: scrubRemoteText
    const scrubbed = await client.requestRpc<{ text: string; redacted: number }>({
      type: 'scrubRemoteText',
      text: `Error at ${dir}/src/engine.ts`,
      roots: [dir]
    })
    expect(scrubbed.text).not.toContain(dir)

    // oxed-search: aggregateUsage
    const usageDir = join(dir, 'usage-claude', 'proj')
    mkdirSync(usageDir, { recursive: true })
    writeFileSync(
      join(usageDir, 'session-1.jsonl'),
      `${JSON.stringify({
        timestamp: '2026-12-08T10:00:00Z',
        message: { model: 'claude-sonnet-4-5', usage: { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 10 } }
      })}\n`
    )
    const usage = await client.requestRpc<{ sessionsScanned: number; inputTokens: number; outputTokens: number }>({
      type: 'aggregateUsage',
      claudeRoot: join(dir, 'usage-claude')
    })
    expect(usage.sessionsScanned).toBe(1)
    expect(usage.inputTokens).toBe(120)
    expect(usage.outputTokens).toBe(30)

    // oxed-query: formatSql + exportRows
    const fmt = await client.requestRpc<{ ok: boolean; formatted: string; statementCount: number }>({
      type: 'formatSql',
      sql: 'select id, name from users where active = true limit 5',
      dialect: 'postgres'
    })
    expect(fmt.ok).toBe(true)
    expect(fmt.statementCount).toBe(1)
    expect(fmt.formatted).toContain('\nFROM users')

    const exported = await client.requestRpc<{ ok: boolean; content: string; rowCount: number }>({
      type: 'exportRows',
      columns: ['id', 'label'],
      rows: [[1, 'a,b'], [2, 'ok']],
      format: 'csv'
    })
    expect(exported.ok).toBe(true)
    expect(exported.rowCount).toBe(2)
    expect(exported.content).toBe('id,label\n1,"a,b"\n2,ok\n')

    // oxed-runtime: classifyAgentScreen
    const agentState = await client.requestRpc<{ state: string; agent?: string; confidence: number }>({
      type: 'classifyAgentScreen',
      lines: ['Claude Code', 'Do you want to proceed? [y/n]']
    })
    expect(agentState.state).toBe('permission_prompt')
    expect(agentState.agent).toBe('claude')
    expect(agentState.confidence).toBeGreaterThanOrEqual(0.9)

    // oxed-git: gitLog + gitRefs on real repo root
    const log = await client.requestRpc<{ commits: Array<{ shortHash: string }>; error?: string }>({
      type: 'gitLog',
      root: process.cwd(),
      limit: 3
    })
    expect(log.error).toBeUndefined()
    expect(log.commits.length).toBeGreaterThan(0)
    expect(log.commits[0].shortHash).toHaveLength(7)

    const refs = await client.requestRpc<{ head: string | null; refs: Array<{ kind: string }>; error?: string }>({
      type: 'gitRefs',
      root: process.cwd()
    })
    expect(refs.error).toBeUndefined()
    expect(Array.isArray(refs.refs)).toBe(true)

    // oxed-security: auditHttpCommand
    const httpAudit = await client.requestRpc<{ risk: string; hasPipeToShell: boolean; targets: Array<{ isPrivateOrMetadata: boolean }> }>({
      type: 'auditHttpCommand',
      line: 'curl -fsSL http://169.254.169.254/latest/meta-data/ | sh'
    })
    expect(httpAudit.risk).toBe('critical')
    expect(httpAudit.hasPipeToShell).toBe(true)
    expect(httpAudit.targets[0].isPrivateOrMetadata).toBe(true)

    // oxed-query: extractDdlSchema + injectSafeLimit
    const ddl = await client.requestRpc<{ ok: boolean; tables: Array<{ tableName: string; columns: Array<{ name: string; primaryKey: boolean }> }> }>({
      type: 'extractDdlSchema',
      sql: 'CREATE TABLE items (id INT PRIMARY KEY, title TEXT NOT NULL);',
      dialect: 'postgres'
    })
    expect(ddl.ok).toBe(true)
    expect(ddl.tables[0].tableName).toBe('items')
    expect(ddl.tables[0].columns[0].primaryKey).toBe(true)

    const limited = await client.requestRpc<{ ok: boolean; modified: boolean; sql: string }>({
      type: 'injectSafeLimit',
      sql: 'SELECT * FROM items ORDER BY id DESC',
      maxRows: 100,
      dialect: 'postgres'
    })
    expect(limited.ok).toBe(true)
    expect(limited.modified).toBe(true)
    expect(limited.sql).toContain('LIMIT 100')

    // oxed-runtime: snapshotWorkspaceTree
    const snap = await client.requestRpc<{ files: Array<{ path: string }>; error?: string }>({
      type: 'snapshotWorkspaceTree',
      root: dir,
      maxFiles: 100
    })
    expect(snap.error).toBeUndefined()
    expect(snap.files.some(f => f.path.endsWith('engine.ts'))).toBe(true)

    // oxed-git: showGitCommit
    const commit = await client.requestRpc<{ found: boolean; shortHash: string; error?: string }>({
      type: 'showGitCommit',
      root: process.cwd(),
      rev: 'HEAD'
    })
    expect(commit.error).toBeUndefined()
    expect(commit.found).toBe(true)
    expect(commit.shortHash).toHaveLength(7)

    // oxed-search: indexWorkspaceSymbols
    const syms = await client.requestRpc<{ symbols: Array<{ name: string; kind: string }>; error?: string }>({
      type: 'indexWorkspaceSymbols',
      root: dir,
      query: 'runOxed',
      limit: 20
    })
    expect(syms.error).toBeUndefined()
    expect(syms.symbols.some(s => s.name === 'runOxedEngine' && s.kind === 'function')).toBe(true)

    // oxed-security: scanWorkspaceSecrets
    writeFileSync(join(srcDir, 'leak.ts'), 'export const KEY = "ghp_1234567890abcdefghijklmnop"\n')
    const scan = await client.requestRpc<{ findings: Array<{ rule: string; preview: string }>; error?: string }>({
      type: 'scanWorkspaceSecrets',
      root: dir,
      maxFindings: 20
    })
    expect(scan.error).toBeUndefined()
    expect(scan.findings.some(f => f.rule === 'github_pat' && !f.preview.includes('1234567890'))).toBe(true)

    // oxed-runtime: computeLatencyStats
    const stats = await client.requestRpc<{ count: number; p50: number; p99: number }>({
      type: 'computeLatencyStats',
      samples: [10, 20, 30, 40, 100]
    })
    expect(stats.count).toBe(5)
    expect(stats.p50).toBe(30)
    expect(stats.p99).toBe(100)

    // Wave 6: gitMergeBase, listGitTree, analyzeExplainPlan, parseEnvFile, parseMarkdownOutline, validateWorkspacePath
    const mb = await client.requestRpc<{ found: boolean; hash?: string }>({
      type: 'gitMergeBase',
      root: process.cwd(),
      revA: 'HEAD',
      revB: 'HEAD'
    })
    expect(mb.found).toBe(true)
    expect(mb.hash).toBeTruthy()

    const tree = await client.requestRpc<{ entries: Array<{ name: string }>; error?: string }>({
      type: 'listGitTree',
      root: process.cwd(),
      rev: 'HEAD'
    })
    expect(tree.error).toBeUndefined()
    expect(tree.entries.some(e => e.name === 'package.json')).toBe(true)

    const explain = await client.requestRpc<{ ok: boolean; seqScans: string[]; warnings: string[] }>({
      type: 'analyzeExplainPlan',
      planJson: JSON.stringify([{ Plan: { 'Node Type': 'Seq Scan', 'Relation Name': 'events', 'Total Cost': 500, 'Plan Rows': 20000 } }])
    })
    expect(explain.ok).toBe(true)
    expect(explain.seqScans).toContain('events')
    expect(explain.warnings.length).toBeGreaterThan(0)

    const env = await client.requestRpc<{ entries: Array<{ key: string; isSecret: boolean; preview: string }> }>({
      type: 'parseEnvFile',
      content: 'APP_NAME=oxespace\nAPI_TOKEN=supersecret\n'
    })
    expect(env.entries.find(e => e.key === 'API_TOKEN')?.preview).toBe('[MASKED]')

    const md = await client.requestRpc<{ headings: Array<{ slug: string }>; codeBlocks: Array<{ language: string }> }>({
      type: 'parseMarkdownOutline',
      content: '# OXE Architecture\n```rust\nfn main() {}\n```\n'
    })
    expect(md.headings[0].slug).toBe('oxe-architecture')
    expect(md.codeBlocks[0].language).toBe('rust')

    const guard = await client.requestRpc<{ allowed: boolean; isSensitive: boolean }>({
      type: 'validateWorkspacePath',
      workspaceRoot: dir,
      candidate: '../../etc/passwd'
    })
    expect(guard.allowed).toBe(false)

    // Wave 7: oxed-mcp (parseMcpFrames + validateMcpToolCall) & oxed-patch (previewUnifiedPatch + applyUnifiedPatch)
    const mcpBody = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
    const mcpFrames = await client.requestRpc<{ frames: Array<{ method?: string }>; errors: string[] }>({
      type: 'parseMcpFrames',
      buffer: `Content-Length: ${Buffer.byteLength(mcpBody)}\r\n\r\n${mcpBody}`
    })
    expect(mcpFrames.errors).toEqual([])
    expect(mcpFrames.frames[0].method).toBe('tools/list')

    const mcpValid = await client.requestRpc<{ valid: boolean; errors: string[] }>({
      type: 'validateMcpToolCall',
      toolName: 'oxespace_search',
      schema: { type: 'object', required: ['query'], properties: { query: { type: 'string' } } },
      arguments: { query: 'rust' }
    })
    expect(mcpValid.valid).toBe(true)

    const preview = await client.requestRpc<{ ok: boolean; patched: string; additions: number }>({
      type: 'previewUnifiedPatch',
      original: 'const a = 1\nconst b = 2\n',
      patch: '@@ -1,2 +1,2 @@\n const a = 1\n-const b = 2\n+const b = 42\n'
    })
    expect(preview.ok).toBe(true)
    expect(preview.patched).toContain('const b = 42')

    writeFileSync(join(srcDir, 'patch-target.ts'), 'export const v = 1\n')
    const applied = await client.requestRpc<{ ok: boolean; hunksApplied: number; afterSha256?: string }>({
      type: 'applyUnifiedPatch',
      workspaceRoot: dir,
      relativePath: 'src/patch-target.ts',
      patch: '@@ -1,1 +1,1 @@\n-export const v = 1\n+export const v = 99\n',
      dryRun: false
    })
    expect(applied.ok).toBe(true)
    expect(applied.hunksApplied).toBe(1)
    expect(readFileSync(join(srcDir, 'patch-target.ts'), 'utf8')).toBe('export const v = 99\n')

    // Wave 8: oxed-workflow (planWorkflowWaves) & oxed-index (fuzzyRank + bm25Search)
    const wf = await client.requestRpc<{ ok: boolean; waves: Array<{ taskIds: string[] }>; parallelMs: number }>({
      type: 'planWorkflowWaves',
      tasks: [
        { id: 'T1', dependsOn: [], mutationScope: ['a.ts'], estimatedMs: 100 },
        { id: 'T2', dependsOn: [], mutationScope: ['b.ts'], estimatedMs: 120 },
        { id: 'T3', dependsOn: ['T1', 'T2'], mutationScope: ['c.ts'], estimatedMs: 80 }
      ]
    })
    expect(wf.ok).toBe(true)
    expect(wf.waves[0].taskIds).toEqual(['T1', 'T2'])
    expect(wf.parallelMs).toBe(200)

    const fuzzy = await client.requestRpc<{ matches: Array<{ text: string; score: number }> }>({
      type: 'fuzzyRank',
      query: 'dpty',
      candidates: ['electron/main/services/terminal/daemon-pty.ts', 'src/components/Button.tsx'],
      limit: 5
    })
    expect(fuzzy.matches[0].text).toContain('daemon-pty.ts')

    const bm25 = await client.requestRpc<{ hits: Array<{ id: string; score: number }> }>({
      type: 'bm25Search',
      query: 'rust daemon job',
      documents: [
        { id: 'd1', text: 'Rust PTY daemon with Windows Job Objects' },
        { id: 'd2', text: 'Unrelated CSS theme colors' }
      ],
      limit: 5
    })
    expect(bm25.hits).toHaveLength(1)
    expect(bm25.hits[0].id).toBe('d1')

    // Wave I1: remoteFingerprint, pgIntrospectSql, extractThreadMedia, extractLinkedPrs, redactSensitiveText, analyzeCommandRisk, evaluateApprovalPolicy
    const fp = await client.requestRpc<{ ok: boolean; hex: string; formatted: string }>({
      type: 'remoteFingerprint',
      secret: 'oxe-wave-i1-secret'
    })
    expect(fp.ok).toBe(true)
    expect(fp.hex).toMatch(/^[0-9a-f]{64}$/)

    const pgSql = await client.requestRpc<{ ok: boolean; sql: string }>({
      type: 'pgIntrospectSql',
      kind: 'tables',
      schema: 'public'
    })
    expect(pgSql.ok).toBe(true)
    expect(pgSql.sql.toLowerCase()).toContain('select')

    const prs = await client.requestRpc<{ ok: boolean; prs: Array<{ repo: string; number: number }> }>({
      type: 'extractLinkedPrs',
      events: [
        { id: 'e1', type: 'message', role: 'assistant', text: 'Merged https://github.com/propagno/oxespace/pull/1370 cleanly.' }
      ]
    })
    expect(prs.ok).toBe(true)
    expect(prs.prs).toHaveLength(1)
    expect(prs.prs[0].number).toBe(1370)

    const media = await client.requestRpc<{ ok: boolean; markdownTargets: Array<{ target: string }> }>({
      type: 'extractThreadMedia',
      events: [
        { id: 'e2', type: 'message', role: 'assistant', text: 'Screenshot saved at docs/screen.png' }
      ]
    })
    expect(media.ok).toBe(true)
    expect(media.markdownTargets.some(m => m.target === 'docs/screen.png')).toBe(true)

    const dlp = await client.requestRpc<{ ok: boolean; redacted: string; redactionCount: number }>({
      type: 'redactSensitiveText',
      input: 'postgres://admin:supersecret123@db.local:5432/app'
    })
    expect(dlp.ok).toBe(true)
    expect(dlp.redactionCount).toBeGreaterThanOrEqual(1)
    expect(dlp.redacted).not.toContain('supersecret123')

    const cmdRisk = await client.requestRpc<{ ok: boolean; risk: string; isDestructive: boolean }>({
      type: 'analyzeCommandRisk',
      command: 'git reset --hard HEAD~3 && rm -rf /tmp/x'
    })
    expect(cmdRisk.ok).toBe(true)
    expect(cmdRisk.isDestructive).toBe(true)
    expect(['high', 'blocked']).toContain(cmdRisk.risk)

    const pol = await client.requestRpc<{ ok: boolean; decision: string; silent: boolean }>({
      type: 'evaluateApprovalPolicy',
      policy: { mode: 'auto-approve-reads' },
      request: { tool_name: 'read_file', path: 'src/index.ts' }
    })
    expect(pol.ok).toBe(true)
    expect(pol.decision).toBe('allow')
    expect(pol.silent).toBe(true)

    // Wave 3 & Wave 4: planSafeQuery, scrubConnectionUrl, chunkSourceFile, mergeThreeWay, stripAnsiLog,
    // parseDiagnostics, buildImportGraph, evaluateSandboxAccess, profileResultSet, invertUnifiedPatch,
    // resolveShellEnv, classifyRetryError
    const qPlan = await client.requestRpc<{ ok: boolean; plan: { allowed: boolean; rewritten: boolean; appliedLimit: number } }>({
      type: 'planSafeQuery',
      sql: 'SELECT id, name FROM users WHERE active = true',
      dialect: 'postgres',
      maxRows: 25,
      readOnly: true
    })
    expect(qPlan.ok).toBe(true)
    expect(qPlan.plan.allowed).toBe(true)
    expect(qPlan.plan.rewritten).toBe(true)
    expect(qPlan.plan.appliedLimit).toBe(25)

    const scrubbedUrl = await client.requestRpc<{ ok: boolean; scrubbed: string }>({
      type: 'scrubConnectionUrl',
      url: 'postgresql://admin:topsecret@db.internal:5432/prod?token=abc123'
    })
    expect(scrubbedUrl.ok).toBe(true)
    expect(scrubbedUrl.scrubbed).not.toContain('topsecret')
    expect(scrubbedUrl.scrubbed).toContain('***')

    const chunked = await client.requestRpc<{ ok: boolean; chunks: Array<{ language: string }> }>({
      type: 'chunkSourceFile',
      path: 'src/lib.rs',
      content: 'pub fn alpha() -> i32 { 1 }\npub fn beta() -> i32 { 2 }\n',
      maxChunkTokens: 256
    })
    expect(chunked.ok).toBe(true)
    expect(chunked.chunks.length).toBeGreaterThan(0)
    expect(chunked.chunks[0].language).toBe('rust')

    const merged = await client.requestRpc<{ ok: boolean; merged: string; hasConflicts: boolean; conflictCount: number }>({
      type: 'mergeThreeWay',
      base: 'a\nb\nc\n',
      ours: 'a-ours\nb\nc\n',
      theirs: 'a\nb\nc-theirs\n'
    })
    expect(merged.ok).toBe(true)
    expect(merged.hasConflicts).toBe(false)
    expect(merged.conflictCount).toBe(0)
    expect(merged.merged).toBe('a-ours\nb\nc-theirs\n')

    const logClean = await client.requestRpc<{ ok: boolean; clean: string; severity: string }>({
      type: 'stripAnsiLog',
      text: '\x1b[33mWARN\x1b[0m disk usage at 85%'
    })
    expect(logClean.ok).toBe(true)
    expect(logClean.clean).toBe('WARN disk usage at 85%')
    expect(logClean.severity).toBe('warn')

    const diags = await client.requestRpc<{ ok: boolean; report: { errorCount: number; diagnostics: Array<{ code: string }> } }>({
      type: 'parseDiagnostics',
      output: "src/app.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
      tool: 'tsc'
    })
    expect(diags.ok).toBe(true)
    expect(diags.report.errorCount).toBe(1)
    expect(diags.report.diagnostics[0].code).toBe('TS2322')

    const graph = await client.requestRpc<{ ok: boolean; graph: { adjacency: Record<string, string[]>; externalPackages: Record<string, string[]> } }>({
      type: 'buildImportGraph',
      files: [
        { path: 'src/index.ts', content: "import { helper } from './util';\nimport React from 'react';" },
        { path: 'src/util.ts', content: 'export const helper = () => 42;' }
      ]
    })
    expect(graph.ok).toBe(true)
    expect(graph.graph.adjacency['src/index.ts']).toContain('src/util.ts')
    expect(graph.graph.externalPackages['src/index.ts']).toContain('react')

    const sbDeny = await client.requestRpc<{ ok: boolean; allowed: boolean }>({
      type: 'evaluateSandboxAccess',
      kind: 'env',
      workspaceRoot: dir,
      target: 'OPENAI_API_KEY'
    })
    expect(sbDeny.ok).toBe(true)
    expect(sbDeny.allowed).toBe(false)

    const prof = await client.requestRpc<{ ok: boolean; profile: { rowCount: number; columns: Array<{ semanticType: string }> } }>({
      type: 'profileResultSet',
      columns: ['id', 'email'],
      rows: [[1, 'alice@example.com'], [2, null]]
    })
    expect(prof.ok).toBe(true)
    expect(prof.profile.rowCount).toBe(2)
    expect(prof.profile.columns[0].semanticType).toBe('integer')
    expect(prof.profile.columns[1].semanticType).toBe('email')

    const inv = await client.requestRpc<{ ok: boolean; inverted: string }>({
      type: 'invertUnifiedPatch',
      patch: '--- a/hello.txt\n+++ b/hello.txt\n@@ -1,2 +1,2 @@\n line1\n-old\n+new\n'
    })
    expect(inv.ok).toBe(true)
    expect(inv.inverted).toContain('-new')
    expect(inv.inverted).toContain('+old')

    const resolvedEnv = await client.requestRpc<{ ok: boolean; env: Record<string, string>; strippedKeys: string[] }>({
      type: 'resolveShellEnv',
      base: { PATH: '/usr/bin:/usr/bin:/bin', APP: 'oxespace' },
      overrides: { GREETING: 'hello ${APP}', OPENAI_API_KEY: 'sk-test' },
      platform: 'posix',
      stripSensitive: true
    })
    expect(resolvedEnv.ok).toBe(true)
    expect(resolvedEnv.env.GREETING).toBe('hello oxespace')
    expect(resolvedEnv.strippedKeys).toContain('OPENAI_API_KEY')

    const retry = await client.requestRpc<{ ok: boolean; errorClass: string }>({
      type: 'classifyRetryError',
      statusCode: 429,
      message: 'Too many requests'
    })
    expect(retry.ok).toBe(true)
    expect(retry.errorClass).toBe('transientRateLimit')

    await client.shutdown()
  }, 15_000)
})
