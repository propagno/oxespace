// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { useThreadStore } from '../src/store/thread.store'
import { useWorkspaceStore } from '../src/store/workspace.store'
import type { ConversationThread, ThreadSnapshot } from '../shared/types/thread'

function makeThread(over: Partial<ConversationThread> & Pick<ConversationThread, 'id' | 'projectId' | 'rootPath'>): ConversationThread {
  return {
    workspaceId: 'ws-1',
    provider: 'antigravity',
    title: over.id,
    pinned: false,
    status: 'idle',
    nativeSessionId: null,
    createdAt: 1_000,
    updatedAt: 2_000,
    ...over
  }
}

function makeSnapshot(thread: ConversationThread): ThreadSnapshot {
  return { thread, events: [] }
}

describe('OxeChat / OxeAgents / OxeCode selection preservation', () => {
  const regularThread = makeThread({ id: 'chat-1', projectId: 'proj-oxe', rootPath: '/repo/oxespace', updatedAt: 5_000 })
  const secondRegular = makeThread({ id: 'chat-2', projectId: 'proj-other', rootPath: '/repo/other', updatedAt: 4_000 })
  const agentThread = makeThread({ id: 'agent-1', projectId: 'oxeagent:frontend-prototyper', rootPath: '/home/.oxespace/agents/frontend-prototyper', updatedAt: 6_000 })

  beforeEach(() => {
    const snapshots: Record<string, ThreadSnapshot> = {
      'chat-1': makeSnapshot(regularThread),
      'chat-2': makeSnapshot(secondRegular),
      'agent-1': makeSnapshot(agentThread)
    }
    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: {
        app: { platform: 'linux' },
        thread: {
          read: vi.fn(async (id: string) => snapshots[id])
        }
      }
    })
    useWorkspaceStore.setState({
      workspaces: [{ id: 'ws-1', name: 'oxespace', rootPath: '/repo/oxespace', panes: [] }] as never,
      activeWorkspaceId: 'ws-1'
    })
    useThreadStore.setState({
      threads: [regularThread, secondRegular, agentThread],
      projects: [
        { projectId: 'proj-oxe', displayName: 'oxespace', identityLabel: '/repo/oxespace', hidden: false, contexts: [{ rootPath: '/repo/oxespace', label: 'oxespace' }] },
        { projectId: 'proj-other', displayName: 'other', identityLabel: '/repo/other', hidden: false, contexts: [{ rootPath: '/repo/other', label: 'other' }] }
      ],
      selectedId: null,
      lastRegularSelectedId: null,
      snapshot: null,
      snapshotCache: {},
      snapshotCacheOrder: [],
      hiddenProjects: [],
      listLoaded: true,
      syncedCodeRootPath: null,
      pendingCodeRootPath: null,
      syncedProjectId: null
    })
  })

  test('restores the previously open OxeChat conversation after visiting OxeAgents', async () => {
    await useThreadStore.getState().select('chat-2')
    expect(useThreadStore.getState().selectedId).toBe('chat-2')
    expect(useThreadStore.getState().lastRegularSelectedId).toBe('chat-2')

    // OxeAgents selects its own standalone agent thread
    await useThreadStore.getState().select('agent-1')
    expect(useThreadStore.getState().selectedId).toBe('agent-1')
    expect(useThreadStore.getState().lastRegularSelectedId).toBe('chat-2')

    // Returning to OxeChat restores chat-2 instead of falling into an empty New chat screen
    const restored = await useThreadStore.getState().restoreRegularSelection()
    expect(restored).toBe(true)
    expect(useThreadStore.getState().selectedId).toBe('chat-2')
  })

  test('syncActiveCodeWorkspace does not treat an OxeAgents thread as a valid OxeChat selection', async () => {
    await useThreadStore.getState().select('chat-1')
    useThreadStore.setState({ syncedCodeRootPath: '/repo/oxespace' })

    // User visits OxeAgents, then OxeCode, then returns to OxeChat
    await useThreadStore.getState().select('agent-1')
    const synced = await useThreadStore.getState().syncActiveCodeWorkspace('/repo/oxespace', 'linux')
    expect(synced).toBe(true)
    expect(useThreadStore.getState().selectedId).toBe('chat-1')
  })
})
