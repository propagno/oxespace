import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { runThreadCommand, type CommandHost } from '../../electron/main/services/conversation/kernel/command-router'
import { reduceThreadEvent } from '../../electron/main/services/conversation/kernel/event-reducer'
import { buildForkContextBrief } from '../../electron/main/services/conversation/fork-context'
import { ClaudeConversationAdapter } from '../../electron/main/services/conversation/claude-conversation'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import type { AgentConversationAdapter, ConversationThread, ThreadEvent, ThreadSnapshot } from '../../shared/types/thread'
import { removeTempDir } from '../helpers/removeTempDir'

const databases: AppDatabase[] = []
const dirs: string[] = []
const managers: ThreadManager[] = []

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.stop()
  for (const db of databases.splice(0)) db.close()
  for (const dir of dirs.splice(0)) removeTempDir(dir)
})

function createForkHost(source: ThreadSnapshot) {
  const saved: ThreadSnapshot[] = []
  const created: ThreadSnapshot[] = []
  const host = {
    read: vi.fn(() => structuredClone(source)),
    save: vi.fn((snapshot: ThreadSnapshot) => { saved.push(structuredClone(snapshot)) }),
    create: vi.fn((context: Pick<ConversationThread, 'workspaceId' | 'projectId' | 'rootPath' | 'provider' | 'agentProfileId'>) => {
      const snapshot: ThreadSnapshot = {
        thread: {
          ...context,
          id: `fork-${created.length + 1}`,
          nativeSessionId: null,
          title: '',
          pinned: false,
          status: 'idle',
          createdAt: 100,
          updatedAt: 100,
          generation: 1,
          queue: []
        },
        events: []
      }
      created.push(snapshot)
      return snapshot
    }),
    history: {
      readImported: vi.fn(() => structuredClone(source))
    },
    isBusy: vi.fn(() => false),
    isConfiguring: vi.fn(() => false)
  } as unknown as CommandHost
  return { host, saved, created }
}

describe('Fork for Claude and Antigravity', () => {
  it('forks a Claude conversation with a native session using forkFromNativeSessionId', async () => {
    const events: ThreadEvent[] = [
      { type: 'message', id: 'u1', role: 'user', text: 'Investigate login timeout' },
      { type: 'message', id: 'a1', role: 'assistant', text: 'The token refresh loop retries forever.' }
    ]
    const source: ThreadSnapshot = {
      thread: {
        id: 'claude-1',
        workspaceId: 'ws-1',
        projectId: 'proj-1',
        rootPath: '/repo',
        provider: 'claude',
        nativeSessionId: 'claude-native-parent',
        title: 'Login timeout',
        pinned: false,
        status: 'idle',
        model: 'claude-opus-4-6',
        reasoningEffort: 'high',
        access: 'workspace-write',
        networkAccess: true,
        approvalPolicy: 'on-request',
        mode: 'default',
        hooksEnabled: false,
        createdAt: 1,
        updatedAt: 2
      },
      events
    }
    const { host, saved } = createForkHost(source)

    const result = await runThreadCommand(host, 'claude-1', '/fork')
    expect(result).toEqual({ kind: 'navigate', threadId: 'fork-1' })
    expect(saved).toHaveLength(1)
    expect(saved[0].thread).toMatchObject({
      id: 'fork-1',
      provider: 'claude',
      nativeSessionId: null,
      forkFromNativeSessionId: 'claude-native-parent',
      title: 'Login timeout · fork',
      model: 'claude-opus-4-6',
      reasoningEffort: 'high',
      access: 'workspace-write',
      networkAccess: true
    })
    expect(saved[0].thread.pendingForkContext).toBeUndefined()
    expect(saved[0].events).toEqual(events)
  })

  it('launches ClaudeConversationAdapter with --resume <parentId> --fork-session --session-id <newId>', async () => {
    const spawnedArgs: string[][] = []
    let onData: ((chunk: Uint8Array) => void) | undefined
    const adapter = new ClaudeConversationAdapter((args) => {
      spawnedArgs.push(args)
      return {
        write: vi.fn((line: string) => {
          if (line.includes('"initialize"')) {
            onData?.(Buffer.from(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'initialize' } }) + '\n', 'utf8'))
          }
        }),
        onData: (listener: (chunk: Uint8Array) => void) => { onData = listener },
        onError: vi.fn(),
        onClose: vi.fn(),
        endInput: vi.fn(),
        close: vi.fn(async () => {})
      }
    }, { sessionId: 'new-fork-session-uuid', args: [] })

    await adapter.start({ rootPath: '/repo', nativeSessionId: 'parent-session-uuid', access: 'workspace-write' }, vi.fn())
    await adapter.send('Continue from here')

    expect(spawnedArgs).toHaveLength(1)
    const args = spawnedArgs[0]
    expect(args).toContain('--resume')
    expect(args[args.indexOf('--resume') + 1]).toBe('parent-session-uuid')
    expect(args).toContain('--fork-session')
    expect(args).toContain('--session-id')
    expect(args[args.indexOf('--session-id') + 1]).toBe('new-fork-session-uuid')
  })

  it('forks an Antigravity conversation with a redacted writable continuation brief', async () => {
    const events: ThreadEvent[] = [
      { type: 'message', id: 'u1', role: 'user', text: 'Use Bearer super-secret-token-123 to test auth' },
      { type: 'message', id: 'a1', role: 'assistant', text: 'Updated src/auth.ts to handle refresh.' }
    ]
    const source: ThreadSnapshot = {
      thread: {
        id: 'ag-1',
        workspaceId: 'ws-1',
        projectId: 'proj-1',
        rootPath: '/repo',
        provider: 'antigravity',
        nativeSessionId: 'ag-native-1',
        title: 'Auth refresh',
        pinned: false,
        status: 'idle',
        access: 'workspace-write',
        createdAt: 1,
        updatedAt: 2
      },
      events
    }
    const { host, saved } = createForkHost(source)

    const result = await runThreadCommand(host, 'ag-1', '/fork')
    expect(result).toEqual({ kind: 'navigate', threadId: 'fork-1' })
    expect(saved).toHaveLength(1)
    expect(saved[0].thread.nativeSessionId).toBeNull()
    expect(saved[0].thread.forkFromNativeSessionId).toBeUndefined()
    expect(saved[0].thread.title).toBe('Auth refresh · fork')
    expect(saved[0].thread.pendingForkContext).toBeTruthy()
    expect(saved[0].thread.pendingForkContext).toContain('[OXESpace Forked Conversation Context]')
    expect(saved[0].thread.pendingForkContext).toContain('Updated src/auth.ts to handle refresh.')
    expect(saved[0].thread.pendingForkContext).not.toContain('super-secret-token-123')
    expect(saved[0].thread.pendingForkContext).not.toMatch(/Do not modify files|Read-Only Side Chat/i)
    expect(saved[0].events).toEqual(events)
  })

  it('falls back to transcript brief when forking a Claude thread without a native session yet', async () => {
    const events: ThreadEvent[] = [
      { type: 'message', id: 'u1', role: 'user', text: 'Draft migration plan' },
      { type: 'message', id: 'a1', role: 'assistant', text: 'Step 1: add index' }
    ]
    const source: ThreadSnapshot = {
      thread: {
        id: 'claude-nosess',
        workspaceId: 'ws-1',
        projectId: 'proj-1',
        rootPath: '/repo',
        provider: 'claude',
        nativeSessionId: null,
        title: 'Migration plan',
        pinned: false,
        status: 'idle',
        createdAt: 1,
        updatedAt: 2
      },
      events
    }
    const { host, saved } = createForkHost(source)

    const result = await runThreadCommand(host, 'claude-nosess', '/fork')
    expect(result).toEqual({ kind: 'navigate', threadId: 'fork-1' })
    expect(saved[0].thread.forkFromNativeSessionId).toBeUndefined()
    expect(saved[0].thread.pendingForkContext).toContain('Step 1: add index')
  })

  it('clears forkFromNativeSessionId and pendingForkContext when the forked session reports its nativeSessionId', () => {
    const snapshot: ThreadSnapshot = {
      thread: {
        id: 'fork-1',
        workspaceId: 'ws-1',
        projectId: 'proj-1',
        rootPath: '/repo',
        provider: 'claude',
        nativeSessionId: null,
        forkFromNativeSessionId: 'parent-native-id',
        pendingForkContext: 'brief',
        title: 'Forked',
        pinned: false,
        status: 'running',
        createdAt: 1,
        updatedAt: 2
      },
      events: []
    }

    reduceThreadEvent(snapshot, { type: 'session', nativeSessionId: 'forked-native-id' }, {
      now: () => 123,
      pendingRequestCount: () => 0,
      invalidated: [],
      needsVerifiedDiff: false,
      needsCheckpoint: false
    })

    expect(snapshot.thread.nativeSessionId).toBe('forked-native-id')
    expect(snapshot.thread.forkFromNativeSessionId).toBeUndefined()
    expect(snapshot.thread.pendingForkContext).toBeUndefined()
  })

  it('returns undefined from buildForkContextBrief when the parent has no transcript messages', () => {
    const brief = buildForkContextBrief({ title: 'Empty', provider: 'antigravity', rootPath: '/repo' }, [])
    expect(brief).toBeUndefined()
  })

  it('ThreadManager prepends pendingForkContext on first Antigravity turn without mutating saved user message and clears it', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-fork-ag-')))
    dirs.push(root)
    const db = openInMemoryDatabase()
    databases.push(db)

    const sentPrompts: string[] = []
    let emitRef: ((event: ThreadEvent) => void) | null = null
    const adapter: AgentConversationAdapter = {
      capabilities: { resume: true, approvals: true, attachments: false, modelSelection: true },
      evidence: { transport: 'test', verified: 'fixture' },
      start: vi.fn(async (_ctx, emit) => { emitRef = emit }),
      send: vi.fn(async (text: string) => {
        sentPrompts.push(text)
        emitRef?.({ type: 'session', nativeSessionId: 'ag-forked-session-1' })
        emitRef?.({ type: 'message', id: 'a-fork', role: 'assistant', text: 'Continuing from fork.' })
        emitRef?.({ type: 'completed', status: 'completed' })
      }),
      interrupt: vi.fn(async () => {}),
      approve: vi.fn(async () => {}),
      dispose: vi.fn(async () => {})
    }
    const manager = new ThreadManager(db, async () => adapter, vi.fn())
    managers.push(manager)
    vi.spyOn((manager as unknown as { turns: { workingState: () => Promise<undefined> } }).turns, 'workingState').mockResolvedValue(undefined)
    vi.spyOn((manager as unknown as { checkpoints: { begin: () => Promise<string> } }).checkpoints, 'begin').mockRejectedValue(new Error('not a git repo'))

    const parent = manager.create({ workspaceId: 'ws-1', projectId: 'proj-1', rootPath: root, provider: 'antigravity' })
    await manager.send(parent.thread.id, 'Investigate cache key mismatch')

    const forkRes = await manager.command(parent.thread.id, '/fork')
    expect(forkRes.kind).toBe('navigate')
    const forkId = forkRes.threadId!
    expect(manager.read(forkId).thread.pendingForkContext).toContain('Investigate cache key mismatch')

    await manager.send(forkId, 'Now add regression tests')
    expect(sentPrompts).toHaveLength(2)
    expect(sentPrompts[1]).toContain('[OXESpace Forked Conversation Context]')
    expect(sentPrompts[1]).toContain('Investigate cache key mismatch')
    expect(sentPrompts[1]).toContain('Now add regression tests')

    const after = manager.read(forkId)
    expect(after.thread.pendingForkContext).toBeUndefined()
    expect(after.thread.nativeSessionId).toBe('ag-forked-session-1')
    const userMessages = after.events.filter((e): e is Extract<ThreadEvent, { type: 'message' }> => e.type === 'message' && e.role === 'user')
    expect(userMessages.at(-1)?.text).toBe('Now add regression tests')
  })

  it('ThreadManager passes forkFromNativeSessionId to adapter.start on Claude fork and clears it when session arrives', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-fork-claude-')))
    dirs.push(root)
    const db = openInMemoryDatabase()
    databases.push(db)

    const startedSessions: Array<string | null> = []
    let turnCount = 0
    const factory = vi.fn(async () => {
      let emitRef: ((event: ThreadEvent) => void) | null = null
      const adapter: AgentConversationAdapter = {
        capabilities: { resume: true, approvals: true, attachments: true, modelSelection: true },
        evidence: { transport: 'test', verified: 'fixture' },
        start: vi.fn(async (ctx, emit) => {
          startedSessions.push(ctx.nativeSessionId)
          emitRef = emit
        }),
        send: vi.fn(async () => {
          turnCount += 1
          emitRef?.({ type: 'session', nativeSessionId: turnCount === 1 ? 'claude-parent-sess' : 'claude-forked-sess' })
          emitRef?.({ type: 'message', id: `a-${turnCount}`, role: 'assistant', text: 'Done.' })
          emitRef?.({ type: 'completed', status: 'completed' })
        }),
        interrupt: vi.fn(async () => {}),
        approve: vi.fn(async () => {}),
        dispose: vi.fn(async () => {})
      }
      return adapter
    })
    const manager = new ThreadManager(db, factory, vi.fn())
    managers.push(manager)
    vi.spyOn((manager as unknown as { turns: { workingState: () => Promise<undefined> } }).turns, 'workingState').mockResolvedValue(undefined)
    vi.spyOn((manager as unknown as { checkpoints: { begin: () => Promise<string> } }).checkpoints, 'begin').mockRejectedValue(new Error('not a git repo'))

    const parent = manager.create({ workspaceId: 'ws-1', projectId: 'proj-1', rootPath: root, provider: 'claude' })
    await manager.send(parent.thread.id, 'Audit auth middleware')
    expect(manager.read(parent.thread.id).thread.nativeSessionId).toBe('claude-parent-sess')

    const forkRes = await manager.command(parent.thread.id, '/fork')
    expect(forkRes.kind).toBe('navigate')
    const forkId = forkRes.threadId!
    expect(manager.read(forkId).thread.forkFromNativeSessionId).toBe('claude-parent-sess')
    expect(manager.read(forkId).thread.nativeSessionId).toBeNull()

    await manager.send(forkId, 'Try token rotation instead')
    expect(startedSessions).toEqual([null, 'claude-parent-sess'])
    const forked = manager.read(forkId).thread
    expect(forked.nativeSessionId).toBe('claude-forked-sess')
    expect(forked.forkFromNativeSessionId).toBeUndefined()
  })
})
