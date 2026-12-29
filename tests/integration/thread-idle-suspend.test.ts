import { afterEach, describe, expect, it, vi } from 'vitest'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { pressureSweep, suspendIdle, type IdleHost } from '../../electron/main/services/conversation/thread-idle'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import type { AgentConversationAdapter, ThreadEvent, ThreadProvider } from '../../shared/types/thread'

const databases: AppDatabase[] = []
afterEach(() => { for (const db of databases.splice(0)) db.close() })

const LATER = 16 * 60_000

function fixture(db = openInMemoryDatabase()) {
  if (!databases.includes(db)) databases.push(db)
  db.prepare("INSERT OR IGNORE INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('A', 'A', '/project-A', '1x1', 'builtin-claude')").run()
  const callbacks: ((event: ThreadEvent) => void)[] = []
  const adapters: AgentConversationAdapter[] = []
  const starts: (string | null)[] = []
  const factory = vi.fn(async () => {
    const adapter: AgentConversationAdapter = {
      evidence: { transport: 'idle-test', verified: 'fixture' },
      capabilities: { resume: true, approvals: true, attachments: false, modelSelection: false },
      start: vi.fn(async (context, emit) => { starts.push(context.nativeSessionId); callbacks.push(emit); if (!context.nativeSessionId) emit({ type: 'session', nativeSessionId: 'native-' + starts.length }) }),
      send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), approve: vi.fn(async () => {}), dispose: vi.fn(async () => {}) }
    adapters.push(adapter); return adapter
  })
  const manager = new ThreadManager(db, factory, vi.fn())
  vi.spyOn((manager as unknown as { turns: { workingState: () => Promise<undefined> } }).turns, 'workingState').mockResolvedValue(undefined)
  const create = (provider: ThreadProvider = 'claude') => manager.create({ workspaceId: 'A', projectId: 'project-A', rootPath: '/project-A', provider }).thread.id
  /** Sends one message and lets the provider finish the turn. */
  const turn = async (id: string, text = 'Hello') => {
    await manager.send(id, text)
    callbacks.at(-1)!({ type: 'completed', status: 'completed' })
    await vi.waitFor(() => expect(manager.read(id).thread.status).toBe('idle'))
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  return { db, manager, factory, adapters, callbacks, starts, create, turn }
}

describe('idle conversation suspension', () => {
  it('isolates idle sessions, pending work and resume IDs across simultaneous providers', async () => {
    const f = fixture()
    try {
      const claude = f.create(), codex = f.create('codex'), other = f.create('antigravity')
      for (const id of [claude, codex, other]) await f.turn(id)
      f.adapters[1].hasPendingBackground = () => true
      const later = Date.now() + LATER
      expect(await f.manager.suspendIdle(later)).toEqual([claude, other])
      expect(f.adapters[1].dispose).not.toHaveBeenCalled()
      f.adapters[1].hasPendingBackground = () => false
      expect(await f.manager.suspendIdle(later)).toEqual([codex])
      expect(await f.manager.suspendIdle(later)).toEqual([])
      for (const adapter of f.adapters) expect(adapter.dispose).toHaveBeenCalledOnce()
      for (const id of [other, claude, codex]) await f.turn(id)
      expect(f.starts).toEqual([null, null, null, 'native-3', 'native-1', 'native-2'])
    } finally { await f.manager.stop() }
  })

  it('requires two consecutive low samples and forgets a recovery or a long pause', () => {
    const sweep = pressureSweep()
    expect(sweep(0, true)).toBe(false)
    expect(sweep(60_000, true)).toBe(true)
    expect(sweep(120_000, false)).toBe(false)
    expect(sweep(180_000, true)).toBe(false)
    expect(sweep(360_000, true)).toBe(false)
    expect(sweep(420_000, true)).toBe(true)
  })

  it('under pressure releases one resumable idle agent and respects holds and explicit settings', async () => {
    const f = fixture()
    const host = (f.manager as unknown as { idleHost(): IdleHost }).idleHost()
    const ids = [f.create(), f.create(), f.create(), f.create()]
    try {
      for (const id of ids) await f.turn(id)
      f.adapters[0].hasPendingBackground = () => true
      f.adapters[1].capabilities.resume = false
      const now = Date.now()
      expect(await suspendIdle(host, now + 240_000, true)).toEqual([])
      expect(await suspendIdle(host, now + 360_000)).toEqual([])
      expect(await suspendIdle(host, now + 360_000, true)).toEqual([ids[2]])
      expect(f.adapters[2].dispose).toHaveBeenCalledOnce()
      expect(f.adapters[3].dispose).not.toHaveBeenCalled()
      f.manager.setIdleSuspendMinutes(15)
      expect(await suspendIdle(host, now + 420_000, true)).toEqual([])
      f.manager.setIdleSuspendMinutes(0)
      expect(await suspendIdle(host, now + LATER, true)).toEqual([])
      await f.turn(ids[2])
      expect(f.starts.at(-1)).toBe('native-3')
    } finally { await f.manager.stop() }
  })

  it('does not keep a CLI alive through native heartbeats, monitor polls or a read', async () => {
    const f = fixture(), id = f.create()
    await f.turn(id)
    const before = f.manager.idleDiagnostics()[0]
    expect(before).toMatchObject({ threadId: id, reason: 'recent', lastActivitySource: 'provider' })
    const later = before.lastActivityAt! + 15 * 60_000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later - 1)
    try {
      f.callbacks[0]({ type: 'native-signal', at: Date.now() })
      expect(f.manager.read(id).thread.connection?.lastNativeSignalAt).toBe(later - 1)
      const read = vi.spyOn(f.manager, 'read')
      expect(f.manager.idleDiagnostics()).toEqual([before])
      expect(f.manager.idleDiagnostics(later)).toEqual([{ ...before, reason: 'eligible' }])
      expect(read).not.toHaveBeenCalled()
      expect(await f.manager.suspendIdle(later)).toEqual([id])
      expect(f.manager.idleDiagnostics()).toEqual([])
    } finally { clock.mockRestore(); await f.manager.stop() }
  })

  it('forgets retained connection diagnostics only for a deleted conversation', async () => {
    const f = fixture()
    const { sessions } = f.manager as unknown as { sessions: { get(id: string): unknown } }
    const id = f.create(), retained = f.create()
    try {
      await f.turn(id)
      await f.turn(retained)
      expect(sessions.get(id)).toBeDefined()
      expect(sessions.get(retained)).toBeDefined()
      await f.manager.command(id, '/delete confirm')
      expect(sessions.get(id)).toBeUndefined()
      expect(sessions.get(retained)).toBeDefined()
    } finally { await f.manager.stop() }
  })

  it('holds unprojected background work, then closes five idle chats without a second close', async () => {
    const f = fixture()
    const ids = Array.from({ length: 5 }, () => f.create())
    for (const id of ids) await f.turn(id)
    const now = Date.now() + LATER
    let pending = true
    for (const adapter of f.adapters) adapter.hasPendingBackground = () => pending
    expect(await f.manager.suspendIdle(now)).toEqual([])
    expect(f.manager.idleDiagnostics(now).map(row => row.reason)).toEqual(ids.map(() => 'background'))
    pending = false
    expect(await f.manager.suspendIdle(now)).toEqual(ids)
    await f.manager.stop()
    for (const adapter of f.adapters) expect(adapter.dispose).toHaveBeenCalledOnce()
  })

  it('resumes once per send across thirty suspension cycles and rejects late callbacks', async () => {
    const f = fixture(), id = f.create()
    try {
      for (let cycle = 0; cycle < 30; cycle++) {
        await f.turn(id)
        if (cycle) f.callbacks[cycle - 1]({ type: 'subagent', id: 'late', action: 'stale', state: 'running', receiverThreadIds: ['late'], agents: [] })
        expect(await f.manager.suspendIdle(Date.now() + LATER)).toEqual([id])
        expect(f.adapters[cycle].dispose).toHaveBeenCalledOnce()
        expect(f.adapters[cycle].send).toHaveBeenCalledOnce()
      }
      expect(f.starts).toEqual([null, ...Array(29).fill('native-1')])
    } finally { await f.manager.stop() }
  }, 30_000)

  it('does not mark a failed close as a successful suspension', async () => {
    const f = fixture(), id = f.create()
    await f.turn(id)
    vi.mocked(f.adapters[0].dispose).mockRejectedValueOnce(Error('close failure'))
    expect(await f.manager.suspendIdle(Date.now() + LATER)).toEqual([])
    expect(f.manager.read(id).thread.connection?.suspendedAt).toBeUndefined()
    await f.manager.stop()
  })

  it('drains an already detached idle adapter before shutdown returns', async () => {
    const f = fixture()
    const id = f.create()
    await f.turn(id)
    let release!: () => void
    vi.mocked(f.adapters[0].dispose).mockReturnValueOnce(new Promise<void>(resolve => { release = resolve }))
    const sweep = f.manager.suspendIdle(Date.now() + LATER)
    expect(f.adapters[0].dispose).toHaveBeenCalledOnce()
    expect(f.manager.idleDiagnostics()).toEqual([{ threadId: id, reason: 'closing' }])
    let stopped = false
    const stop = f.manager.stop().then(() => { stopped = true })
    try {
      await new Promise(resolve => setImmediate(resolve))
      expect(stopped).toBe(false)
    } finally {
      release()
      await Promise.all([sweep, stop])
    }
    expect(f.adapters[0].dispose).toHaveBeenCalledOnce()
  })

  it('does not dispose an adapter twice when another sweep finishes first', async () => {
    const f = fixture()
    const first = f.create(), second = f.create()
    await f.turn(first)
    await f.turn(second)
    let release!: () => void
    const closing = new Promise<void>(resolve => { release = resolve })
    vi.mocked(f.adapters[0].dispose).mockReturnValueOnce(closing)
    const now = Date.now() + LATER
    const sweep = f.manager.suspendIdle(now)
    try {
      expect(await f.manager.suspendIdle(now)).toEqual([second])
      // Reconnect and become idle again before the first sweep resumes.
      await f.turn(second)
    } finally { release() }
    expect(await sweep).toEqual([first])
    expect(f.adapters[1].dispose).toHaveBeenCalledOnce()
    expect(f.adapters[2].dispose).not.toHaveBeenCalled()
    await f.manager.stop()
  })

  it('closes the agent process of an idle conversation and resumes the same session with the next message', async () => {
    const f = fixture(), id = f.create()
    await f.turn(id)
    expect(await f.manager.suspendIdle(Date.now() + 60_000)).toEqual([])
    expect(await f.manager.suspendIdle(Date.now() + LATER)).toEqual([id])
    expect(f.adapters[0].dispose).toHaveBeenCalledOnce()
    const thread = f.manager.read(id).thread
    expect(thread.connection).toMatchObject({ state: 'closed' })
    expect(thread.connection?.suspendedAt).toBeTypeOf('number')
    expect(thread.nativeSessionId).toBe('native-1')

    await f.turn(id, 'Follow-up')
    expect(f.factory).toHaveBeenCalledTimes(2)
    expect(f.starts).toEqual([null, 'native-1'])
    expect(f.manager.read(id).thread.connection?.suspendedAt).toBeUndefined()
    await f.manager.stop()
  })

  it('keeps the process while a turn runs, a task runs in the background, input is queued or a grant lives in the session', async () => {
    const f = fixture()
    const running = f.create()
    await f.manager.send(running, 'Long task')
    expect(await f.manager.suspendIdle(Date.now() + LATER)).toEqual([])

    const background = f.create()
    await f.turn(background)
    f.callbacks.at(-1)!({ type: 'subagent', id: 'task', action: 'Background command', state: 'running', receiverThreadIds: ['task'], agents: [] })

    const granted = f.create()
    await f.manager.send(granted, 'Request approval')
    f.callbacks.at(-1)!({ type: 'approval', id: 'request-1', title: 'Approve command', detail: 'npm test' })
    await f.manager.respond(granted, 'request-1', { decision: 'acceptForSession' })
    expect(f.adapters.at(-1)!.approve).toHaveBeenCalledWith('request-1', 'accept')
    f.callbacks.at(-1)!({ type: 'approval-resolved', id: 'request-1' })
    f.callbacks.at(-1)!({ type: 'completed', status: 'completed' })
    await vi.waitFor(() => expect(f.manager.read(granted).thread.status).toBe('idle'))

    expect(await f.manager.suspendIdle(Date.now() + LATER)).toEqual([])
    expect(f.adapters.every(adapter => !vi.mocked(adapter.dispose).mock.calls.length)).toBe(true)
    await f.manager.stop()
  })

  it('stores the idle limit, refuses other values and never suspends when it is off', async () => {
    const f = fixture(), id = f.create()
    expect(f.manager.idleSuspendMinutes()).toBe(15)
    expect(() => f.manager.setIdleSuspendMinutes(7)).toThrow('Choose one of')
    expect(f.manager.setIdleSuspendMinutes(0)).toBe(0)
    await f.turn(id)
    expect(await f.manager.suspendIdle(Date.now() + 24 * 60 * 60_000)).toEqual([])
    f.manager.setIdleSuspendMinutes(5)
    expect(await f.manager.suspendIdle(Date.now() + 6 * 60_000)).toEqual([id])
    await f.manager.stop()
  })

  it('does not show a suspended conversation as suspended after a restart', async () => {
    const first = fixture(), id = first.create()
    await first.turn(id)
    await first.manager.suspendIdle(Date.now() + LATER)
    await first.manager.stop()
    const second = fixture(first.db)
    expect(second.manager.read(id).thread.connection?.suspendedAt).toBeUndefined()
    await second.manager.stop()
  })
})
