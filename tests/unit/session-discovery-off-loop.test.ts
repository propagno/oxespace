// @vitest-environment node
/**
 * OXE-548 · An agent pane's session look no longer runs on the main loop: in the app terminal:status answers at once
 * with what is known, one look per pane runs in a worker thread, and its answer becomes the pane's session for the
 * next status. The Codex resume list streams history.jsonl and session_index.jsonl instead of reading them whole.
 */
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db/index'
import { discoverPaneProviderSession, type DiscoveredPaneSession, type PaneSessionDiscoveryInput } from '../../electron/main/services/agent-state/pane-session-resolver'
import { PaneAgentSessions } from '../../electron/main/services/agent-state/pane-sessions'
import { SessionDiscoveryClient } from '../../electron/main/services/agent-state/session-discovery-client'
import { PaneSessionDiscovery } from '../../electron/main/services/terminal/session-discovery'
import { TerminalManager } from '../../electron/main/services/terminal.service'
import { CodexUsageProvider, readSessionSummariesAsync } from '../../electron/main/services/usage/codexProvider'
import { WorkspaceService } from '../../electron/main/services/workspace.service'
import { removeTempDir } from '../helpers/removeTempDir'

const AGY_1 = '11111111-2222-4333-8444-555555555551'
let dir: string
let repo: string
let roots: { claudeProjects: string; codexSessions: string; antigravityHome: string }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oxe-548-'))
  repo = join(dir, 'repo')
  mkdirSync(repo, { recursive: true })
  roots = { claudeProjects: join(dir, 'claude', 'projects'), codexSessions: join(dir, 'codex', 'sessions'), antigravityHome: join(dir, 'antigravity') }
})
afterEach(() => { vi.restoreAllMocks(); removeTempDir(dir) })

function writeAntigravityTranscript(id: string, workspacePath: string, timestampMs: number): void {
  const brainDir = join(roots.antigravityHome, 'brain', id)
  const logsDir = join(brainDir, '.system_generated', 'logs')
  mkdirSync(logsDir, { recursive: true })
  const transcriptPath = join(logsDir, 'transcript.jsonl')
  writeFileSync(transcriptPath, `${JSON.stringify({ type: 'USER_INPUT', content: 'hello', created_at: new Date(timestampMs).toISOString(), cwd: workspacePath })}\n`)
  const at = new Date(timestampMs)
  utimesSync(transcriptPath, at, at); utimesSync(brainDir, at, at)
}

function fakePty() {
  let pid = 5000
  return { spawn: vi.fn((file: string) => ({ pid: ++pid, process: file, write: vi.fn(), resize: vi.fn(), kill: vi.fn(), onData: vi.fn(() => ({ dispose: () => undefined })), onExit: vi.fn(() => ({ dispose: () => undefined })) })) }
}

describe('terminal:status in the app', () => {
  test('answers at once with what is known, runs one look per pane off the loop, and shows its answer next time', async () => {
    const db = openInMemoryDatabase()
    try {
      const ws = new WorkspaceService(db).create({ rootPath: repo, layout: '1x1', autoStart: false })
      const pane = ws.panes[0]
      const sessions = new PaneAgentSessions(db)
      let release: () => void = () => undefined
      const gate = new Promise<void>(resolve => { release = resolve })
      const looks: PaneSessionDiscoveryInput[] = []
      const terminals = new TerminalManager(db, {
        pty: fakePty(), platform: 'linux', nativeSessionRoots: roots,
        recordSession: (paneId, agent, sessionId, source) => sessions.record(paneId, agent, sessionId, source),
        currentSession: paneId => sessions.current(paneId),
        claimedSessions: excludePaneId => sessions.claimedSessionIds(excludePaneId),
        // The worker, as a promise the test releases: the same look, later.
        discoverSessions: async input => { looks.push(input); await gate; return discoverPaneProviderSession(input) }
      })
      terminals.setAgentsFullAccess(false)
      await terminals.start({ workspaceId: ws.id, paneId: pane.id, agentCommand: 'agy' })
      writeAntigravityTranscript(AGY_1, repo, Date.now() + 100)

      const started = performance.now()
      for (let index = 0; index < 5; index++) {
        expect(terminals.status(pane.id).agentSession).toEqual({ source: 'notFound', message: { code: 'agents.session.notFound', params: {} } })
      }
      expect(performance.now() - started).toBeLessThan(200)
      expect(looks).toHaveLength(1) // single flight: five statuses, one look
      release()
      await vi.waitFor(() => expect(sessions.current(pane.id)).toEqual({ agent: 'antigravity', sessionId: AGY_1, source: 'discovered' }))
      expect(terminals.status(pane.id).agentSession).toEqual({ agent: 'antigravity', sessionId: AGY_1, source: 'discovered', resumeCommand: `agy --resume ${AGY_1}` })
      terminals.stopAll()
    } finally {
      db.close()
    }
  })
})

describe('the discovery queue', () => {
  const found: DiscoveredPaneSession = { agent: 'antigravity', sessionId: AGY_1, startedAtMs: 1, lastUpdatedMs: 2 }
  const input = (paneId: string, startedAt = 10): PaneSessionDiscoveryInput => ({ paneId, agent: 'antigravity', cwd: '/repo', startedAt })

  test('keeps an answer only for the run it was asked for and a session no other pane took', async () => {
    const remember = vi.fn()
    let running = 10
    let claimed = new Set<string>()
    const queue = new PaneSessionDiscovery({ discover: async () => found, stillRunning: (_paneId, startedAt) => startedAt === running, claimed: () => claimed, remember })
    expect(queue.request(input('a'))).toBeNull()
    await queue.settled('a')
    expect(remember).toHaveBeenCalledWith('a', 'antigravity', AGY_1)

    running = 11 // the pane restarted while the look ran
    queue.request(input('b', 10)); await queue.settled('b')
    claimed = new Set([AGY_1.toLowerCase()])
    running = 10
    queue.request(input('c', 10)); await queue.settled('c')
    expect(remember).toHaveBeenCalledTimes(1)
  })
})

describe('the worker client', () => {
  class FakeWorker extends EventEmitter {
    posted: unknown[] = []
    postMessage(message: { requestId: number; input: PaneSessionDiscoveryInput }): void {
      this.posted.push(message)
      setImmediate(() => this.emit('message', { requestId: message.requestId, result: { agent: 'codex', sessionId: 'x', startedAtMs: 1, lastUpdatedMs: 2 } }))
    }
    terminate(): Promise<number> { return Promise.resolve(0) }
    unref(): void { /* nothing to hold */ }
  }

  test('asks the worker, and falls back to the look in-process when the worker cannot start', async () => {
    const worker = new FakeWorker()
    const client = new SessionDiscoveryClient('worker.js', () => worker as never)
    await expect(client.discover({ paneId: 'p', agent: 'codex', cwd: '/repo' })).resolves.toMatchObject({ sessionId: 'x' })
    expect(worker.posted).toHaveLength(1)
    const broken = new SessionDiscoveryClient('missing.js', () => { throw new Error('no worker file') })
    await expect(broken.discover({ paneId: 'p', agent: 'codex', cwd: '' })).resolves.toBeNull()
  })
})

describe('the Codex resume list', () => {
  test('streams history.jsonl and session_index.jsonl into the same summaries', async () => {
    const codexHome = join(dir, 'codex')
    mkdirSync(codexHome, { recursive: true })
    const history = Array.from({ length: 2000 }, (_, index) => JSON.stringify({ session_id: `s-${index % 50}`, text: `prompt ${index}` })).join('\n')
    writeFileSync(join(codexHome, 'history.jsonl'), `${history}\n{"broken": \n`)
    writeFileSync(join(codexHome, 'session_index.jsonl'), `${JSON.stringify({ id: 's-3', thread_name: 'Renamed thread' })}\n`)
    const summaries = await readSessionSummariesAsync(codexHome)
    expect(summaries.size).toBe(50)
    expect(summaries.get('s-0')).toBe('prompt 0')
    expect(summaries.get('s-3')).toBe('Renamed thread')
    await expect(readSessionSummariesAsync(join(dir, 'nowhere'))).resolves.toEqual(new Map())
    await expect(new CodexUsageProvider(join(codexHome, 'sessions')).listSessionsAsync(repo)).resolves.toEqual([])
  })
})
