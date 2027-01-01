import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()

// The Agents tab belongs to the fallback sidebar. The default workspace has its own route.
vi.mock('../../src/app/agentMode', () => ({ agentModeEnabled: false }))
vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    })
  }
}))

import { registerOxeAgentsIpc } from '../../electron/main/ipc/oxe-agents.ipc'
import { OxeAgentsService } from '../../electron/main/services/conversation/oxe-agents.service'
import { createOxeApi, type PreloadIpc } from '../../electron/preload/api'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import type { ConversationThread, ThreadApi, ThreadProjectSummary, ThreadSnapshot } from '../../shared/types/thread'
import { openOxeAgentThread, startOxeAgentChat } from '../../src/app/oxeAgentsLaunch'
import { useCustomAgents } from '../../src/components/Threads/useCustomAgents'
import { useOxeAgentsStore } from '../../src/store/oxe-agents.store'
import { ThreadSidebar } from '../../src/components/Threads/ThreadSidebar'
import { resetSectionsForTests } from '../../src/components/Threads/sections/sectionsApi'
import { changeLanguage, i18n } from '../../src/i18n'
import { useThreadStore } from '../../src/store/thread.store'
import { useUIStore } from '../../src/store/ui.store'

const tt = (key: string): string => i18n.t(key, { ns: 'thread' }) as string

const project = (projectId: string, displayName: string): ThreadProjectSummary => ({
  projectId,
  displayName,
  identityLabel: `/repos/${projectId}`,
  hidden: false,
  contexts: [{ rootPath: `/repos/${projectId}`, label: displayName }]
})

const conversation = (id: string, title: string, projectId: string): ConversationThread => ({
  id,
  workspaceId: `thread:${projectId}`,
  projectId,
  rootPath: `/repos/${projectId}`,
  provider: 'claude',
  title,
  pinned: false,
  status: 'idle',
  nativeSessionId: null,
  createdAt: 100,
  updatedAt: Date.now() - 60_000
})

let tempDir: string | null = null

beforeEach(() => {
  handlers.clear()
  localStorage.clear()
  resetSectionsForTests()
  useUIStore.setState({
    isOxeAgentsOpen: false,
    collapsedSidebars: { ...useUIStore.getState().collapsedSidebars, thread: false }
  })
})

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  await changeLanguage('en')
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
    tempDir = null
  }
})

describe('Onda 3C · OxeAgents IPC registration and validation', () => {
  it('registers all 12 IPC channels and completes CRUD, memory, and skills round-trips', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'oxe-agents-ipc-'))
    const service = new OxeAgentsService({ rootDir: tempDir })
    registerOxeAgentsIpc(service)

    const expectedInvokeChannels = Object.entries(IPC_CHANNELS.oxeAgents)
      .filter(([key]) => !key.startsWith('on'))
      .map(([, channel]) => channel)
    expect(expectedInvokeChannels).toHaveLength(12)
    expect(IPC_CHANNELS.oxeAgents.onOpenAgent).toBe('oxe-agents:open-agent')
    for (const channel of expectedInvokeChannels) {
      expect(handlers.has(channel), `missing IPC handler for ${channel}`).toBe(true)
    }

    const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!(null, ...args)

    expect(await invoke(IPC_CHANNELS.oxeAgents.list)).toEqual([])

    const created = invoke(IPC_CHANNELS.oxeAgents.create, {
      name: 'Caju Helper',
      role: 'Daily triage',
      brief: 'Keep replies sharp.',
      provider: 'claude',
      mode: 'plan',
      face: { shape: 'caju', color: '#F59E0B', eyeStyle: 'cheerful' }
    }) as { id: string; slug: string; name: string }
    expect(created.slug).toBe('caju-helper')
    expect(invoke(IPC_CHANNELS.oxeAgents.get, created.slug)).toMatchObject({ id: created.id, name: 'Caju Helper' })

    const updated = invoke(IPC_CHANNELS.oxeAgents.update, created.id, {
      role: 'Release buddy',
      model: 'claude-sonnet-4-6'
    }) as { role: string; model?: string }
    expect(updated.role).toBe('Release buddy')
    expect(updated.model).toBe('claude-sonnet-4-6')

    const memAfterAdd = invoke(IPC_CHANNELS.oxeAgents.addMemoryNote, created.id, 'Prefers concise PR summaries') as { notes: string[] }
    expect(memAfterAdd.notes).toEqual(['Prefers concise PR summaries'])
    const memSaved = invoke(IPC_CHANNELS.oxeAgents.saveMemory, created.id, { aboutYou: 'Builds desktop tools' }) as { aboutYou: string }
    expect(memSaved.aboutYou).toBe('Builds desktop tools')
    const memAfterRemove = invoke(IPC_CHANNELS.oxeAgents.removeMemoryNote, created.id, 0) as { notes: string[] }
    expect(memAfterRemove.notes).toEqual([])
    expect((invoke(IPC_CHANNELS.oxeAgents.getMemory, created.id) as { aboutYou: string }).aboutYou).toBe('Builds desktop tools')

    const savedSkill = invoke(IPC_CHANNELS.oxeAgents.saveSkill, created.id, {
      name: 'Morning Digest',
      description: 'Summarizes blockers',
      body: 'List top 3 blockers.'
    }) as { slug: string }
    expect(savedSkill.slug).toBe('morning-digest')
    expect(invoke(IPC_CHANNELS.oxeAgents.listSkills, created.id)).toHaveLength(1)
    expect(invoke(IPC_CHANNELS.oxeAgents.deleteSkill, created.id, savedSkill.slug)).toBe(true)
    expect(invoke(IPC_CHANNELS.oxeAgents.listSkills, created.id)).toEqual([])

    expect(invoke(IPC_CHANNELS.oxeAgents.delete, created.id)).toBe(true)
    expect(await invoke(IPC_CHANNELS.oxeAgents.list)).toEqual([])
  })

  it.each(['active', 'fixed', 'personal'])('round-trips the %s workspace scope through IPC', workspaceScope => {
    tempDir = mkdtempSync(join(tmpdir(), 'oxe-agents-ipc-scope-'))
    registerOxeAgentsIpc(new OxeAgentsService({ rootDir: tempDir }))
    const { create, update } = IPC_CHANNELS.oxeAgents
    const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!(null, ...args)
    const scope = { workspaceScope, ...(workspaceScope === 'fixed' ? { defaultWorkspaceId: 'ws-1' } : {}) }
    const created = invoke(create, { name: 'Caju', ...scope }) as { id: string }
    expect(created).toMatchObject(scope)
    expect(invoke(update, created.id, { ...scope, model: 'gpt-5' })).toMatchObject({ ...scope, model: 'gpt-5' })
    expect(() => invoke(create, { name: 'Invalid', workspaceScope: 'fixed' })).toThrow(/requires a workspace/)
    expect(() => invoke(create, { name: 'Invalid', workspaceScope: 1 })).toThrow(/workspaceScope/)
    expect(() => invoke(update, created.id, { workspaceScope: 'none' })).toThrow(/workspaceScope/)
  })

  it('rejects malformed or unsafe IPC arguments', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'oxe-agents-ipc-invalid-'))
    registerOxeAgentsIpc(new OxeAgentsService({ rootDir: tempDir }))
    const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!(null, ...args)

    expect(() => invoke(IPC_CHANNELS.oxeAgents.get, '')).toThrow(/Invalid agent identifier/)
    expect(() => invoke(IPC_CHANNELS.oxeAgents.get, 'bad\0id')).toThrow(/Invalid agent identifier/)
    expect(() => invoke(IPC_CHANNELS.oxeAgents.create, { name: 'Ok', extraKey: true })).toThrow(/Unknown create agent input field/)
    expect(() => invoke(IPC_CHANNELS.oxeAgents.create, { name: 'Ok', slug: '../escape' })).toThrow(/Invalid personal agent slug/)
    expect(() => invoke(IPC_CHANNELS.oxeAgents.create, { name: 'Ok', provider: 'evil-cli' })).toThrow(/Unsupported provider/)
    expect(() => invoke(IPC_CHANNELS.oxeAgents.create, { name: 'Ok', face: { shape: 'invalid' } })).toThrow(/Invalid mascot shape/)
    expect(() => invoke(IPC_CHANNELS.oxeAgents.create, { name: 'Ok', face: { color: 'red' } })).toThrow(/Invalid mascot color/)
    expect(() => invoke(IPC_CHANNELS.oxeAgents.create, { name: 'Ok', face: { color: 'javascript:alert(1)' } })).toThrow(/mascot color/)
    expect(() => invoke(IPC_CHANNELS.oxeAgents.addMemoryNote, 'a', '   ')).toThrow(/cannot be empty/)
    expect(() => invoke(IPC_CHANNELS.oxeAgents.removeMemoryNote, 'a', -1)).toThrow(/Invalid memory note index/)
    expect(() => invoke(IPC_CHANNELS.oxeAgents.deleteSkill, 'a', '../etc')).toThrow(/Invalid skill slug/)
  })

  it('exposes window.oxe.oxeAgents in preload bound to all 12 IPC channels', async () => {
    const invoke = vi.fn(async () => undefined)
    const preloadIpc: PreloadIpc = {
      invoke,
      on: vi.fn(),
      removeListener: vi.fn()
    }
    const api = createOxeApi(preloadIpc)
    expect(api.oxeAgents).toBeDefined()

    await api.oxeAgents!.list()
    await api.oxeAgents!.get('caju')
    await api.oxeAgents!.create({ name: 'Caju' })
    await api.oxeAgents!.update('caju', { role: 'Helper' })
    await api.oxeAgents!.delete('caju')
    await api.oxeAgents!.getMemory('caju')
    await api.oxeAgents!.addMemoryNote('caju', 'Note')
    await api.oxeAgents!.removeMemoryNote('caju', 0)
    await api.oxeAgents!.saveMemory('caju', { aboutYou: 'Dev' })
    await api.oxeAgents!.listSkills('caju')
    await api.oxeAgents!.saveSkill('caju', { name: 'S', description: 'D', body: 'B' })
    await api.oxeAgents!.deleteSkill('caju', 's')

    expect(invoke.mock.calls.map(call => call[0])).toEqual([
      IPC_CHANNELS.oxeAgents.list,
      IPC_CHANNELS.oxeAgents.get,
      IPC_CHANNELS.oxeAgents.create,
      IPC_CHANNELS.oxeAgents.update,
      IPC_CHANNELS.oxeAgents.delete,
      IPC_CHANNELS.oxeAgents.getMemory,
      IPC_CHANNELS.oxeAgents.addMemoryNote,
      IPC_CHANNELS.oxeAgents.removeMemoryNote,
      IPC_CHANNELS.oxeAgents.saveMemory,
      IPC_CHANNELS.oxeAgents.listSkills,
      IPC_CHANNELS.oxeAgents.saveSkill,
      IPC_CHANNELS.oxeAgents.deleteSkill
    ])
  })
})

describe('Onda 3C · ui.store, ThreadSidebar trigger & launch wiring', () => {
  it('toggles isOxeAgentsOpen cleanly via ui.store actions', () => {
    expect(useUIStore.getState().isOxeAgentsOpen).toBe(false)
    useUIStore.getState().openOxeAgents()
    expect(useUIStore.getState().isOxeAgentsOpen).toBe(true)
    useUIStore.getState().toggleOxeAgents()
    expect(useUIStore.getState().isOxeAgentsOpen).toBe(false)
    useUIStore.getState().toggleOxeAgents()
    expect(useUIStore.getState().isOxeAgentsOpen).toBe(true)
    useUIStore.getState().closeOxeAgents()
    expect(useUIStore.getState().isOxeAgentsOpen).toBe(false)
  })

  it('renders the My Agents trigger in ThreadSidebar and closes OxeAgents when selecting or creating a conversation', async () => {
    const t1 = conversation('t1', 'Ship release', 'p1')
    const p1 = project('p1', 'Atlas')
    const api = {
      list: vi.fn(async () => [t1]),
      projects: vi.fn(async () => ({ projects: [p1], unavailable: [] })),
      read: vi.fn(async () => ({ thread: t1, events: [] })),
      command: vi.fn(async () => undefined),
      onChanged: vi.fn(() => () => {}),
      sections: vi.fn(async () => ({ sections: [], assignments: {} })),
      saveSections: vi.fn(async (_w: string, state: unknown) => ({ ok: true, state })),
      pendingRequestsAll: vi.fn(async () => []),
      sessions: vi.fn(async () => []),
      onPlacesChanged: vi.fn(() => () => {})
    }
    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: { app: { platform: 'win32' }, thread: api as unknown as ThreadApi }
    })
    useThreadStore.setState({
      threads: [t1],
      projects: [p1],
      unavailableProjects: [],
      loading: false,
      listLoaded: true,
      selectedId: null,
      secondaryId: null,
      snapshot: null,
      snapshotCache: {},
      snapshotCacheOrder: [],
      errors: {},
      hiddenProjects: [],
      expanded: {},
      unreadIds: []
    } as never)

    useUIStore.setState({ threadSidebarTab: 'conversations', isOxeAgentsOpen: false })
    const onCreate = vi.fn()
    render(<ThreadSidebar onCreate={onCreate} />)
    await waitFor(() => expect(screen.getByText('Ship release')).toBeInTheDocument())

    const agentsTab = screen.getByRole('radio', { name: /Agents|Agentes/i })
    expect(agentsTab).toHaveAttribute('aria-checked', 'false')

    fireEvent.click(agentsTab)
    expect(useUIStore.getState().threadSidebarTab).toBe('agents')
    expect(agentsTab).toHaveAttribute('aria-checked', 'true')

    const conversationsTab = screen.getByRole('radio', { name: /Conversations|Conversas/i })
    fireEvent.click(conversationsTab)
    expect(useUIStore.getState().threadSidebarTab).toBe('conversations')

    // Selecting a conversation keeps OxeAgents Studio closed
    fireEvent.click(screen.getByText('Ship release'))
    expect(useUIStore.getState().isOxeAgentsOpen).toBe(false)

    // Re-open and verify creating a new conversation closes OxeAgents Studio
    useUIStore.getState().openOxeAgents()
    fireEvent.click(conversationsTab)
    fireEvent.click(screen.getByRole('button', { name: tt('view.newConversation') }))
    expect(onCreate).toHaveBeenCalledWith('p1', '/repos/p1')
    expect(useUIStore.getState().isOxeAgentsOpen).toBe(false)
  })

  it('launches a standalone personal agent conversation inside its own home independent of OxeChat projects', async () => {
    const createdSnapshot: ThreadSnapshot = {
      thread: { ...conversation('t-new', 'New', 'oxeagent:caju'), provider: 'codex', accountId: 'acc-work', configurationRevision: 0 },
      events: []
    }
    const configuredSnapshot: ThreadSnapshot = {
      thread: { ...createdSnapshot.thread, customAgentId: 'personal:caju', model: 'gpt-5', mode: 'plan', configurationRevision: 1 },
      events: []
    }
    const create = vi.fn(async () => createdSnapshot)
    const configure = vi.fn(async () => configuredSnapshot)
    const send = vi.fn(async () => undefined)
    const read = vi.fn(async () => configuredSnapshot)
    Object.defineProperty(window, 'oxe', {
      configurable: true,
      value: { thread: { create, configure, send, read } as unknown as ThreadApi }
    })

    useUIStore.getState().openOxeAgents()
    const leaveDraft = vi.fn()

    const launch = () => startOxeAgentChat({
      agent: {
        id: 'caju',
        slug: 'caju',
        name: 'Caju',
        role: 'Planner',
        instructions: 'Plan carefully.',
        homePath: '/home/user/.oxespace/agents/caju',
        face: { shape: 'caju', color: '#F59E0B', eyeStyle: 'calm' },
        provider: 'codex',
        accountId: 'acc-work',
        model: 'gpt-5',
        mode: 'plan',
        skills: [],
        memory: { summary: '', facts: [], updatedAt: null },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      },
      initialPrompt: 'Summarize open tasks',
      projects: [],
      leaveDraft
    })

    configure.mockRejectedValueOnce(new Error('profile unavailable')).mockResolvedValueOnce(createdSnapshot)
    expect(await launch()).toBeNull()
    expect(await launch()).toBeNull()
    expect(send).not.toHaveBeenCalled()
    expect(leaveDraft).not.toHaveBeenCalled()
    const launchedId = await launch()

    // Stays inside OxeAgents Studio and runs in ~/.oxespace/agents/caju even with 0 OxeChat projects
    expect(launchedId).toBe('t-new')
    expect(useUIStore.getState().isOxeAgentsOpen).toBe(true)
    expect(create).toHaveBeenCalledWith({
      projectId: 'oxeagent:caju',
      rootPath: '/home/user/.oxespace/agents/caju',
      provider: 'codex',
      accountId: 'acc-work'
    })
    expect(configure).toHaveBeenCalledWith('t-new', { customAgentId: 'personal:caju', model: 'gpt-5', mode: 'plan' }, 0)
    expect(send).toHaveBeenCalledWith('t-new', 'Summarize open tasks')
    expect(leaveDraft).toHaveBeenCalled()
    expect(useThreadStore.getState().selectedId).toBe('t-new')

    // Opening an existing agent tab stays inside OxeAgents Studio and selects the thread
    openOxeAgentThread('t-new', leaveDraft)
    expect(useUIStore.getState().isOxeAgentsOpen).toBe(true)
  })
})

it('refreshes a mounted custom agent picker on confirmed catalog changes', async () => {
  const listCustomAgents = vi.fn()
    .mockResolvedValueOnce([{ id: 'personal:caju', instructions: 'first' }])
    .mockResolvedValueOnce([{ id: 'personal:caju', instructions: 'second' }])
  Object.defineProperty(window, 'oxe', {
    configurable: true,
    value: { thread: { listCustomAgents } }
  })
  const { result } = renderHook(() => useCustomAgents('/repos/test'))
  await waitFor(() => expect(result.current[0]?.instructions).toBe('first'))
  act(() => useOxeAgentsStore.setState(state => ({ catalogRevision: state.catalogRevision + 1 })))
  await waitFor(() => expect(result.current[0]?.instructions).toBe('second'))
  expect(listCustomAgents).toHaveBeenCalledTimes(2)
})
