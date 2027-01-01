import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ConversationThread, ThreadSnapshot } from '../../shared/types/thread'
import { AgentStudioCanvas } from '../../src/components/OxeAgents/AgentStudioCanvas'
import { AgentStudioRail } from '../../src/components/OxeAgents/AgentStudioRail'
import { ThreadGrid } from '../../src/components/Threads/ThreadGrid'
import { ThreadSidebar } from '../../src/components/Threads/ThreadSidebar'
import { changeLanguage } from '../../src/i18n'
import { normalizeAgent, useOxeAgentsStore } from '../../src/store/oxe-agents.store'
import { useThreadStore } from '../../src/store/thread.store'
import { useUIStore } from '../../src/store/ui.store'

// Rollback coverage. The default four-mode layout is exercised in agent-mode.test and agent-mode.spec.
vi.mock('../../src/app/agentMode', () => ({ agentModeEnabled: false }))

function makeThread(overrides: Partial<ConversationThread> = {}): ConversationThread {
  return {
    id: 't-1',
    workspaceId: 'thread:proj-1',
    projectId: 'proj-1',
    rootPath: '/repos/app',
    provider: 'claude',
    nativeSessionId: null,
    title: 'Conversa de projeto',
    pinned: false,
    status: 'idle',
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides
  }
}

describe('Fluxo 2 · Conversas de agentes em Espaço Pessoal vivem na aba Conversas', () => {
  beforeEach(async () => {
    await changeLanguage('pt-BR')
    useOxeAgentsStore.getState().reset()
    useUIStore.setState({
      isOxeAgentsOpen: false,
      threadSidebarTab: 'conversations',
      studioTarget: null,
      lastRegularSelectedId: null,
      collapsedSidebars: { code: false, thread: false }
    })
    useThreadStore.setState({
      threads: [],
      projects: [
        {
          projectId: 'proj-1',
          displayName: 'oxe-demo',
          identityLabel: '/repos/app',
          hidden: false,
          contexts: [{ rootPath: '/repos/app', label: 'oxe-demo' }]
        }
      ],
      listLoaded: true,
      loading: false,
      selectedId: null,
      secondaryId: null,
      snapshot: null,
      snapshotCache: {},
      snapshotCacheOrder: [],
      hiddenProjects: [],
      unreadIds: [],
      errors: {}
    })
  })

  afterEach(async () => {
    cleanup()
    vi.restoreAllMocks()
    await changeLanguage('en')
    delete (window as unknown as { oxe?: unknown }).oxe
  })

  test('revalida a lista vazia ao entrar e permite reler agentes recuperados sem recriar a conversa', async () => {
    const thread = makeThread({ projectId: 'oxeagent:caju', customAgentId: 'personal:caju' })
    useThreadStore.setState({ threads: [thread] })
    useOxeAgentsStore.setState({ loaded: true, agents: [] })
    const list = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'id-caju', slug: 'caju', name: 'Caju' }])
    ;(window as unknown as { oxe: unknown }).oxe = { oxeAgents: { list } }
    render(<AgentStudioRail />)
    expect(await screen.findByText(/conversas de agentes/i)).toBeTruthy()
    expect(list).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Atualizar agentes pessoais' }))
    expect(await screen.findByText('Caju')).toBeTruthy()
    expect(screen.queryByText(/conversas de agentes/i)).toBeNull()
    expect(useThreadStore.getState().threads).toEqual([thread])
    expect(list).toHaveBeenCalledTimes(2)
  })

  test('mostra a pendência do agente mesmo quando outra conversa está em andamento', async () => {
    const agent = normalizeAgent({ id: 'id-caju', slug: 'caju', name: 'Caju' })
    useOxeAgentsStore.setState({ loaded: true, agents: [agent] })
    useThreadStore.setState({ threads: [
      makeThread({ id: 'busy', customAgentId: 'personal:caju', status: 'running' }),
      makeThread({ id: 'request', projectId: 'oxeagent:caju', status: 'approval' })
    ] })
    render(<AgentStudioRail />)
    const row = await screen.findByTestId('rail-personal-agent-caju')
    expect(within(row).getByText('Precisa de você')).toBeVisible()
    expect(row).toHaveAccessibleName(/Caju.*Precisa de você/)
    expect(within(row).queryByText('Trabalhando')).toBeNull()
  })

  test('keeps a new profile distinct from a failed refresh', async () => {
    await changeLanguage('en')
    const list = vi.fn().mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('offline'))
    ;(window as unknown as { oxe: unknown }).oxe = { oxeAgents: { list } }
    render(<AgentStudioRail />)
    expect(await screen.findByText('No personal agents created yet')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh personal agents' }))
    expect(await screen.findByText('Could not load personal agents.')).toBeTruthy()
    expect(screen.queryByText('No personal agents created yet')).toBeNull()
    expect(list).toHaveBeenCalledTimes(2)
  })

  test('cria conversa em Espaço Pessoal pelo AgentStudioCanvas, troca para Conversas, abre no ThreadGrid sem Git/PR e lista na seção Espaço Pessoal', async () => {
    const personalAgent = normalizeAgent({
      id: 'agent-proto',
      slug: 'oxe-frontend-prototyper',
      name: 'OXE Frontend Prototyper',
      role: 'Design Engineer',
      provider: 'antigravity',
      workspaceScope: 'personal',
      brief: 'Criar protótipos visuais interativos no OXESpace.',
      homePath: '/home/dev/.oxespace/agents/oxe-frontend-prototyper'
    })
    useOxeAgentsStore.setState({ agents: [personalAgent], selectedId: personalAgent.id, loaded: true })
    useUIStore.setState({ threadSidebarTab: 'agents', studioTarget: { kind: 'personal', id: personalAgent.id } })

    const createdThread = makeThread({
      id: 't-personal-created',
      workspaceId: 'thread:oxeagent:oxe-frontend-prototyper',
      projectId: 'oxeagent:oxe-frontend-prototyper',
      rootPath: '/home/dev/.oxespace/agents/oxe-frontend-prototyper',
      provider: 'antigravity',
      title: 'Nova conversa pessoal',
      customAgentId: 'personal:oxe-frontend-prototyper'
    })
    const createdSnapshot: ThreadSnapshot = { thread: createdThread, events: [] }

    const getBranch = vi.fn(async () => ({ branch: 'main', detached: false, shortSha: 'abc1234', error: null }))
    const getPrStatus = vi.fn(async () => null)
    const createMock = vi.fn(async () => createdSnapshot)
    const configureMock = vi.fn(async () => createdSnapshot)

    ;(window as unknown as { oxe?: unknown }).oxe = {
      git: { getBranch },
      github: { getPullRequestStatus: getPrStatus },
      thread: {
        create: createMock,
        configure: configureMock,
        commands: vi.fn(async () => ({ commands: [] })),
        send: vi.fn(async () => undefined)
      }
    }

    const { unmount } = render(<AgentStudioCanvas />)
    fireEvent.click(screen.getByTestId('studio-new-conversation-btn'))

    await waitFor(() => {
      expect(createMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'oxeagent:oxe-frontend-prototyper',
          rootPath: '/home/dev/.oxespace/agents/oxe-frontend-prototyper',
          provider: 'antigravity'
        })
      )
    })

    await waitFor(() => {
      expect(useUIStore.getState().threadSidebarTab).toBe('conversations')
      expect(useThreadStore.getState().selectedId).toBe('t-personal-created')
    })
    unmount()

    // Now render OxeChat Conversas surface (ThreadSidebar + ThreadGrid) and verify everything is open and visible
    render(
      <div>
        <ThreadSidebar onCreate={vi.fn()} />
        <ThreadGrid />
      </div>
    )

    // Sidebar shows dedicated Agentes section with the new thread selected and mascot rendered
    const personalSection = screen.getByTestId('thread-personal-space-section')
    expect(within(personalSection).getByText('Agentes')).toBeTruthy()
    expect(within(personalSection).getByText('Nova conversa pessoal')).toBeTruthy()
    expect(within(personalSection).getByTestId('thread-row-agent-mascot')).toBeTruthy()

    // Git project group stays separate and does not contain the personal thread
    const projectSection = document.querySelector('.thread-project-group') as HTMLElement
    expect(projectSection).toBeTruthy()
    expect(within(projectSection).queryByText('Nova conversa pessoal')).toBeNull()

    // ThreadGrid renders the personal agent empty state + lean header (never "Comece sua primeira conversa")
    expect(screen.queryByText(/Comece sua primeira conversa/i)).toBeNull()
    expect(screen.getByTestId('standalone-agent-empty')).toBeTruthy()
    expect(screen.getByText('Criar protótipos visuais interativos no OXESpace.')).toBeTruthy()
    expect(document.querySelector('[data-ui="chat-header"]')).not.toBeNull()
    expect(getBranch).not.toHaveBeenCalled()
    expect(getPrStatus).not.toHaveBeenCalled()
  })

  test('ThreadSidebar oculta Espaço Pessoal quando não há threads pessoais e conta threads pessoais em stateCounts e busca por nome do agente', () => {
    const personalAgent = normalizeAgent({
      id: 'agent-brief',
      slug: 'cafune-matinal',
      name: 'Cafuné Matinal',
      provider: 'claude',
      workspaceScope: 'personal'
    })
    useOxeAgentsStore.setState({ agents: [personalAgent], loaded: true })

    const { rerender } = render(<ThreadSidebar onCreate={vi.fn()} />)
    expect(screen.queryByTestId('thread-personal-space-section')).toBeNull()

    const personalThread = makeThread({
      id: 't-personal-running',
      workspaceId: 'thread:oxeagent:cafune-matinal',
      projectId: 'oxeagent:cafune-matinal',
      rootPath: '/home/dev/.oxespace/agents/cafune-matinal',
      title: 'Briefing diário',
      status: 'running',
      customAgentId: 'personal:cafune-matinal'
    })
    useThreadStore.setState({ threads: [personalThread] })
    rerender(<ThreadSidebar onCreate={vi.fn()} />)

    const personalSection = screen.getByTestId('thread-personal-space-section')
    expect(within(personalSection).getByText('Briefing diário')).toBeTruthy()

    // State counts reflect the running personal space conversation
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar por estado' }))
    const stateFilterGroup = document.querySelector('.sidebar-state-filter') as HTMLElement
    expect(within(stateFilterGroup).getByRole('radio', { name: /Todos/i })).toHaveTextContent('1')
    expect(within(stateFilterGroup).getByRole('radio', { name: /Trabalhando/i })).toHaveTextContent('1')

    // Searching by personal agent name finds the conversation
    const filterInput = screen.getByLabelText('Filtrar conversas')
    fireEvent.change(filterInput, { target: { value: 'Cafuné' } })
    expect(within(screen.getByTestId('thread-personal-space-section')).getByText('Briefing diário')).toBeTruthy()
  })
})
