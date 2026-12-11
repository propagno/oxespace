// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { boundedFinalize, ThreadTurnTracker } from '../../electron/main/services/conversation/thread-turns'
import { drainQueue, sendQueuedNow, type QueueHost } from '../../electron/main/services/conversation/thread-queue'
import type { ThreadCheckpointService } from '../../electron/main/services/conversation/thread-checkpoints'
import type { AgentConversationAdapter, ThreadSnapshot } from '../../shared/types/thread'
import { enqueueThreadInput } from '../../electron/main/services/conversation/thread-orchestrator-helpers'

describe('bounded turn finalization and queued follow-up draining', () => {
  it('keeps a new Codex follow-up in the desktop queue without submitting it to the active native turn', async () => {
    const snapshot: ThreadSnapshot = {
      thread: {
        id: 'codex-thread', workspaceId: 'ws', projectId: 'p', rootPath: '/repo', provider: 'codex',
        nativeSessionId: 'native', title: 'Test', pinned: false, status: 'running', createdAt: 1, updatedAt: 1
      },
      events: []
    }
    const enqueue = vi.fn(async () => 'native-queue-id')
    await enqueueThreadInput({
      id: snapshot.thread.id, text: 'Follow up', attachmentIds: ['attachment'], attachments: [],
      snapshot, adapter: { enqueue } as unknown as AgentConversationAdapter, isBusy: true,
      history: { beginOperation: () => ({ id: 'operation' }) } as Parameters<typeof enqueueThreadInput>[0]['history'],
      save: vi.fn()
    })
    expect(enqueue).not.toHaveBeenCalled()
    expect(snapshot.thread.queue).toMatchObject([{ text: 'Follow up', attachmentIds: ['attachment'], state: 'queued' }])
    expect(snapshot.thread.queue?.[0].nativeId).toBeUndefined()
  })
  it('resolves boundedFinalize within the guard ceiling even if finalization hangs', async () => {
    const never = new Promise<void>(() => {})
    const start = Date.now()
    await boundedFinalize(never, 30)
    expect(Date.now() - start).toBeLessThan(1_000)
  })

  it('waits for an in-flight finalize() and invokes onSettled before waitForFinalization resolves', async () => {
    let releaseCheckpoint!: () => void
    const checkpointDone = new Promise<void>(resolve => { releaseCheckpoint = resolve })
    const checkpoints = {
      begin: vi.fn(async () => 'cp-1'),
      finalize: vi.fn(() => checkpointDone)
    } as unknown as ThreadCheckpointService
    const snapshot = { thread: { id: 't-1' }, events: [] } as unknown as ThreadSnapshot
    const tracker = new ThreadTurnTracker(checkpoints, () => snapshot, vi.fn())
    await tracker.begin('t-1', 'turn-1', process.cwd(), 'test', false)

    let settled = false
    const finalizeTask = tracker.finalize('t-1', 'completed', 'turn-1', false, () => { settled = true })
    let waiterDone = false
    const waiter = tracker.waitForFinalization('t-1').then(() => { waiterDone = true })

    await Promise.resolve()
    expect(waiterDone).toBe(false)
    releaseCheckpoint()
    await waiter
    expect(settled).toBe(true)
    await finalizeTask
  })

  it('sendQueuedNow awaits idle post-turn finalization before draining the queued message', async () => {
    let finalizing = true
    let releaseFinalization!: () => void
    const finalizationDone = new Promise<void>(resolve => {
      releaseFinalization = () => { finalizing = false; resolve() }
    })
    const snapshot: ThreadSnapshot = {
      thread: {
        id: 't-queue', workspaceId: 'ws', projectId: 'p', rootPath: '/repo', provider: 'antigravity',
        nativeSessionId: 's-1', title: 'Test', pinned: false, status: 'idle', createdAt: 1, updatedAt: 1,
        queue: [{ id: 'q-1', operationId: 'op-1', text: 'ambos', attachmentIds: [], createdAt: 1, state: 'queued' }]
      },
      events: []
    }
    const send = vi.fn(async () => {})
    const host: QueueHost = {
      isStopping: () => false,
      isBusy: () => false,
      blocksDrain: () => finalizing,
      waitForFinalization: () => finalizationDone,
      adapter: () => undefined,
      setBusy: () => {},
      markSendNowAfterStop: () => {},
      takeSendNowAfterStop: () => false,
      read: () => snapshot,
      save: () => {},
      transitionOperation: () => {},
      resolveAttachments: async () => [],
      releaseAttachments: async () => {},
      send,
      interrupt: async () => {},
      beginTurn: async () => {}
    }

    const action = sendQueuedNow(host, 't-queue', 'q-1')
    await Promise.resolve()
    expect(send).not.toHaveBeenCalled()
    releaseFinalization()
    await action
    expect(send).toHaveBeenCalledWith('t-queue', 'ambos', [], undefined)
  })

  it('keeps a queued native message when the provider is still handing off the previous turn', async () => {
    vi.useFakeTimers()
    try {
      const snapshot: ThreadSnapshot = {
        thread: {
          id: 't-native-queue', workspaceId: 'ws', projectId: 'p', rootPath: '/repo', provider: 'codex',
          nativeSessionId: 's-1', title: 'Test', pinned: false, status: 'idle', createdAt: 1, updatedAt: 1,
          queue: [{ id: 'q-1', operationId: 'op-1', nativeId: 'native-q-1', text: 'Follow up', attachmentIds: [], createdAt: 1, state: 'queued' }]
        },
        events: [], turns: []
      }
      const startQueued = vi.fn()
        .mockRejectedValueOnce(new Error('Conversation is not ready to start queued input'))
        .mockResolvedValueOnce(undefined)
      const adapter = { startQueued } as unknown as AgentConversationAdapter
      const host: QueueHost = {
        isStopping: () => false,
        isBusy: () => false,
        blocksDrain: () => false,
        adapter: () => adapter,
        setBusy: () => {},
        markSendNowAfterStop: () => {},
        takeSendNowAfterStop: () => false,
        read: () => snapshot,
        save: () => {},
        transitionOperation: () => {},
        resolveAttachments: async () => [],
        releaseAttachments: async () => {},
        beginTurn: async () => {},
        send: async () => {},
        interrupt: async () => {}
      }

      await drainQueue(host, 't-native-queue')
      expect(snapshot.thread.queue).toMatchObject([{ id: 'q-1', state: 'queued' }])
      await vi.advanceTimersByTimeAsync(100)
      expect(startQueued).toHaveBeenCalledTimes(2)
      expect(snapshot.thread.queue).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})
