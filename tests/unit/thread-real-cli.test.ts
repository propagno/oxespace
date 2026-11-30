import { afterEach, describe, expect, it, vi } from 'vitest'
import { NativeAccountService, type AccountTransport } from '../../electron/main/services/conversation/native-account.service'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import type { AgentConversationAdapter } from '../../shared/types/thread'

/**
 * OXE-577: on real Windows with the real Codex, the first (cold) send still held thread.send for 2.09 s: the account
 * check (~1.7 s, a `codex app-server` process) ran before the prompt was saved, and the window's own account read
 * started a second process beside it.
 */
const databases: AppDatabase[] = []
afterEach(() => { for (const db of databases.splice(0)) db.close() })

function conversation(preflight: () => Promise<void>) {
  const db = openInMemoryDatabase(); databases.push(db)
  db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('A', 'A', '/project-A', '1x1', 'builtin-claude')").run()
  const adapters: AgentConversationAdapter[] = []
  const factory = vi.fn(async () => {
    const adapter: AgentConversationAdapter = { capabilities: { resume: true, approvals: true, attachments: false, modelSelection: false },
      start: vi.fn(async (_context, emit) => { emit({ type: 'session', nativeSessionId: 'native-1' }) }), send: vi.fn(async () => {}),
      interrupt: vi.fn(async () => {}), approve: vi.fn(async () => {}), dispose: vi.fn(async () => {}) }
    adapters.push(adapter); return adapter
  })
  const manager = new ThreadManager(db, factory, vi.fn(), preflight)
  const id = manager.create({ workspaceId: 'A', projectId: 'project-A', rootPath: '/project-A', provider: 'codex' }).thread.id
  return { manager, factory, adapters, id }
}

/** `claude auth status --json`, answering once `gate` opens. */
class StatusProcess implements AccountTransport {
  private data: (data: Uint8Array) => void = () => {}
  private closed: () => void = () => {}
  exitCode: number | null = null
  constructor(private readonly gate: Promise<void>) {}
  write() {}
  onData(listener: (data: Uint8Array) => void) { this.data = listener }
  onDiagnostic() {}
  onClose(listener: () => void) { this.closed = listener }
  endInput() { void this.gate.then(() => { this.data(Buffer.from(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }))); this.exitCode = 0; this.closed() }) }
  close = vi.fn(async () => {})
}

describe('real-CLI turn start (OXE-577)', () => {
  it('a cold send answers once the prompt is saved and the account check runs beside the turn start', async () => {
    let pass: () => void = () => {}
    const check = vi.fn(() => new Promise<void>(resolve => { pass = resolve }))
    const f = conversation(check)
    await f.manager.send(f.id, 'Explain the flow', [], undefined, true)
    // Answered with the check still running: the prompt is saved and shown, the agent has not started.
    expect(check).toHaveBeenCalledOnce()
    expect(f.manager.read(f.id).events).toContainEqual(expect.objectContaining({ type: 'message', role: 'user', text: 'Explain the flow' }))
    expect(f.manager.read(f.id).thread.status).toBe('running')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(f.factory).not.toHaveBeenCalled()
    pass()
    await vi.waitFor(() => expect(f.adapters[0]?.send).toHaveBeenCalledWith(expect.stringContaining('Explain the flow'), undefined))
    await f.manager.stop()
  })

  it('an account check that fails after the answer fails the turn on authentication', async () => {
    const f = conversation(async () => { await new Promise(resolve => setTimeout(resolve, 5)); throw Error('THREAD_AUTH_REQUIRED') })
    await expect(f.manager.send(f.id, 'Hello', [], undefined, true)).resolves.toBeUndefined()
    await vi.waitFor(() => expect(f.manager.read(f.id).thread.status).toBe('failed'))
    expect(f.manager.read(f.id).events.at(-1)).toMatchObject({ type: 'completed', status: 'failed', failure: { code: 'authentication' } })
    expect(f.factory).not.toHaveBeenCalled()
    // A send that waits (remote, MCP, queue) still gets the refusal itself, before anything is saved.
    const before = f.manager.read(f.id).events.length
    await expect(f.manager.send(f.id, 'Again')).rejects.toThrow('THREAD_AUTH_REQUIRED')
    expect(f.manager.read(f.id).events).toHaveLength(before)
    await f.manager.stop()
  })

  it('two reads of one account at once share one process', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const spawned: string[][] = []
    const service = new NativeAccountService({
      resolve: async context => ({ id: `scope-${context.workspaceId}`, provider: 'claude', command: 'claude', cwd: `/repo/${context.workspaceId}` }),
      openExternal: vi.fn(), changed: vi.fn(), transport: (_command, args) => { spawned.push(args); return new StatusProcess(gate) }
    })
    // The window's read and the turn's check arrive together, from two folders of one account.
    const reads = [service.read({ provider: 'claude', workspaceId: 'window' }), service.requireSubscription({ provider: 'claude', workspaceId: 'turn' })]
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(spawned).toHaveLength(1)
    release()
    const [snapshot] = await Promise.all(reads)
    expect(snapshot).toMatchObject({ state: 'connected', method: 'subscription', scopeId: 'scope-window' })
    expect(await service.read({ provider: 'claude', workspaceId: 'other' })).toMatchObject({ scopeId: 'scope-other' })
    expect(spawned).toHaveLength(1)
    await service.stop()
  })
})
