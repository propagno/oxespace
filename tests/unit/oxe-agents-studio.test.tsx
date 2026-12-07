import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Schedule, ScheduleInput } from '../../shared/schedule'
import type { SchedulesApi } from '../../shared/types/schedules-api'
import type { ConversationThread, ThreadSnapshot } from '../../shared/types/thread'
import { useAppThread } from '../../src/app/useAppThread'
import { changeLanguage } from '../../src/i18n'
import { OxeAgentsStudio } from '../../src/components/OxeAgents/OxeAgentsStudio'
import { ThreadGrid } from '../../src/components/Threads/ThreadGrid'
import { ThreadView } from '../../src/components/Threads/ThreadView'
import { AppStatusBar } from '../../src/components/Workspace/AppStatusBar'
import { __resetGitBranchCacheForTests } from '../../src/hooks/useGitBranch'
import { useAccountStore } from '../../src/store/account.store'
import { useAgentCreditsStore } from '../../src/store/agentCredits.store'
import {
  DEFAULT_OXE_AGENT_MEMORY_MAX_TOKENS,
  normalizeAgent,
  useOxeAgentsStore,
  type OxeAgentMemoryDetails,
  type OxeAgentMemorySaveInput,
  type OxeAgentSkillDetail,
  type OxeAgentSkillSaveInput,
  type OxeAgentStoreCreateInput,
  type OxeAgentStoreUpdateInput,
  type OxeAgentsBridgeApi,
  type OxePersonalAgentView
} from '../../src/store/oxe-agents.store'
import { useThreadStore } from '../../src/store/thread.store'

function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'agent'
}

function createInMemoryOxeAgentsBridge() {
  const agents = new Map<string, OxePersonalAgentView>()
  let seq = 1

  const computeMemory = (notes: string[], aboutYou: string, rawNotesOverride?: string): OxeAgentMemoryDetails => {
    const rawNotes = rawNotesOverride ?? (notes.length > 0 ? notes.map(n => `- ${n}`).join('\n') : '')
    return {
      summary: aboutYou,
      facts: [...notes],
      notes: [...notes],
      aboutYou,
      rawNotes,
      updatedAt: new Date().toISOString(),
      entryCount: notes.length,
      estimatedTokens: Math.ceil((rawNotes.length + aboutYou.length) / 4),
      maxTokens: DEFAULT_OXE_AGENT_MEMORY_MAX_TOKENS
    }
  }

  const bridge: OxeAgentsBridgeApi = {
    list: vi.fn(async () => Array.from(agents.values())),
    get: vi.fn(async idOrSlug => Array.from(agents.values()).find(a => a.id === idOrSlug || a.slug === idOrSlug) ?? null),
    create: vi.fn(async (input: OxeAgentStoreCreateInput) => {
      const id = `agent-${seq++}`
      const slug = input.slug ?? slugify(input.name)
      const now = new Date().toISOString()
      const brief = input.brief ?? input.instructions ?? ''
      const memory = computeMemory(input.notes ?? [], input.aboutYou ?? '')
      const record: OxePersonalAgentView = {
        id,
        slug,
        name: input.name,
        role: input.role ?? '',
        brief,
        instructions: brief,
        homePath: `/home/user/.oxespace/agents/${slug}`,
        face: {
          shape: input.face?.shape ?? 'mandacaru',
          color: input.face?.color ?? '#14B88A',
          eyeStyle: input.face?.eyeStyle ?? 'curious'
        },
        provider: input.provider ?? 'claude',
        accountId: input.accountId,
        model: input.model,
        mode: input.mode ?? 'agent',
        skills: [],
        memory,
        memoryCount: memory.notes.length,
        skillsCount: 0,
        state: 'idle',
        createdAt: now,
        updatedAt: now
      }
      agents.set(id, record)
      return record
    }),
    update: vi.fn(async (id: string, patch: OxeAgentStoreUpdateInput) => {
      const current = agents.get(id)
      if (!current) throw new Error('Agent not found')
      const nextBrief = patch.brief !== undefined ? patch.brief : patch.instructions !== undefined ? patch.instructions : current.brief
      const updated: OxePersonalAgentView = {
        ...current,
        name: patch.name ?? current.name,
        brief: nextBrief,
        instructions: nextBrief,
        face: patch.face ? { ...current.face, ...patch.face } : current.face,
        provider: patch.provider === null ? undefined : (patch.provider ?? current.provider),
        accountId: patch.accountId === null ? undefined : (patch.accountId ?? current.accountId),
        model: patch.model === null ? undefined : (patch.model ?? current.model),
        updatedAt: new Date(Date.now() + 1000).toISOString()
      }
      agents.set(id, updated)
      return updated
    }),
    delete: vi.fn(async (id: string) => agents.delete(id)),
    getMemory: vi.fn(async (id: string) => {
      const current = agents.get(id)
      if (!current) throw new Error('Agent not found')
      return current.memory
    }),
    addMemoryNote: vi.fn(async (id: string, note: string) => {
      const current = agents.get(id)
      if (!current) throw new Error('Agent not found')
      const notes = [...current.memory.notes, note.trim()]
      const memory = computeMemory(notes, current.memory.aboutYou)
      agents.set(id, { ...current, memory, memoryCount: notes.length })
      return memory
    }),
    removeMemoryNote: vi.fn(async (id: string, index: number) => {
      const current = agents.get(id)
      if (!current) throw new Error('Agent not found')
      const notes = current.memory.notes.filter((_, idx) => idx !== index)
      const memory = computeMemory(notes, current.memory.aboutYou)
      agents.set(id, { ...current, memory, memoryCount: notes.length })
      return memory
    }),
    saveMemory: vi.fn(async (id: string, data: OxeAgentMemorySaveInput) => {
      const current = agents.get(id)
      if (!current) throw new Error('Agent not found')
      const aboutYou = data.aboutYou ?? current.memory.aboutYou
      const rawNotes = data.rawNotes ?? current.memory.rawNotes
      const parsedNotes = rawNotes
        .split(/\r?\n/)
        .map(line => line.replace(/^\s*[-*•]\s+/, '').trim())
        .filter(Boolean)
      const memory = computeMemory(parsedNotes, aboutYou, rawNotes)
      agents.set(id, { ...current, memory, memoryCount: parsedNotes.length })
      return memory
    }),
    listSkills: vi.fn(async (id: string) => agents.get(id)?.skills ?? []),
    saveSkill: vi.fn(async (id: string, skill: OxeAgentSkillSaveInput) => {
      const current = agents.get(id)
      if (!current) throw new Error('Agent not found')
      const slug = skill.slug ?? slugify(skill.name)
      const saved: OxeAgentSkillDetail = {
        id: slug,
        slug,
        name: skill.name,
        description: skill.description,
        body: skill.body,
        enabled: skill.enabled ?? true,
        source: 'custom',
        relativePath: `skills/${slug}/SKILL.md`
      }
      const exists = current.skills.some(item => item.slug === slug)
      const nextSkills = exists
        ? current.skills.map(item => (item.slug === slug ? saved : item))
        : [...current.skills, saved]
      agents.set(id, { ...current, skills: nextSkills, skillsCount: nextSkills.length })
      return saved
    }),
    deleteSkill: vi.fn(async (id: string, slug: string) => {
      const current = agents.get(id)
      if (!current) return false
      const nextSkills = current.skills.filter(item => item.slug !== slug)
      const removed = nextSkills.length !== current.skills.length
      agents.set(id, { ...current, skills: nextSkills, skillsCount: nextSkills.length })
      return removed
    })
  }

  return { bridge, agents }
}

function makeThread(overrides: Partial<ConversationThread> = {}): ConversationThread {
  return {
    id: 'thread-agent-1',
    workspaceId: 'thread:oxeagent:cafune-matinal',
    projectId: 'oxeagent:cafune-matinal',
    rootPath: '/home/user/.oxespace/agents/cafune-matinal',
    provider: 'codex',
    nativeSessionId: null,
    title: 'Briefing de terça-feira',
    pinned: false,
    status: 'idle',
    createdAt: 1000,
    updatedAt: Date.now() - 2 * 60 * 60 * 1000,
    customAgentId: 'personal:cafune-matinal',
    ...overrides
  }
}

describe('OxeAgents Studio Redesign & P1/P2 Fixes', () => {
  let bridgeCtx: ReturnType<typeof createInMemoryOxeAgentsBridge>

  beforeEach(async () => {
    await changeLanguage('pt-BR')
    __resetGitBranchCacheForTests()
    bridgeCtx = createInMemoryOxeAgentsBridge()
    ;(window as unknown as { oxe?: Record<string, unknown> }).oxe = {
      oxeAgents: bridgeCtx.bridge
    }
    useOxeAgentsStore.getState().reset()
    useThreadStore.setState({
      threads: [],
      projects: [],
      selectedId: null,
      secondaryId: null,
      snapshot: null,
      snapshotCache: {},
      snapshotCacheOrder: []
    })
    useAccountStore.setState({
      accounts: [
        {
          id: 'acc-codex-work',
          provider: 'codex',
          label: 'Codex Trabalho',
          email: 'dev@oxespace.dev',
          isolated: true,
          isDefault: true,
          createdAt: 1,
          updatedAt: 1
        }
      ],
      accountsLoaded: true
    })
  })

  afterEach(async () => {
    cleanup()
    await changeLanguage('en')
    vi.restoreAllMocks()
    __resetGitBranchCacheForTests()
    useOxeAgentsStore.getState().reset()
    useThreadStore.setState({
      threads: [],
      projects: [],
      selectedId: null,
      secondaryId: null,
      snapshot: null,
      snapshotCache: {},
      snapshotCacheOrder: []
    })
    delete (window as unknown as { oxe?: Record<string, unknown> }).oxe
  })

  test('renders dedicated mascot halo empty state (no EmptyState 40x40 icon collision) and opens directly into Chat-First workspace after creation', async () => {
    const onStartChat = vi.fn(async () => 'thread-created-1')
    render(<OxeAgentsStudio onStartChat={onStartChat} />)

    const hero = await screen.findByTestId('oxe-agents-empty-hero')
    expect(within(hero).getByText('Criar seu primeiro agente de rotina')).toBeTruthy()
    expect(hero.querySelector('[data-mascot][data-shape="mandacaru"]')).not.toBeNull()
    expect(hero.querySelector('[class*="emptyIcon"]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Criar seu primeiro agente' }))
    fireEvent.change(screen.getByLabelText('Nome do agente'), { target: { value: 'Cafuné Matinal' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Codex' }))
    fireEvent.change(screen.getByLabelText('Brief (Rotina e personalidade)'), {
      target: { value: 'Organizar prioridades da manhã em 5 tópicos.' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Criar agente' }))

    // Directly lands in Chat workspace — ZERO "Visão geral" tab and ZERO "Powered by" copy
    expect(await screen.findByTestId('oxe-agent-fresh-chat')).toBeTruthy()
    expect(screen.queryByRole('tab', { name: 'Visão geral' })).toBeNull()
    expect(screen.queryByText(/Powered by/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /Nova conversa com/i })).toBeNull()

    // Localized header with Motor subtitle + Status pill + gear button
    expect(screen.getByText('Motor: Codex')).toBeTruthy()
    expect(screen.getByTestId('agent-status-pill')).toHaveTextContent('Pronto')
    expect(screen.getByRole('button', { name: 'Configurar agente' })).toBeTruthy()

    // Fresh starter canvas with 3 clickable pills
    expect(screen.getByText(/What shall we work on today\?|O que vamos fazer hoje\?/)).toBeTruthy()
    const starterGroup = screen.getByRole('group', { name: 'Sugestões para começar' })
    const starterButtons = within(starterGroup).getAllByRole('button')
    expect(starterButtons).toHaveLength(3)

    // Clicking a starter pill launches chat immediately
    fireEvent.click(starterButtons[0])
    await waitFor(() => {
      expect(onStartChat).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Cafuné Matinal', slug: 'cafune-matinal', homePath: '/home/user/.oxespace/agents/cafune-matinal' }),
        starterButtons[0].textContent
      )
    })
  })

  test('renders agent chat tabs in chronological createdAt asc order, supports + fresh draft and × tab archiving, and shows live rail badges', async () => {
    await bridgeCtx.bridge.create({
      name: 'Cafuné Matinal',
      provider: 'claude',
      brief: 'Rotina matinal.'
    })
    const archiveSpy = vi.fn(async () => true)
    ;(window as unknown as { oxe?: Record<string, unknown> }).oxe = {
      oxeAgents: bridgeCtx.bridge,
      thread: { archive: archiveSpy }
    }

    const older = makeThread({
      id: 't-older',
      title: 'Primeira conversa',
      createdAt: 1000,
      updatedAt: Date.now() - 10 * 60 * 1000,
      status: 'running'
    })
    const newer = makeThread({
      id: 't-newer',
      title: 'Segunda conversa',
      createdAt: 2000,
      updatedAt: Date.now() - 3 * 60 * 60 * 1000,
      status: 'idle'
    })
    useThreadStore.setState({ threads: [newer, older] })

    const onStartChat = vi.fn()
    const onOpenThread = vi.fn()
    render(<OxeAgentsStudio onStartChat={onStartChat} onOpenThread={onOpenThread} />)

    // Tab order must be chronological createdAt asc (Primeira before Segunda)
    const tablist = await screen.findByRole('tablist', { name: 'Conversas do agente' })
    const tabs = within(tablist).getAllByRole('tab')
    expect(tabs.map(tab => tab.textContent)).toEqual(['Primeira conversa', 'Segunda conversa'])

    // Status pill reflects 1 working thread and left rail shows working count badge "1"
    expect(screen.getByTestId('agent-status-pill')).toHaveTextContent('1 trabalhando')
    const rail = screen.getByLabelText('Agentes')
    expect(within(rail).getByLabelText('1 trabalhando')).toHaveTextContent('1')

    // Clicking + opens virtual "Nova conversa" tab & fresh starter canvas
    fireEvent.click(screen.getByRole('button', { name: 'Nova conversa' }))
    expect(await screen.findByTestId('oxe-agent-fresh-chat')).toBeTruthy()
    expect(within(tablist).getByRole('tab', { name: 'Nova conversa' })).toHaveAttribute('aria-selected', 'true')
    expect(onStartChat).not.toHaveBeenCalled()

    // Clicking × on a tab archives it cleanly without bubbling
    fireEvent.click(screen.getByRole('button', { name: 'Fechar conversa Primeira conversa' }))
    await waitFor(() => {
      expect(archiveSpy).toHaveBeenCalledWith('t-older')
    })
    await waitFor(() => {
      expect(within(tablist).queryByRole('tab', { name: 'Primeira conversa' })).toBeNull()
    })
  })

  test('Settings/Memory/Skills polish: explicit × close button, pt-BR copy, Reverter button, ghost danger delete, and ghost skill Cancelar', async () => {
    await bridgeCtx.bridge.create({
      name: 'Guardião de Rotina',
      provider: 'codex',
      brief: 'Organizar prioridades da equipe.'
    })

    render(<OxeAgentsStudio onStartChat={vi.fn()} />)
    expect(await screen.findByTestId('oxe-agent-fresh-chat')).toBeTruthy()

    // Open settings -> explicit × "Voltar ao chat" appears
    fireEvent.click(screen.getByRole('button', { name: 'Configurar agente' }))
    expect(await screen.findByTestId('oxe-agent-config-tabs')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Voltar ao chat' })).toBeTruthy()

    // Localized "Pasta do agente" + subtitle (no "Home")
    expect(screen.getByText('Pasta do agente')).toBeTruthy()
    expect(screen.getByText('Espaço próprio para conversas, memória e skills deste agente.')).toBeTruthy()
    expect(screen.queryByText('Home')).toBeNull()

    // Delete button is subtle ghost (not solid danger)
    const deleteBtn = screen.getByRole('button', { name: 'Excluir agente' })
    expect(deleteBtn).toHaveAttribute('data-variant', 'ghost')

    // ConfirmDialog keeps solid danger variant on its destructive confirmation action
    fireEvent.click(deleteBtn)
    const confirmDialog = await screen.findByRole('dialog')
    expect(within(confirmDialog).getByRole('button', { name: 'Excluir agente' })).toHaveAttribute('data-variant', 'danger')
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Cancelar' }))

    // Editing shows Reverter ghost button and clicking it restores initial value
    const nameField = screen.getByLabelText('Nome') as HTMLInputElement
    fireEvent.change(nameField, { target: { value: 'Nome Temporário' } })
    const revertBtn = screen.getByRole('button', { name: 'Reverter' })
    expect(revertBtn).toHaveAttribute('data-variant', 'ghost')
    fireEvent.click(revertBtn)
    expect(nameField.value).toBe('Guardião de Rotina')
    expect(screen.queryByRole('button', { name: 'Reverter' })).toBeNull()

    // Memory tab uses "Markdown" (not "Raw")
    fireEvent.click(screen.getByRole('tab', { name: /Memória/i }))
    expect(await screen.findByTestId('oxe-agent-memory-tab')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Markdown' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Raw' })).toBeNull()

    // Skills tab form Cancelar button uses ghost variant
    fireEvent.click(screen.getByRole('tab', { name: /Skills/i }))
    expect(await screen.findByTestId('oxe-agent-skills-tab')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Nova skill' }))
    const cancelBtn = screen.getByRole('button', { name: 'Cancelar' })
    expect(cancelBtn).toHaveAttribute('data-variant', 'ghost')

    // Explicit × returns cleanly to chat
    fireEvent.click(screen.getByRole('button', { name: 'Voltar ao chat' }))
    expect(await screen.findByTestId('oxe-agent-fresh-chat')).toBeTruthy()
  })

  test('normalizeAgent preserves raw.homePath', () => {
    const normalized = normalizeAgent({
      id: 'agent-home-1',
      name: 'QA Arquiteto',
      homePath: 'C:\\Users\\dev\\.oxespace\\agents\\qa-arquiteto'
    })
    expect(normalized.homePath).toBe('C:\\Users\\dev\\.oxespace\\agents\\qa-arquiteto')
  })

  test('embedded ThreadView with standaloneAgent skips git/PR/ThreadHeader and renders agent-centric empty state', () => {
    const getBranch = vi.fn(async () => ({ branch: 'main', detached: false, shortSha: 'abc1234', error: null }))
    const getPrStatus = vi.fn(async () => null)
    ;(window as unknown as { oxe?: Record<string, unknown> }).oxe = {
      git: { getBranch },
      github: { getPullRequestStatus: getPrStatus },
      thread: {
        commands: vi.fn(async () => ({ commands: [] })),
        send: vi.fn(async () => undefined)
      }
    }

    const thread = makeThread({ id: 't-standalone-empty', title: 'Nova conversa' })
    const snapshot: ThreadSnapshot = { thread, events: [] }
    useThreadStore.setState({
      threads: [thread],
      selectedId: thread.id,
      snapshot,
      snapshotCache: { [thread.id]: snapshot }
    })

    const { container } = render(
      <ThreadView
        threadId={thread.id}
        standaloneAgent={{
          name: 'Cafuné Matinal',
          brief: 'Organizar prioridades do dia.',
          provider: 'codex',
          starters: ['Planejar a próxima entrega', 'Resumir prioridades do dia', 'Escrever um rascunho']
        }}
      />
    )

    expect(container.querySelector('.thread-header')).toBeNull()
    expect(screen.getByTestId('standalone-agent-empty')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Cafuné Matinal' })).toBeTruthy()
    expect(screen.getByText('Planejar a próxima entrega')).toBeTruthy()
    expect(screen.queryByText(/alterações não commitadas|compilar e executar/i)).toBeNull()
    expect(getBranch).not.toHaveBeenCalled()
    expect(getPrStatus).not.toHaveBeenCalled()
  })

  test('useAppThread and ThreadGrid render oxeagent:* personal space threads cleanly without git/PR polling', () => {
    const getBranch = vi.fn(async () => ({ branch: 'main', detached: false, shortSha: 'abc1234', error: null }))
    const getPrStatus = vi.fn(async () => null)
    ;(window as unknown as { oxe?: Record<string, unknown> }).oxe = {
      oxeAgents: bridgeCtx.bridge,
      git: { getBranch },
      github: { getPullRequestStatus: getPrStatus },
      thread: { commands: vi.fn(async () => ({ commands: [] })), send: vi.fn(async () => undefined) }
    }

    const agent = normalizeAgent({
      id: 'a-qa-personal',
      slug: 'qa-arquiteto',
      name: 'QA Arquiteto',
      provider: 'codex',
      brief: 'Auditar qualidade e contratos do sistema.',
      homePath: '/home/user/.oxespace/agents/qa-arquiteto'
    })
    useOxeAgentsStore.setState({ agents: [agent], selectedId: agent.id, loaded: true })

    const agentThread = makeThread({
      id: 't-agent-personal',
      projectId: 'oxeagent:qa-arquiteto',
      rootPath: '/home/user/.oxespace/agents/qa-arquiteto',
      title: 'Auditoria pessoal',
      customAgentId: 'personal:qa-arquiteto'
    })
    const agentSnapshot: ThreadSnapshot = { thread: agentThread, events: [] }
    useThreadStore.setState({
      threads: [agentThread],
      selectedId: agentThread.id,
      snapshot: agentSnapshot,
      snapshotCache: { [agentThread.id]: agentSnapshot }
    })

    const { result } = renderHook(() => useAppThread())
    expect(result.current?.id).toBe('t-agent-personal')
    expect(result.current?.projectId).toBe('oxeagent:qa-arquiteto')

    render(<ThreadGrid />)
    expect(screen.getByText('Auditoria pessoal')).toBeTruthy()
    expect(screen.getByTestId('standalone-agent-empty')).toBeTruthy()
    expect(screen.getByText('Auditar qualidade e contratos do sistema.')).toBeTruthy()
    expect(getBranch).not.toHaveBeenCalled()
    expect(getPrStatus).not.toHaveBeenCalled()

    // Regular project thread still surfaces normally in useAppThread
    const regularThread = makeThread({
      id: 't-regular-1',
      projectId: 'proj-oxespace',
      rootPath: '/repos/oxespace',
      title: 'Regular repo chat'
    })
    act(() => {
      useThreadStore.setState({
        threads: [agentThread, regularThread],
        selectedId: regularThread.id,
        snapshot: { thread: regularThread, events: [] }
      })
    })
    expect(result.current?.id).toBe('t-regular-1')
  })

  test('AppStatusBar in agentsMode renders active agent identity + home path, skips git, and passes agent provider to UsageStatus', async () => {
    const getBranch = vi.fn(async () => ({ branch: 'main', detached: false, shortSha: null, error: null }))
    ;(window as unknown as { oxe?: Record<string, unknown> }).oxe = {
      git: { getBranch },
      terminal: { stop: vi.fn(async () => undefined) }
    }

    const agent = normalizeAgent({
      id: 'a-qa',
      slug: 'qa-arquiteto',
      name: 'QA Arquiteto',
      provider: 'codex',
      homePath: '/home/user/.oxespace/agents/qa-arquiteto'
    })
    useOxeAgentsStore.setState({ agents: [agent], selectedId: agent.id, loaded: true })
    useAgentCreditsStore.setState({
      byProvider: {
        codex: {
          provider: 'codex',
          available: true,
          installed: true,
          planLabel: null,
          windows: [{ kind: 'session', usedPct: 24, resetsAtMs: null }],
          observedAtMs: Date.now(),
          stale: false
        }
      },
      loading: {}
    } as never)

    render(<AppStatusBar docked agentsMode workspace={null} activePaneId={null} />)

    const agentChip = await screen.findByTestId('statusbar-agent')
    expect(agentChip).toHaveTextContent('QA Arquiteto')
    expect(agentChip).toHaveTextContent('~/.oxespace/agents/qa-arquiteto')
    expect(screen.queryByText(/Nenhum projeto selecionado/i)).toBeNull()
    expect(getBranch).not.toHaveBeenCalled()

    const usage = await screen.findByTestId('usage-status')
    expect(usage).toHaveTextContent(/Codex\s+24%/)
  })

  test('Rotinas tab manages agent schedules via window.oxe.schedules (filter, create, toggle, runNow, remove) and falls back gracefully without schedules IPC', async () => {
    await bridgeCtx.bridge.create({
      name: 'Cafuné Matinal',
      provider: 'codex',
      model: 'gpt-5-codex',
      brief: 'Resumir prioridades e pendências do dia.'
    })

    const listeners = new Set<() => void>()
    const emit = (): void => {
      for (const listener of listeners) listener()
    }
    let seq = 1
    let items: Schedule[] = [
      {
        id: 'sched-other-project',
        name: 'Build do repo principal',
        projectId: 'proj-oxespace',
        rootPath: '/repos/oxespace',
        provider: 'claude',
        model: null,
        access: 'read-only',
        prompt: 'Checar testes',
        rule: { kind: 'daily', time: '08:00', days: [1, 2, 3, 4, 5] },
        enabled: true,
        catchUp: false,
        createdAt: 100,
        updatedAt: 100,
        nextRunAt: null,
        lastRunAt: null,
        failures: 0,
        pausedReason: null
      }
    ]

    const schedulesApi: SchedulesApi = {
      state: vi.fn(async () => ({ paused: false, schedules: [...items] })),
      runs: vi.fn(async () => []),
      save: vi.fn(async (input: ScheduleInput) => {
        const now = Date.now()
        const existing = input.id ? items.find(s => s.id === input.id) : undefined
        const saved: Schedule = {
          id: existing?.id ?? `sched-agent-${seq++}`,
          name: input.name,
          projectId: input.projectId,
          rootPath: input.rootPath,
          provider: input.provider,
          model: input.model ?? null,
          access: input.access,
          prompt: input.prompt,
          rule: input.rule,
          enabled: input.enabled ?? existing?.enabled ?? true,
          catchUp: input.catchUp ?? false,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
          nextRunAt: now + 3_600_000,
          lastRunAt: existing?.lastRunAt ?? null,
          failures: 0,
          pausedReason: null
        }
        items = existing ? items.map(s => (s.id === saved.id ? saved : s)) : [...items, saved]
        emit()
        return { ok: true as const, value: saved }
      }),
      setEnabled: vi.fn(async ({ id, enabled }: { id: string; enabled: boolean }) => {
        items = items.map(s => (s.id === id ? { ...s, enabled } : s))
        emit()
        return { ok: true as const, value: undefined }
      }),
      setPaused: vi.fn(async () => undefined),
      runNow: vi.fn(async (scheduleId: string) => {
        emit()
        return {
          ok: true as const,
          value: {
            id: 'run-1',
            scheduleId,
            dueAt: Date.now(),
            at: Date.now(),
            outcome: 'started' as const,
            threadId: 'thread-run-1',
            detail: null
          }
        }
      }),
      remove: vi.fn(async (scheduleId: string) => {
        items = items.filter(s => s.id !== scheduleId)
        emit()
      }),
      onChanged: vi.fn((listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      })
    }

    ;(window as unknown as { oxe?: Record<string, unknown> }).oxe = {
      oxeAgents: bridgeCtx.bridge,
      schedules: schedulesApi
    }

    render(<OxeAgentsStudio onStartChat={vi.fn()} />)
    expect(await screen.findByTestId('oxe-agent-fresh-chat')).toBeTruthy()

    // Open Settings -> Rotinas tab exists with badge "0" (unrelated project schedule filtered out)
    fireEvent.click(screen.getByRole('button', { name: 'Configurar agente' }))
    const routinesTab = await screen.findByRole('tab', { name: /Rotinas/i })
    expect(routinesTab).toHaveTextContent('0')

    fireEvent.click(routinesTab)
    expect(await screen.findByTestId('oxe-agent-routines-tab')).toBeTruthy()
    expect(screen.queryByText('Build do repo principal')).toBeNull()

    // Open inline creation form; prompt is prefilled from agent.brief
    fireEvent.click(screen.getByRole('button', { name: 'Nova rotina' }))
    const promptArea = screen.getByLabelText('Instrução da rotina') as HTMLTextAreaElement
    expect(promptArea.value).toBe('Resumir prioridades e pendências do dia.')

    fireEvent.change(screen.getByLabelText('Nome da rotina'), { target: { value: 'Resumo matinal' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Dias úteis' }))
    fireEvent.change(screen.getByLabelText('Horário'), { target: { value: '08:30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar rotina' }))

    await waitFor(() => {
      expect(schedulesApi.save).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Resumo matinal',
          projectId: 'oxeagent:cafune-matinal',
          rootPath: '/home/user/.oxespace/agents/cafune-matinal',
          provider: 'codex',
          model: 'gpt-5-codex',
          access: 'read-only',
          rule: { kind: 'daily', time: '08:30', days: [1, 2, 3, 4, 5] }
        })
      )
    })

    // Card renders pt-BR rule summary, Ativa badge, and tab count updates to 1
    expect(await screen.findByText('Resumo matinal')).toBeTruthy()
    expect(screen.getByText('Seg–Sex às 08:30')).toBeTruthy()
    expect(screen.getByText('Ativa')).toBeTruthy()
    expect(routinesTab).toHaveTextContent('1')

    // Run now
    fireEvent.click(screen.getByRole('button', { name: 'Executar agora Resumo matinal' }))
    await waitFor(() => {
      expect(schedulesApi.runNow).toHaveBeenCalledWith('sched-agent-1')
    })

    // Toggle off -> Pausada
    fireEvent.click(screen.getByRole('switch', { name: 'Pausar rotina Resumo matinal' }))
    await waitFor(() => {
      expect(schedulesApi.setEnabled).toHaveBeenCalledWith({ id: 'sched-agent-1', enabled: false })
    })
    expect(await screen.findByText('Pausada')).toBeTruthy()

    // Remove routine -> card disappears and badge returns to 0
    fireEvent.click(screen.getByRole('button', { name: 'Remover rotina Resumo matinal' }))
    await waitFor(() => {
      expect(schedulesApi.remove).toHaveBeenCalledWith('sched-agent-1')
    })
    await waitFor(() => {
      expect(screen.queryByText('Resumo matinal')).toBeNull()
      expect(routinesTab).toHaveTextContent('0')
    })
  })

  test('Starter composer inline provider picker updates agent provider and model pill opens Settings', async () => {
    const user = userEvent.setup()
    await bridgeCtx.bridge.create({
      name: 'Cafuné Matinal',
      provider: 'codex',
      model: 'gpt-5-codex',
      brief: 'Rotina matinal.'
    })

    render(<OxeAgentsStudio onStartChat={vi.fn()} />)
    expect(await screen.findByTestId('oxe-agent-fresh-chat')).toBeTruthy()

    const providerPicker = screen.getByTestId('composer-provider-picker')
    expect(providerPicker).toHaveTextContent('Codex')
    expect(providerPicker.querySelector('[data-provider="codex"]')).not.toBeNull()

    const modelPicker = screen.getByTestId('composer-model-picker')
    expect(modelPicker).toHaveTextContent('gpt-5-codex')

    // Switch provider inline via Menu -> calls updateAgent(id, { provider: 'antigravity' })
    await user.click(providerPicker)
    const antigravityOption = await screen.findByRole('menuitem', { name: /Antigravity/i })
    await user.click(antigravityOption)

    await waitFor(() => {
      expect(bridgeCtx.bridge.update).toHaveBeenCalledWith('agent-1', { provider: 'antigravity' })
    })
    expect(await screen.findByText('Motor: Antigravity')).toBeTruthy()
    expect(screen.getByTestId('composer-provider-picker')).toHaveTextContent('Antigravity')

    // Clicking the model pill opens Settings tab cleanly
    fireEvent.click(screen.getByTestId('composer-model-picker'))
    expect(await screen.findByTestId('oxe-agent-config-tabs')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Configurações' })).toHaveAttribute('aria-selected', 'true')
  })
})
