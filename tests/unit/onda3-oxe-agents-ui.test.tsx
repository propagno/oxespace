import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ConversationThread } from '../../shared/types/thread'
import { OxeAgentsStudio } from '../../src/components/OxeAgents/OxeAgentsStudio'
import { changeLanguage } from '../../src/i18n'
import { useAccountStore } from '../../src/store/account.store'
import {
  DEFAULT_OXE_AGENT_MEMORY_MAX_TOKENS,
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
    get: vi.fn(async idOrSlug => {
      return Array.from(agents.values()).find(a => a.id === idOrSlug || a.slug === idOrSlug) ?? null
    }),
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

function makeBoundThread(overrides: Partial<ConversationThread> = {}): ConversationThread {
  return {
    id: 'thread-routine-1',
    workspaceId: 'ws-1',
    projectId: 'proj-1',
    rootPath: '/repo',
    provider: 'codex',
    nativeSessionId: null,
    title: 'Briefing de terça-feira',
    pinned: false,
    status: 'idle',
    createdAt: 1000,
    updatedAt: 2000,
    customAgentId: 'personal:cafune-matinal',
    ...overrides
  }
}

describe('Onda 3 · OxeAgents Personal Studio UI & Store', () => {
  let bridgeCtx: ReturnType<typeof createInMemoryOxeAgentsBridge>

  beforeEach(async () => {
    await changeLanguage('pt-BR')
    bridgeCtx = createInMemoryOxeAgentsBridge()
    ;(window as unknown as { oxe?: Record<string, unknown> }).oxe = {
      oxeAgents: bridgeCtx.bridge
    }
    useOxeAgentsStore.getState().reset()
    useThreadStore.setState({ threads: [] })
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
    useOxeAgentsStore.getState().reset()
    useThreadStore.setState({ threads: [] })
    delete (window as unknown as { oxe?: Record<string, unknown> }).oxe
  })

  test('renders inspiring empty state with Sergipe mascot and zero pre-baked bots, then creates an agent with Caranguejo face', async () => {
    const onStartChat = vi.fn()
    const onOpenThread = vi.fn()

    render(<OxeAgentsStudio onStartChat={onStartChat} onOpenThread={onOpenThread} />)

    // Empty state appears with zero canned bots (verbose helper prose tucked into InfoHint)
    expect(await screen.findByText('Criar seu primeiro agente de rotina')).toBeTruthy()
    expect(within(screen.getByTestId('oxe-agents-empty-hero')).getByTestId('info-hint')).toBeTruthy()
    expect(document.querySelector('[data-mascot][data-shape="mandacaru"]')).not.toBeNull()

    // Enter create flow
    fireEvent.click(screen.getByRole('button', { name: 'Criar seu primeiro agente' }))
    expect(screen.getByTestId('create-agent-form')).toBeTruthy()

    // Choose Caranguejo shape + Coral Atalaia (#FF5E3A)
    fireEvent.click(document.querySelector('[data-shape-option="caranguejo"]') as HTMLElement)
    fireEvent.click(document.querySelector('[data-color-option="#FF5E3A"]') as HTMLElement)

    fireEvent.change(screen.getByLabelText('Nome do agente'), { target: { value: 'Cafuné Matinal' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Codex' }))
    fireEvent.change(screen.getByLabelText('Brief (Rotina e personalidade)'), {
      target: { value: 'Resumir PRs e pendências da manhã em 5 tópicos.' }
    })

    fireEvent.click(screen.getByRole('button', { name: 'Criar agente' }))

    await waitFor(() => {
      expect(bridgeCtx.bridge.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Cafuné Matinal',
          provider: 'codex',
          brief: 'Resumir PRs e pendências da manhã em 5 tópicos.',
          face: { shape: 'caranguejo', color: '#FF5E3A', eyeStyle: 'curious' }
        })
      )
    })

    // Featured stage displays the new Caranguejo mascot & localized engine subtitle
    const stage = await screen.findByTestId('featured-mascot-stage')
    expect(stage.querySelector('[data-mascot][data-shape="caranguejo"]')).not.toBeNull()
    expect(within(stage).getByText('Cafuné Matinal')).toBeTruthy()
    expect(screen.getByText('Motor: Codex')).toBeTruthy()

    // Seed a bound thread and verify the horizontal tab bar shows it (with no duplicate Conversas section)
    act(() => {
      useThreadStore.setState({ threads: [makeBoundThread()] })
    })

    expect(screen.queryByRole('heading', { name: 'Conversas' })).toBeNull()
    const threadTab = await screen.findByRole('tab', { name: /Briefing de terça-feira/ })
    fireEvent.click(threadTab)
    expect(onOpenThread).toHaveBeenCalledWith('thread-routine-1')
    expect(screen.getByTestId('oxe-agent-embedded-chat')).toBeTruthy()

    // Click '+' to open a fresh conversation starter and send a quick prompt
    fireEvent.click(screen.getByRole('button', { name: 'Nova conversa' }))
    const quickInput = screen.getByPlaceholderText('Enviar mensagem para Cafuné Matinal…')
    fireEvent.change(quickInput, { target: { value: 'Quais PRs precisam de revisão hoje?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem para Cafuné Matinal' }))

    expect(onStartChat).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Cafuné Matinal', slug: 'cafune-matinal' }),
      'Quais PRs precisam de revisão hoje?'
    )
    expect((quickInput as HTMLInputElement).value).toBe('')
  })

  test('switches to Settings, Memory (notes + budget meter + markdown), Skills (CRUD), and deletes agent via ConfirmDialog', async () => {
    await bridgeCtx.bridge.create({
      name: 'Guardião de Rotina',
      provider: 'codex',
      brief: 'Organizar prioridades da equipe.',
      face: { shape: 'caranguejo', color: '#FF5E3A', eyeStyle: 'curious' }
    })

    const onStartChat = vi.fn()
    render(<OxeAgentsStudio onStartChat={onStartChat} />)

    expect(await screen.findByText('O que vamos fazer hoje?')).toBeTruthy()

    // Open Settings via top-right gear IconButton
    fireEvent.click(screen.getByRole('button', { name: 'Configurar agente' }))
    expect(await screen.findByTestId('oxe-agent-config-tabs')).toBeTruthy()
    expect(screen.getByText('~/.oxespace/agents/guardiao-de-rotina')).toBeTruthy()

    // Change mascot face inline + choose provider account + save
    fireEvent.click(screen.getByRole('button', { name: 'Trocar carinha' }))
    expect(screen.getByTestId('settings-face-picker-drawer')).toBeTruthy()
    fireEvent.click(document.querySelector('[data-shape-option="mangaba"]') as HTMLElement)
    fireEvent.change(screen.getByLabelText('Conta (opcional)'), { target: { value: 'acc-codex-work' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

    await waitFor(() => {
      expect(bridgeCtx.bridge.update).toHaveBeenCalledWith(
        'agent-1',
        expect.objectContaining({
          accountId: 'acc-codex-work',
          face: expect.objectContaining({ shape: 'mangaba' })
        })
      )
    })

    // Switch to Memory tab -> add note -> verify budget meter updates -> remove note
    fireEvent.click(screen.getByRole('tab', { name: /Memória/i }))
    expect(await screen.findByTestId('oxe-agent-memory-tab')).toBeTruthy()
    expect(screen.getByTestId('memory-budget-label').textContent).toBe('0 de 4k')

    const noteInput = screen.getByPlaceholderText('Algo que este agente deve lembrar…')
    fireEvent.change(noteInput, { target: { value: 'Sempre destacar bloqueadores no topo do resumo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar nota' }))

    expect(await screen.findByText('Sempre destacar bloqueadores no topo do resumo')).toBeTruthy()
    expect(screen.getByTestId('memory-budget-label').textContent).not.toBe('0 de 4k')
    expect(screen.getByRole('meter', { name: 'Orçamento de memória' })).toBeTruthy()

    // Toggle Markdown mode and save about-you + notes
    fireEvent.click(screen.getByRole('button', { name: 'Markdown' }))
    const aboutRaw = screen.getByLabelText('memory/about-you.md')
    fireEvent.change(aboutRaw, { target: { value: 'Engenheiro em Aracaju, prefere respostas objetivas.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar memória' }))

    await waitFor(() => {
      expect(bridgeCtx.bridge.saveMemory).toHaveBeenCalledWith(
        'agent-1',
        expect.objectContaining({
          aboutYou: 'Engenheiro em Aracaju, prefere respostas objetivas.'
        })
      )
    })

    // Exit Markdown mode and remove note
    fireEvent.click(screen.getByRole('button', { name: 'Markdown' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remover nota 1' }))
    await waitFor(() => {
      expect(screen.queryByText('Sempre destacar bloqueadores no topo do resumo')).toBeNull()
    })

    // Switch to Skills tab -> create skill -> verify card -> delete skill
    fireEvent.click(screen.getByRole('tab', { name: /Skills/i }))
    const skillsTab = await screen.findByTestId('oxe-agent-skills-tab')
    expect(skillsTab).toBeTruthy()
    expect(within(skillsTab).getAllByTestId('info-hint').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'Nova skill' }))
    fireEvent.change(screen.getByLabelText('Nome da skill'), { target: { value: 'Triagem Matinal' } })
    fireEvent.change(screen.getByLabelText('Descrição'), { target: { value: 'Agrupa tarefas urgentes do dia' } })
    fireEvent.change(screen.getByLabelText('Instruções (SKILL.md)'), {
      target: { value: '1. Urgentes\n2. Hoje\n3. Depois' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar skill' }))

    expect(await screen.findByText('Triagem Matinal')).toBeTruthy()
    expect(screen.getByText('SKILL.md')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Remover skill Triagem Matinal' }))
    await waitFor(() => {
      expect(screen.queryByText('Triagem Matinal')).toBeNull()
    })

    // Switch back to Settings -> delete agent via ConfirmDialog -> returns to empty state
    fireEvent.click(screen.getByRole('tab', { name: 'Configurações' }))
    fireEvent.click(screen.getByRole('button', { name: 'Excluir agente' }))

    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Excluir agente' }))

    await waitFor(() => {
      expect(bridgeCtx.bridge.delete).toHaveBeenCalledWith('agent-1')
    })
    expect(await screen.findByText('Criar seu primeiro agente de rotina')).toBeTruthy()
  })
})
