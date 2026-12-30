// @vitest-environment node
import { channel } from 'node:diagnostics_channel'
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ipcState = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  sent: [] as Array<{ channel: string; payload: unknown }>,
  accountResolvers: [] as Array<(ctx: import('../../shared/types/agentAuth').AgentAccountContext) => Promise<import('../../electron/main/services/conversation/native-account.service').NativeAuthScope>>,
  accountChangedCallbacks: [] as Array<(status: import('../../shared/types/agentAuth').AgentAccountSnapshot) => void>
}))

vi.mock('electron', () => {
  const win = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (channel: string, payload: unknown) => { ipcState.sent.push({ channel, payload }) }
    }
  }
  return {
    app: {
      getVersion: () => '1.6.1',
      getPath: () => tmpdir(),
      getAppPath: () => tmpdir(),
      isPackaged: false,
      on: vi.fn(),
      once: vi.fn()
    },
    ipcMain: {
      handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
        ipcState.handlers.set(channel, handler)
      },
      on: vi.fn(),
      once: vi.fn(),
      removeHandler: vi.fn()
    },
    BrowserWindow: {
      getAllWindows: () => [win],
      fromWebContents: () => win
    },
    dialog: {}
  }
})

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const mockedSpawn = vi.fn()
  return { ...actual, default: { ...actual, spawn: mockedSpawn }, spawn: mockedSpawn }
})

vi.mock('../../electron/main/services/conversation/native-account.service', async importOriginal => {
  const actual = await importOriginal<typeof import('../../electron/main/services/conversation/native-account.service')>()
  return {
    ...actual,
    NativeAccountService: class extends actual.NativeAccountService {
      constructor(...args: ConstructorParameters<typeof actual.NativeAccountService>) {
        super(...args)
        ipcState.accountResolvers.push(args[0].resolve)
        ipcState.accountChangedCallbacks.push(args[0].changed)
      }
    }
  }
})

import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { continueThreadOnAccount, switchThreadAccount } from '../../electron/main/services/conversation/thread-account-failover'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import { createThreadManager } from '../../electron/main/services/conversation/thread-runtime'
import { createThreadSideChats } from '../../electron/main/services/conversation/thread-side-runtime'
import { ProviderAccountsService } from '../../electron/main/services/conversation/provider-accounts.service'
import type { NativeAccountService } from '../../electron/main/services/conversation/native-account.service'
import { registerThreadIpc } from '../../electron/main/ipc/thread.ipc'
import { createOxeApi, type PreloadIpc } from '../../electron/preload/api'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import type { AgentConversationAdapter, ConversationThread, ThreadEvent, ThreadSnapshot } from '../../shared/types/thread'
import { removeTempDir } from '../helpers/removeTempDir'

const cleanups: Array<() => unknown> = []

beforeEach(() => {
  ipcState.handlers.clear()
  ipcState.sent.length = 0
  ipcState.accountResolvers.length = 0
  ipcState.accountChangedCallbacks.length = 0
  vi.mocked(spawn).mockReset()
})

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const step of cleanups.splice(0).reverse()) await step()
})

function sampleSnapshot(overrides: Partial<ConversationThread> = {}, events?: ThreadEvent[]): ThreadSnapshot {
  const defaultEvents: ThreadEvent[] = events ?? [
    { type: 'message', id: 'u1', role: 'user', text: 'Use Bearer secret-token-abc to debug OAuth refresh' },
    { type: 'message', id: 'a1', role: 'assistant', text: 'Located the retry loop in src/auth.ts.' },
    { type: 'completed', status: 'failed', error: 'Quota exceeded', errorCode: 'usage' }
  ]
  return {
    thread: {
      id: 'thread-1',
      workspaceId: 'thread:proj-1',
      projectId: 'proj-1',
      rootPath: '/repo/project',
      ownedWorktree: { path: '/repo/wt-1', branch: 'feat/multi-account', projectRoot: '/repo/project', baseSha: 'abc123', createdAt: 10 },
      provider: 'claude',
      accountId: 'work-claude-11111111',
      nativeSessionId: 'native-sess-a',
      forkFromNativeSessionId: 'old-parent-sess',
      title: 'Fix OAuth refresh',
      pinned: true,
      status: 'failed',
      lastFailureCode: 'usage',
      queuePause: { reason: 'failed', since: 50, turnId: 't1' },
      model: 'claude-opus-4-6',
      access: 'workspace-write',
      mode: 'acceptEdits',
      customAgentId: 'reviewer',
      createdAt: 1,
      updatedAt: 2,
      generation: 3,
      ...overrides
    },
    events: defaultEvents
  }
}

describe('Onda 2B — continueThreadOnAccount & switchThreadAccount', () => {
  it('continues a quota-failed thread on another account in-place with redacted pendingForkContext', () => {
    const source = sampleSnapshot()
    const next = continueThreadOnAccount({
      snapshot: source,
      targetAccountId: 'personal-claude-22222222',
      now: 12345
    })

    // Input snapshot is never mutated.
    expect(source.thread.accountId).toBe('work-claude-11111111')
    expect(source.thread.nativeSessionId).toBe('native-sess-a')

    // Keeps same thread ID, history, worktree, and config.
    expect(next.thread.id).toBe('thread-1')
    expect(next.events).toEqual(source.events)
    expect(next.thread.rootPath).toBe('/repo/project')
    expect(next.thread.ownedWorktree).toEqual(source.thread.ownedWorktree)
    expect(next.thread.model).toBe('claude-opus-4-6')
    expect(next.thread.access).toBe('workspace-write')
    expect(next.thread.mode).toBe('acceptEdits')
    expect(next.thread.customAgentId).toBe('reviewer')

    // Resets native session + failure state and binds target account.
    expect(next.thread.provider).toBe('claude')
    expect(next.thread.accountId).toBe('personal-claude-22222222')
    expect(next.thread.nativeSessionId).toBeNull()
    expect(next.thread.forkFromNativeSessionId).toBeUndefined()
    expect(next.thread.status).toBe('idle')
    expect(next.thread.lastFailureCode).toBeUndefined()
    expect(next.thread.queuePause).toBeUndefined()
    expect(next.thread.generation).toBe(4)
    expect(next.thread.updatedAt).toBe(12345)

    // Redacted continuation brief is populated for the next turn.
    expect(next.thread.pendingForkContext).toContain('[OXESpace Forked Conversation Context]')
    expect(next.thread.pendingForkContext).toContain('Located the retry loop in src/auth.ts.')
    expect(next.thread.pendingForkContext).not.toContain('secret-token-abc')
  })

  it('supports cross-provider failover when targetProvider differs', () => {
    const source = sampleSnapshot({ agentProfileId: 'claude-custom' })
    const next = continueThreadOnAccount({
      snapshot: source,
      targetAccountId: 'team-codex-33333333',
      targetProvider: 'codex'
    })

    expect(next.thread.id).toBe('thread-1')
    expect(next.thread.provider).toBe('codex')
    expect(next.thread.accountId).toBe('team-codex-33333333')
    expect(next.thread.agentProfileId).toBeUndefined()
    expect(next.thread.nativeSessionId).toBeNull()
    expect(next.thread.pendingForkContext).toContain('Located the retry loop in src/auth.ts.')
  })

  it('switchThreadAccount resets nativeSessionId and sets pendingForkContext only when switching away from an active native session', () => {
    // Fresh thread without nativeSessionId -> just updates accountId.
    const fresh = sampleSnapshot({ nativeSessionId: null, forkFromNativeSessionId: undefined, accountId: null }, [])
    const switchedFresh = switchThreadAccount(fresh, 'work-claude-11111111')
    expect(switchedFresh.thread.accountId).toBe('work-claude-11111111')
    expect(switchedFresh.thread.nativeSessionId).toBeNull()
    expect(switchedFresh.thread.pendingForkContext).toBeUndefined()

    // Same account -> keeps nativeSessionId intact.
    const existing = sampleSnapshot({ accountId: 'work-claude-11111111', nativeSessionId: 'sess-keep' })
    const same = switchThreadAccount(existing, 'work-claude-11111111')
    expect(same.thread.nativeSessionId).toBe('sess-keep')
    expect(same.thread.pendingForkContext).toBeUndefined()

    // Different account with an existing nativeSessionId -> clears nativeSessionId & sets brief.
    const switched = switchThreadAccount(existing, 'personal-claude-22222222')
    expect(switched.thread.accountId).toBe('personal-claude-22222222')
    expect(switched.thread.nativeSessionId).toBeNull()
    expect(switched.thread.forkFromNativeSessionId).toBeUndefined()
    expect(switched.thread.pendingForkContext).toContain('Located the retry loop in src/auth.ts.')
  })
})

describe('Onda 2B — ThreadManager.continueOnAccount & switchAccount lifecycle', () => {
  function setupManager() {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-failover-mgr-')))
    cleanups.push(() => removeTempDir(root))
    const db = openInMemoryDatabase()
    cleanups.push(() => db.close())

    const seenAccounts: Array<string | null | undefined> = []
    const sentPrompts: string[] = []
    const startedNativeSessions: Array<string | null> = []
    const disposedAdapters: number[] = []
    let turnNumber = 0
    let failFirstTurnWithQuota = false
    let held: { entered: () => void; released: Promise<void> } | undefined

    const factory = vi.fn(async (thread: ConversationThread) => {
      seenAccounts.push(thread.accountId)
      const adapterIndex = seenAccounts.length
      let emitRef: ((event: ThreadEvent) => void) | null = null
      const adapter: AgentConversationAdapter = {
        capabilities: { resume: true, approvals: true, attachments: false, modelSelection: true },
        evidence: { transport: 'test', verified: 'fixture' },
        start: vi.fn(async (ctx, emit) => {
          startedNativeSessions.push(ctx.nativeSessionId)
          emitRef = emit
        }),
        send: vi.fn(async (text: string) => {
          turnNumber += 1
          sentPrompts.push(text)
          if (held) {
            const turn = held
            held = undefined
            turn.entered()
            await turn.released
            emitRef?.({ type: 'completed', status: 'completed' })
            return
          }
          emitRef?.({ type: 'session', nativeSessionId: `native-sess-${adapterIndex}` })
          if (turnNumber === 1 && failFirstTurnWithQuota) {
            emitRef?.({ type: 'message', id: 'a-quota', role: 'assistant', text: 'Halfway through refactoring auth.' })
            emitRef?.({
              type: 'completed',
              status: 'failed',
              error: 'Usage limit reached',
              errorCode: 'usage',
              failure: { id: 'f1', occurredAt: Date.now(), code: 'usage', message: 'Usage limit reached' }
            })
            return
          }
          emitRef?.({ type: 'message', id: `a-${turnNumber}`, role: 'assistant', text: `Reply on ${thread.accountId ?? 'default'}` })
          emitRef?.({ type: 'completed', status: 'completed' })
        }),
        interrupt: vi.fn(async () => {}),
        approve: vi.fn(async () => {}),
        dispose: vi.fn(async () => { disposedAdapters.push(adapterIndex) })
      }
      return adapter
    })

    const notifyChanged = vi.fn()
    const manager = new ThreadManager(db, factory, notifyChanged)
    cleanups.push(() => manager.stop())
    vi.spyOn((manager as unknown as { turns: { workingState: () => Promise<undefined> } }).turns, 'workingState').mockResolvedValue(undefined)
    vi.spyOn((manager as unknown as { checkpoints: { begin: () => Promise<string> } }).checkpoints, 'begin').mockRejectedValue(new Error('not a git repo'))

    return {
      root, db, manager, factory, notifyChanged,
      seenAccounts, sentPrompts, startedNativeSessions, disposedAdapters,
      setFailFirstTurnWithQuota: (val: boolean) => { failFirstTurnWithQuota = val },
      holdNextTurn: () => {
        let entered!: () => void
        let release!: () => void
        const started = new Promise<void>(resolve => { entered = resolve })
        const released = new Promise<void>(resolve => { release = resolve })
        held = { entered, released }
        return { started, release }
      }
    }
  }

  it('disposes old idle adapter, persists failover, notifies listeners, and prepends context brief on next turn', async () => {
    const ctx = setupManager()
    ctx.setFailFirstTurnWithQuota(true)

    const created = ctx.manager.create({ workspaceId: 'ws-1', projectId: 'proj-1', rootPath: ctx.root, provider: 'claude' })
    const threadId = created.thread.id
    await ctx.manager.switchAccount(threadId, 'acct-a')
    expect(ctx.manager.read(threadId).thread.accountId).toBe('acct-a')

    // Turn 1 hits quota failure on acct-a.
    await ctx.manager.send(threadId, 'Refactor session store')
    expect(ctx.manager.read(threadId).thread.status).toBe('failed')
    expect(ctx.manager.read(threadId).thread.nativeSessionId).toBe('native-sess-1')

    const listener = vi.fn()
    ctx.manager.subscribe(threadId, listener)
    const callsBefore = ctx.notifyChanged.mock.calls.length

    // Quota failover to acct-b while thread is failed.
    const failedOver = await ctx.manager.continueOnAccount(threadId, 'acct-b')
    expect(failedOver.thread.id).toBe(threadId)
    expect(failedOver.thread.accountId).toBe('acct-b')
    expect(failedOver.thread.nativeSessionId).toBeNull()
    expect(failedOver.thread.status).toBe('idle')
    expect(failedOver.thread.pendingForkContext).toContain('Halfway through refactoring auth.')
    expect(ctx.disposedAdapters).toEqual([1])
    expect(listener).toHaveBeenCalledWith(threadId)
    expect(ctx.notifyChanged.mock.calls.length).toBeGreaterThan(callsBefore)

    // Verify persisted in SQLite.
    const row = ctx.db.prepare('SELECT data_json FROM conversation_threads WHERE id = ?').get(threadId) as { data_json: string }
    expect(JSON.parse(row.data_json)).toMatchObject({ accountId: 'acct-b', nativeSessionId: null, status: 'idle' })

    // Turn 2 opens a clean session on acct-b and automatically prepends pendingForkContext!
    await ctx.manager.send(threadId, 'Continue finishing the refactor')
    expect(ctx.seenAccounts).toEqual(['acct-a', 'acct-b'])
    expect(ctx.startedNativeSessions).toEqual([null, null])
    expect(ctx.sentPrompts[1]).toContain('[OXESpace Forked Conversation Context]')
    expect(ctx.sentPrompts[1]).toContain('Halfway through refactoring auth.')
    expect(ctx.sentPrompts[1]).toContain('Continue finishing the refactor')
    expect(ctx.manager.read(threadId).thread.pendingForkContext).toBeUndefined()
    expect(ctx.manager.read(threadId).thread.nativeSessionId).toBe('native-sess-2')
  })

  it('refuses continueOnAccount and switchAccount while the conversation is actively running', async () => {
    const ctx = setupManager()
    const created = ctx.manager.create({ workspaceId: 'ws-1', projectId: 'proj-1', rootPath: ctx.root, provider: 'claude' })
    const threadId = created.thread.id

    const turn = ctx.holdNextTurn()
    const inFlight = ctx.manager.send(threadId, 'Long running task')
    try {
      // Synchronize with the adapter, independent of the time spent preparing the prompt.
      await Promise.race([turn.started, inFlight.then(() => { throw Error('Turn ended before the adapter was held') })])
      expect(ctx.manager.read(threadId).thread.status).toBe('running')
      await expect(ctx.manager.continueOnAccount(threadId, 'acct-b')).rejects.toThrow(/running/i)
      await expect(ctx.manager.switchAccount(threadId, 'acct-b')).rejects.toThrow(/running/i)
    } finally {
      turn.release()
      await inFlight
    }
    await expect(ctx.manager.switchAccount(threadId, 'acct-b')).resolves.toMatchObject({ thread: { accountId: 'acct-b' } })
  })
})

describe('Onda 2B — accountEnv propagation in thread-runtime & thread-side-runtime', () => {
  function fakeChildProcess() {
    const child = Object.assign(new EventEmitter(), {
      pid: 4321,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null
    })
    return child as typeof child & ChildProcessWithoutNullStreams
  }

  it('passes isolated accountEnv to AgentProcessTransport and forwards thread.accountId to requireSubscription and forget', async () => {
    const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-rt-acct-')))
    cleanups.push(() => removeTempDir(temp))
    const db = openInMemoryDatabase()
    cleanups.push(() => db.close())

    const providerAccounts = new ProviderAccountsService(db, { accountsRoot: join(temp, 'accounts') })
    const workClaude = providerAccounts.create({ provider: 'claude', label: 'Work Claude' })
    const workClaudeDir = providerAccounts.resolveConfigDir('claude', workClaude.id)!

    // Point the claude agent profile at an existing file so AgentProcessTransport resolves it.
    db.prepare('UPDATE agent_profiles SET command = ? WHERE provider = ?').run(resolve('package.json'), 'claude')

    const child = fakeChildProcess()
    vi.mocked(spawn).mockImplementation(() => {
      // Respond to Claude initialize control request and then emit an auth failure so forget() fires.
      child.stdin.on('data', (buf: Buffer) => {
        const text = buf.toString('utf8')
        if (text.includes('"initialize"')) {
          child.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'initialize' } }) + '\n')
        } else if (text.includes('"type":"user"')) {
          child.stdout.write(JSON.stringify({ type: 'result', is_error: true, result: 'Authentication failed: please sign in' }) + '\n')
        }
      })
      return child
    })
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-must-be-stripped')

    const accountsMock = {
      requireSubscription: vi.fn(async () => {}),
      forget: vi.fn()
    } as unknown as NativeAccountService

    const manager = createThreadManager(
      db,
      accountsMock,
      {
        bridge: join(temp, 'bridge.cjs'),
        prepare: async () => ({ OXESPACE_EXECUTION_ID: 'exec-1', OXESPACE_EXECUTION_TOKEN: 'tok-1', OXESPACE_MCP_PORT: '1234', OXESPACE_MCP_TOKEN: 'mcp-tok' }),
        end: () => {}
      },
      undefined,
      providerAccounts
    )
    cleanups.push(() => manager.stop())
    vi.spyOn((manager as unknown as { turns: { workingState: () => Promise<undefined> } }).turns, 'workingState').mockResolvedValue(undefined)
    vi.spyOn((manager as unknown as { checkpoints: { begin: () => Promise<string> } }).checkpoints, 'begin').mockRejectedValue(new Error('not a git repo'))

    const thread = manager.create({ workspaceId: 'thread:p1', projectId: 'p1', rootPath: temp, provider: 'claude' })
    await manager.switchAccount(thread.thread.id, workClaude.id)
    const telemetry = channel('oxespace.chat.launch')
    const records: unknown[] = []
    const capture = (record: unknown) => { records.push(record) }
    telemetry.subscribe(capture)
    try {
      await manager.send(thread.thread.id, 'Hello isolated account')
    } finally {
      telemetry.unsubscribe(capture)
    }
    const marks = records as { stage: string }[]
    const stages = ['mcpPrepareStart', 'mcpPrepareEnd', 'managedStart', 'managedEnd', 'adapterStart', 'adapterReady']
    expect(marks.map(mark => mark.stage).filter(stage => stages.includes(stage))).toEqual(stages)
    for (const mark of marks) {
      expect(Object.keys(mark).sort()).toEqual(['elapsedMs', 'id', 'provider', 'sequence', 'stage'])
    }

    // requireSubscription received the thread's accountId.
    expect(accountsMock.requireSubscription).toHaveBeenCalledWith({
      provider: 'claude',
      workspaceId: 'thread:p1',
      threadId: thread.thread.id,
      accountId: workClaude.id
    })

    // Spawned process received CLAUDE_CONFIG_DIR for workClaude and stripped ANTHROPIC_API_KEY.
    expect(vi.mocked(spawn)).toHaveBeenCalled()
    const spawnedEnv = vi.mocked(spawn).mock.calls[0]?.[2]?.env
    expect(spawnedEnv?.CLAUDE_CONFIG_DIR).toBe(workClaudeDir)
    expect(spawnedEnv).not.toHaveProperty('ANTHROPIC_API_KEY')

    // Authentication failure called accounts.forget with provider + thread.accountId.
    await vi.waitFor(() => expect(accountsMock.forget).toHaveBeenCalledWith('claude', workClaude.id))
    child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy()
  })

  it('passes thread accountEnv into side chat AgentProcessTransport', async () => {
    const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-side-acct-')))
    cleanups.push(() => removeTempDir(temp))
    const db = openInMemoryDatabase()
    cleanups.push(() => db.close())

    const providerAccounts = new ProviderAccountsService(db, { accountsRoot: join(temp, 'accounts') })
    const workAgy = providerAccounts.create({ provider: 'antigravity', label: 'Work Agy' })
    const workAgyDir = providerAccounts.resolveConfigDir('antigravity', workAgy.id)!

    db.prepare('UPDATE agent_profiles SET command = ? WHERE provider = ?').run(resolve('package.json'), 'antigravity')

    const child = fakeChildProcess()
    child.stdin.on('finish', () => { (child as unknown as { exitCode: number }).exitCode = 0 })
    vi.mocked(spawn).mockImplementation(() => {
      child.stdin.on('data', (buf: Buffer) => {
        for (const line of buf.toString('utf8').split('\n').filter(Boolean)) {
          const req = JSON.parse(line) as { id?: number; method?: string }
          if (req.id !== undefined) {
            const result = req.method === 'initialize'
              ? { protocolVersion: 1, agentCapabilities: {} }
              : req.method === 'session/new'
                ? { sessionId: 'side-sess-1' }
                : {}
            child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) + '\n')
          }
        }
      })
      return child
    })

    const manager = new ThreadManager(db, async () => { throw new Error('unused') }, vi.fn())
    cleanups.push(() => manager.stop())
    const created = manager.create({ workspaceId: 'thread:p1', projectId: 'p1', rootPath: temp, provider: 'antigravity' })
    await manager.switchAccount(created.thread.id, workAgy.id)

    const sideChats = createThreadSideChats(db, join(temp, 'bridge.cjs'), manager, process.platform, undefined, providerAccounts)
    cleanups.push(() => sideChats.stop())

    const opened = await sideChats.open(created.thread.id, vi.fn())
    expect(opened.ok).toBe(true)
    const spawnedEnv = vi.mocked(spawn).mock.calls[0]?.[2]?.env
    expect(spawnedEnv?.XDG_CONFIG_HOME).toBe(workAgyDir)
    child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy()
  })
})

describe('Onda 2B — agentAccount IPC handlers, metadata sync, and preload bindings', () => {
  it('registers all 6 agentAccount channels, validates inputs, resolves accountEnv, syncs metadata, and runs continueThread', async () => {
    const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-ipc-acct-')))
    cleanups.push(() => removeTempDir(temp))
    const db = openInMemoryDatabase()
    cleanups.push(() => db.close())

    const providerAccounts = new ProviderAccountsService(db, { accountsRoot: join(temp, 'accounts') })
    const runtime = registerThreadIpc(
      db,
      { bridge: join(temp, 'bridge.cjs'), prepare: async () => ({ OXESPACE_EXECUTION_ID: 'e1', OXESPACE_EXECUTION_TOKEN: 't1' }), end: () => {} },
      undefined,
      undefined,
      undefined,
      undefined,
      providerAccounts
    )
    cleanups.push(() => runtime.stop())
    const manager = await runtime.manager
    const ev = { sender: { isDestroyed: () => false, once: vi.fn(), send: vi.fn() } }

    // 1. listAccounts
    const initial = await ipcState.handlers.get(IPC_CHANNELS.agentAccount.listAccounts)!(ev, 'claude') as Array<{ id: string }>
    expect(initial.map(a => a.id)).toEqual(['default:claude'])
    await expect(Promise.resolve().then(() => ipcState.handlers.get(IPC_CHANNELS.agentAccount.listAccounts)!(ev, 'invalid'))).rejects.toThrow(/provider/i)

    // 2. createAccount (with validation)
    const created = await ipcState.handlers.get(IPC_CHANNELS.agentAccount.createAccount)!(ev, { provider: 'claude', label: 'Work Claude' }) as { id: string; label: string; provider: string }
    expect(created).toMatchObject({ provider: 'claude', label: 'Work Claude' })
    await expect(Promise.resolve().then(() => ipcState.handlers.get(IPC_CHANNELS.agentAccount.createAccount)!(ev, { provider: 'claude', label: '' }))).rejects.toThrow()
    await expect(Promise.resolve().then(() => ipcState.handlers.get(IPC_CHANNELS.agentAccount.createAccount)!(ev, { provider: 'claude', label: 'Ok', extra: true }))).rejects.toThrow()

    // 3. renameAccount (both object and positional forms)
    const renamedObj = await ipcState.handlers.get(IPC_CHANNELS.agentAccount.renameAccount)!(ev, { id: created.id, label: 'Enterprise' }) as { label: string }
    expect(renamedObj.label).toBe('Enterprise')
    const renamedPos = await ipcState.handlers.get(IPC_CHANNELS.agentAccount.renameAccount)!(ev, created.id, 'Enterprise 2') as { label: string }
    expect(renamedPos.label).toBe('Enterprise 2')

    // 4. setDefaultAccount (both object and positional forms)
    const setDef = await ipcState.handlers.get(IPC_CHANNELS.agentAccount.setDefaultAccount)!(ev, { id: created.id }) as { id: string; isDefault: boolean }
    expect(setDef).toMatchObject({ id: created.id, isDefault: true })

    // 5. NativeAccountService resolve attaches default accountId + accountEnv and changed syncs metadata
    expect(ipcState.accountResolvers).toHaveLength(1)
    const resolvedScope = await ipcState.accountResolvers[0]({ provider: 'claude', workspaceId: 'thread:first-run' })
    expect(resolvedScope.accountId).toBe(created.id)
    expect(resolvedScope.accountEnv).toEqual({ CLAUDE_CONFIG_DIR: providerAccounts.resolveConfigDir('claude', created.id) })

    ipcState.accountChangedCallbacks[0]({
      provider: 'claude',
      scopeId: resolvedScope.id,
      accountId: created.id,
      state: 'connected',
      method: 'subscription',
      accountLabel: 'work@corp.test',
      planLabel: 'Max',
      checkedAt: Date.now()
    })
    expect(providerAccounts.get(created.id)).toMatchObject({ email: 'work@corp.test', planLabel: 'Max' })

    // 6. continueThread calls manager.continueOnAccount and returns updated ThreadSnapshot
    const threadSnap = manager.create({ workspaceId: 'thread:p1', projectId: 'p1', rootPath: temp, provider: 'claude' })
    const secondAccount = await ipcState.handlers.get(IPC_CHANNELS.agentAccount.createAccount)!(ev, { provider: 'claude', label: 'Backup Claude' }) as { id: string }
    const continued = await ipcState.handlers.get(IPC_CHANNELS.agentAccount.continueThread)!(ev, {
      threadId: threadSnap.thread.id,
      accountId: secondAccount.id
    }) as ThreadSnapshot
    expect(continued.thread.id).toBe(threadSnap.thread.id)
    expect(continued.thread.accountId).toBe(secondAccount.id)
    expect(continued.thread.nativeSessionId).toBeNull()

    // Reject unknown account or mismatched provider on continueThread
    await expect(ipcState.handlers.get(IPC_CHANNELS.agentAccount.continueThread)!(ev, {
      threadId: threadSnap.thread.id,
      accountId: 'non-existent'
    })).rejects.toThrow(/not found/i)
    await expect(ipcState.handlers.get(IPC_CHANNELS.agentAccount.continueThread)!(ev, {
      threadId: threadSnap.thread.id,
      accountId: secondAccount.id,
      provider: 'codex'
    })).rejects.toThrow(/provider/i)

    // 7. deleteAccount returns { deleted: true }
    const delResult = await ipcState.handlers.get(IPC_CHANNELS.agentAccount.deleteAccount)!(ev, { id: secondAccount.id })
    expect(delResult).toEqual({ deleted: true })
    expect(providerAccounts.get(secondAccount.id)).toBeNull()
  })

  it('exposes all 6 multi-account methods on preload window.oxe.agentAccount', async () => {
    const invoke = vi.fn(async () => ({}))
    const ipc: PreloadIpc = { invoke, on: vi.fn(), removeListener: vi.fn() }
    const api = createOxeApi(ipc)

    await api.agentAccount!.listAccounts!('claude')
    await api.agentAccount!.createAccount!({ provider: 'claude', label: 'Work' })
    await api.agentAccount!.renameAccount!('acct-1', 'Renamed')
    await api.agentAccount!.deleteAccount!('acct-1')
    await api.agentAccount!.setDefaultAccount!('acct-1')
    await api.agentAccount!.continueThread!({ threadId: 't-1', accountId: 'acct-2' })

    expect(invoke.mock.calls).toEqual([
      [IPC_CHANNELS.agentAccount.listAccounts, 'claude'],
      [IPC_CHANNELS.agentAccount.createAccount, { provider: 'claude', label: 'Work' }],
      [IPC_CHANNELS.agentAccount.renameAccount, 'acct-1', 'Renamed'],
      [IPC_CHANNELS.agentAccount.deleteAccount, 'acct-1'],
      [IPC_CHANNELS.agentAccount.setDefaultAccount, 'acct-1'],
      [IPC_CHANNELS.agentAccount.continueThread, { threadId: 't-1', accountId: 'acct-2' }]
    ])
  })
})
