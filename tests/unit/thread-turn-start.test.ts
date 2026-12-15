import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACCOUNT_FRESH_MS, ACCOUNT_USABLE_MS, forgetOnAuthFailure, NativeAccountService, type AccountTransport } from '../../electron/main/services/conversation/native-account.service'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import type { AgentConversationAdapter, ThreadEvent } from '../../shared/types/thread'

/**
 * OXE-515: every Codex turn waited ~2 s on a CLI process that only checked the account, and the window's send waited
 * for the agent to start. The account answer is now cached and the window's send answers once the prompt is saved.
 */

/** `claude auth status --json`: answers when its input ends, after `gate` opens. */
class StatusProcess implements AccountTransport {
  private data: (data: Uint8Array) => void = () => {}
  private closed: () => void = () => {}
  exitCode: number | null = null
  constructor(private readonly status: () => unknown, private readonly gate: Promise<void>) {}
  write() {}
  onData(listener: (data: Uint8Array) => void) { this.data = listener }
  onDiagnostic() {}
  onClose(listener: () => void) { this.closed = listener }
  endInput() { void this.gate.then(() => { this.data(Buffer.from(JSON.stringify(this.status()))); this.exitCode = 0; this.closed() }) }
  close = vi.fn(async () => {})
}
function accounts() {
  let now = 1_000_000_000, status: unknown = { loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' }
  let release: () => void = () => {}, gate = Promise.resolve()
  const spawned: string[][] = []
  const service = new NativeAccountService({
    // Native accounts are user-global: each folder has its own scope id, the same executable.
    resolve: async context => ({ id: `scope-${context.workspaceId}`, provider: 'claude', command: 'claude', cwd: `/repo/${context.workspaceId}` }),
    openExternal: vi.fn(), changed: vi.fn(),
    transport: (_command, args) => { spawned.push(args); return new StatusProcess(() => status, gate) }
  }, () => now)
  return {
    service, spawned,
    advance: (ms: number) => { now += ms },
    signOut: () => { status = { loggedIn: false } },
    hold: () => { gate = new Promise(resolve => { release = resolve }) },
    release: () => { release(); gate = Promise.resolve() },
    turn: (workspaceId = 'ws') => service.requireSubscription({ provider: 'claude', workspaceId })
  }
}
const settled = async <T>(promise: Promise<T>): Promise<boolean> => {
  let done = false
  void promise.then(() => { done = true }, () => { done = true })
  for (let i = 0; i < 20; i++) await Promise.resolve()
  return done
}

const databases: AppDatabase[] = []
afterEach(() => { for (const db of databases.splice(0)) db.close() })
function conversation(start: (emit: (event: ThreadEvent) => void) => Promise<void>) {
  const db = openInMemoryDatabase(); databases.push(db)
  db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('A', 'A', '/project-A', '1x1', 'builtin-claude')").run()
  const adapters: AgentConversationAdapter[] = []
  const factory = vi.fn(async () => {
    const adapter: AgentConversationAdapter = { capabilities: { resume: true, approvals: true, attachments: false, modelSelection: false },
      evidence: { transport: 'test', verified: 'fixture' },
      start: vi.fn(async (_context, emit) => start(emit)), send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), approve: vi.fn(async () => {}), dispose: vi.fn(async () => {}) }
    adapters.push(adapter); return adapter
  })
  const manager = new ThreadManager(db, factory, vi.fn())
  const id = manager.create({ workspaceId: 'A', projectId: 'project-A', rootPath: '/project-A', provider: 'codex' }).thread.id
  return { manager, adapters, id }
}

describe('OxeChat turn start (OXE-515)', () => {
  it('a connected subscription is reused for the next turn without starting the CLI', async () => {
    const f = accounts()
    await f.turn('ws')
    expect(f.spawned).toHaveLength(1)
    // The next turns, in this folder and another one, start no process.
    await f.turn('ws'); await f.turn('other-folder')
    f.advance(ACCOUNT_FRESH_MS - 1)
    await f.turn('ws')
    expect(f.spawned).toHaveLength(1)
    // The window's account read answers from the same cache, with its own scope.
    expect(await f.service.read({ provider: 'claude', workspaceId: 'other-folder' })).toMatchObject({ state: 'connected', method: 'subscription', scopeId: 'scope-other-folder' })
    expect(f.spawned).toHaveLength(1)
    await f.service.stop()
  })

  it('separates probes for distinct provider configuration directories', async () => {
    const transport = vi.fn(() => new StatusProcess(() => ({ loggedIn: true, authMethod: 'claude.ai' }), Promise.resolve()))
    const service = new NativeAccountService({
      resolve: async context => ({ id: context.workspaceId, provider: 'claude', command: 'claude', cwd: '/project',
        accountEnv: { CLAUDE_CONFIG_DIR: '/config/' + context.workspaceId } }),
      openExternal: vi.fn(), changed: vi.fn(), transport
    })
    await Promise.all(['a', 'b', 'a'].map(workspaceId => service.requireSubscription({ provider: 'claude', workspaceId })))
    expect(transport).toHaveBeenCalledTimes(2)
    await service.stop()
  })

  it('shares a pending background refresh across sixteen workspaces and a waiting cold reader', async () => {
    const f = accounts()
    await f.turn()
    f.advance(ACCOUNT_FRESH_MS + 1)
    f.hold()
    await Promise.all(Array.from({ length: 16 }, (_, i) => f.turn(String(i))))
    expect(f.spawned).toHaveLength(2)
    f.advance(ACCOUNT_USABLE_MS)
    const waiting = f.turn('cold')
    expect(await settled(waiting)).toBe(false)
    expect(f.spawned).toHaveLength(2)
    f.release()
    await waiting
    await f.service.stop()
  })

  it('cannot reuse an account check invalidated while in flight', async () => {
    const f = accounts()
    f.hold()
    const pending = f.turn()
    expect(await settled(pending)).toBe(false)
    f.service.forget('claude')
    f.release()
    await expect(pending).rejects.toThrow()
    await f.turn()
    expect(f.spawned).toHaveLength(2)
    await f.service.stop()
  })

  it('an old check answers at once and is refreshed in the background', async () => {
    const f = accounts()
    await f.turn()
    f.advance(ACCOUNT_FRESH_MS + 1)
    f.hold()
    // The turn does not wait for the check it starts.
    expect(await settled(f.turn())).toBe(true)
    expect(f.spawned).toHaveLength(2)
    // A second turn while that check runs starts no other one.
    expect(await settled(f.turn())).toBe(true)
    expect(f.spawned).toHaveLength(2)
    f.release()
    await vi.waitFor(async () => expect(await settled(f.turn())).toBe(true))
    expect(f.spawned).toHaveLength(2)
    // Past the usable age the turn waits for a real check.
    f.advance(ACCOUNT_USABLE_MS + 1)
    f.hold()
    const late = f.turn()
    expect(await settled(late)).toBe(false)
    f.release()
    await late
    expect(f.spawned).toHaveLength(3)
    // A background check that finds the account signed out is what the next turn sees.
    f.advance(ACCOUNT_FRESH_MS + 1)
    f.signOut()
    await f.turn()
    await vi.waitFor(() => expect(f.spawned).toHaveLength(4))
    await vi.waitFor(() => expect(f.turn()).rejects.toThrow('THREAD_AUTH_REQUIRED'))
    await f.service.stop()
  })

  it('a turn that fails on authentication makes the next turn check the account again', async () => {
    const f = accounts()
    await f.turn()
    expect(f.spawned).toHaveLength(1)
    // Another failure keeps the cached answer.
    forgetOnAuthFailure(f.service, 'claude', { type: 'completed', failure: { code: 'network' } })
    forgetOnAuthFailure(f.service, 'codex', { type: 'completed', failure: { code: 'authentication' } })
    await f.turn()
    expect(f.spawned).toHaveLength(1)
    forgetOnAuthFailure(f.service, 'claude', { type: 'completed', failure: { code: 'authentication' } })
    f.signOut()
    await expect(f.turn()).rejects.toThrow('THREAD_AUTH_REQUIRED')
    expect(f.spawned).toHaveLength(2)
    await f.service.stop()
  })

  it("the window's send answers once the prompt is saved, before the agent starts", async () => {
    let open: () => void = () => {}
    const starting = new Promise<void>(resolve => { open = resolve })
    const f = conversation(async emit => { await starting; emit({ type: 'session', nativeSessionId: 'native-1' }) })
    await f.manager.send(f.id, 'Explain the flow', [], undefined, true)
    const snapshot = f.manager.read(f.id)
    expect(snapshot.thread.status).toBe('running')
    expect(snapshot.events).toContainEqual(expect.objectContaining({ type: 'message', role: 'user', text: 'Explain the flow' }))
    await vi.waitFor(() => expect(f.adapters).toHaveLength(1))
    expect(f.adapters[0].send).not.toHaveBeenCalled()
    open()
    await vi.waitFor(() => expect(f.adapters[0].send).toHaveBeenCalledWith(expect.stringContaining('Explain the flow'), undefined))
    // A second send while the turn runs is queued, as before.
    await f.manager.send(f.id, 'And then?', [], undefined, true)
    expect(f.manager.read(f.id).thread.queue).toMatchObject([{ text: 'And then?', state: 'queued' }])
    await f.manager.stop()
  })

  it("a launch failure after the window's send ends the turn as failed in the conversation", async () => {
    const f = conversation(async () => { await new Promise(resolve => setTimeout(resolve, 5)); throw new Error('spawn codex ENOENT') })
    await expect(f.manager.send(f.id, 'Hello', [], undefined, true)).resolves.toBeUndefined()
    await vi.waitFor(() => expect(f.manager.read(f.id).thread.status).toBe('failed'))
    expect(f.manager.read(f.id).events.at(-1)).toMatchObject({ type: 'completed', status: 'failed' })
    expect(f.manager.read(f.id).turns?.at(-1)?.status).toBe('failed')
    // Without `accept` (remote, MCP, queue) the send still waits and reports the failure.
    await expect(f.manager.send(f.id, 'Again')).rejects.toThrow(/Agent Settings|folder no longer exists/)
    // A refusal before the prompt is saved still reaches the window.
    await expect(f.manager.send(f.id, '', [], undefined, true)).rejects.toThrow()
    await f.manager.stop()
  })
})
