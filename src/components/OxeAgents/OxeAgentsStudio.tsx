import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactElement } from 'react'
import { ArrowLeft, ArrowUp, ChevronDown, Plus, Settings, X } from 'lucide-react'
import type { AgentFaceConfig, MascotState, OxePersonalAgent } from '../../../shared/types/oxe-agents'
import type { ConversationThread, ThreadProvider } from '../../../shared/types/thread'
import type { Workspace } from '../../../shared/types/workspace'
import { useOxeAgentsStore, type OxeAgentSkillDetail, type OxePersonalAgentView } from '../../store/oxe-agents.store'
import { useThreadStore } from '../../store/thread.store'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { ThreadView } from '../Threads/ThreadView'
import { Badge, Button, IconButton, InfoHint, LoadingState, Menu, Notice, SectionLabel, SegmentedControl, TextArea, TextField, cx, type Intent } from '../../ui'
import { DEFAULT_AGENT_FACE, MascotFacePicker, SergipeMascot } from './mascots'
import { AgentIdentityCard } from './AgentIdentityCard'
import { SergipeModeStage } from '../Branding/SergipeModeStage'
import { OxeAgentConfigTabs, type OxeAgentConfigTab } from './OxeAgentConfigTabs'
import styles from './OxeAgentsStudio.module.css'

export interface OxeAgentsStudioProps {
  active?: boolean
  onStartChat: (agent: OxePersonalAgent, initialPrompt?: string) => Promise<string | null | void> | string | null | void
  onOpenThread?: (threadId: string) => void
  onAccounts?: () => void
  onClose?: () => void
}

function agentWorkspaceView(agent: OxePersonalAgentView): Workspace {
  return {
    id: `oxeagent:${agent.slug}`,
    name: agent.name,
    rootPath: agent.homePath ?? `~/.oxespace/agents/${agent.slug}`,
    layout: '1x1',
    layoutPreset: 1,
    themeId: 'midnight',
    uiDensity: 'compact',
    defaultShellProfileId: '',
    autoStart: false,
    isActive: false,
    color: null,
    panes: []
  }
}

const PROVIDER_OPTIONS: Array<{ value: ThreadProvider; label: string }> = [
  { value: 'claude', label: 'Claude' },
  { value: 'codex', label: 'Codex' },
  { value: 'antigravity', label: 'Antigravity' }
]

const PROVIDER_LABELS: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity'
}

const DEFAULT_STARTER_PROMPTS: readonly string[] = [
  'Planejar a próxima entrega',
  'Resumir prioridades do dia',
  'Escrever um rascunho'
]

function normalizeProvider(value?: string): ThreadProvider {
  if (value === 'codex' || value === 'antigravity') return value
  return 'claude'
}

function providerLabel(provider?: string): string {
  return (provider && PROVIDER_LABELS[provider]) || 'Claude'
}

function deriveAgentState(agent: OxePersonalAgentView, boundThreads: ConversationThread[]): MascotState {
  if (boundThreads.some(thread => thread.status === 'approval')) return 'needs-you'
  if (boundThreads.some(thread => thread.status === 'running')) return 'working'
  return agent.state ?? 'idle'
}

function statusPillMeta(
  state: MascotState,
  workingCount: number
): { label: string; intent: Intent; dotTone: 'working' | 'needs-you' | 'done' | 'idle' } {
  if (state === 'needs-you') {
    return { label: 'Precisa de você', intent: 'attention', dotTone: 'needs-you' }
  }
  if (workingCount > 0) {
    return { label: `${workingCount} trabalhando`, intent: 'info', dotTone: 'working' }
  }
  if (state === 'working' || state === 'thinking') {
    return { label: '1 trabalhando', intent: 'info', dotTone: 'working' }
  }
  if (state === 'done') {
    return { label: 'Concluído', intent: 'success', dotTone: 'done' }
  }
  return { label: 'Pronto', intent: 'neutral', dotTone: 'idle' }
}

function dotToneClass(state: MascotState): string {
  if (state === 'needs-you') return styles.dotNeedsYou
  if (state === 'working' || state === 'thinking' || state === 'done') return styles.dotWorking
  return styles.dotIdle
}

export function formatRelativeTimePt(timestampMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000))
  if (diffSec < 60) return 'agora'
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  return `${days}d`
}

export function deriveAgentStarterPrompts(
  agent: Pick<OxePersonalAgentView, 'brief'>,
  skills: readonly OxeAgentSkillDetail[]
): string[] {
  const prompts: string[] = []
  const seen = new Set<string>()
  const pushUnique = (value: string): void => {
    const trimmed = value.trim()
    if (!trimmed || seen.has(trimmed.toLowerCase()) || prompts.length >= 3) return
    seen.add(trimmed.toLowerCase())
    prompts.push(trimmed)
  }

  for (const skill of skills) {
    if (!skill.enabled) continue
    const name = skill.name.trim()
    if (name) pushUnique(`Executar ${name}`)
    if (prompts.length >= 3) break
  }

  const briefLower = agent.brief.trim().toLowerCase()
  if (prompts.length < 3 && briefLower) {
    if (/\b(pr|pull request|revis[aã]o|c[oó]digo|review|qa|teste)\b/.test(briefLower)) {
      pushUnique('Revisar prioridades técnicas do dia')
    } else if (/\b(manh[aã]|briefing|resumo|agenda|rotina)\b/.test(briefLower)) {
      pushUnique('Preparar o briefing de hoje')
    } else if (/\b(texto|escrever|documento|relat[oó]rio|rascunho|email)\b/.test(briefLower)) {
      pushUnique('Redigir um primeiro rascunho')
    }
  }

  for (const fallback of DEFAULT_STARTER_PROMPTS) {
    pushUnique(fallback)
    if (prompts.length >= 3) break
  }

  return prompts
}

function latestUpdatedThread(list: readonly ConversationThread[]): ConversationThread | null {
  let latest: ConversationThread | null = null
  for (const thread of list) {
    if (!latest || thread.updatedAt > latest.updatedAt) latest = thread
  }
  return latest
}

export function OxeAgentsStudio({
  active = true,
  onStartChat,
  onOpenThread,
  onAccounts,
  onClose
}: OxeAgentsStudioProps): ReactElement {
  const agents = useOxeAgentsStore(state => state.agents)
  const loading = useOxeAgentsStore(state => state.loading)
  const loaded = useOxeAgentsStore(state => state.loaded)
  const error = useOxeAgentsStore(state => state.error)
  const selectedId = useOxeAgentsStore(state => state.selectedId)
  const skillsByAgent = useOxeAgentsStore(state => state.skillsByAgent)
  const pendingLaunch = useOxeAgentsStore(state => state.pendingLaunch)
  const load = useOxeAgentsStore(state => state.load)
  const select = useOxeAgentsStore(state => state.select)
  const consumePendingLaunch = useOxeAgentsStore(state => state.consumePendingLaunch)
  const createAgent = useOxeAgentsStore(state => state.create)
  const updateAgent = useOxeAgentsStore(state => state.update)

  const threads = useThreadStore(state => state.threads)
  const selectedThreadId = useThreadStore(state => state.selectedId)

  const [viewMode, setViewMode] = useState<'chat' | 'settings'>('chat')
  const [activeChatThreadId, setActiveChatThreadId] = useState<string | null>(null)
  const [composingFresh, setComposingFresh] = useState(false)
  const [configTab, setConfigTab] = useState<OxeAgentConfigTab>('settings')
  const [creatingMode, setCreatingMode] = useState(false)
  const [quickPrompt, setQuickPrompt] = useState('')
  const [launchingChat, setLaunchingChat] = useState(false)
  const lastOpenedThreadRef = useRef<string | null>(null)
  const quickPromptRef = useRef<HTMLTextAreaElement | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    const el = quickPromptRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [quickPrompt])

  // Inline create agent form state
  const createBriefId = useId()
  const [createName, setCreateName] = useState('')
  const [createFace, setCreateFace] = useState<AgentFaceConfig>(DEFAULT_AGENT_FACE)
  const [createProvider, setCreateProvider] = useState<ThreadProvider>('claude')
  const [createBrief, setCreateBrief] = useState('')
  const [submittingCreate, setSubmittingCreate] = useState(false)

  useEffect(() => {
    if (!loaded && !loading) void load()
  }, [loaded, loading, load])

  const activeAgent = useMemo(() => {
    if (agents.length === 0) return null
    return agents.find(agent => agent.id === selectedId) ?? agents[0]
  }, [agents, selectedId])

  // Real conversations grouped by personal agent slug, sorted chronologically (createdAt asc) for stable tab order.
  const threadsByAgentSlug = useMemo(() => {
    const map = new Map<string, ConversationThread[]>()
    for (const thread of threads) {
      if (thread.archived) continue
      const slug = thread.projectId.startsWith('oxeagent:')
        ? thread.projectId.slice('oxeagent:'.length)
        : thread.customAgentId?.startsWith('personal:')
          ? thread.customAgentId.slice('personal:'.length)
          : null
      if (!slug) continue
      const list = map.get(slug) ?? []
      list.push(thread)
      map.set(slug, list)
    }
    for (const list of map.values()) {
      list.sort((a, b) => (a.createdAt - b.createdAt) || a.id.localeCompare(b.id))
    }
    return map
  }, [threads])

  const activeThreads = useMemo(
    () => (activeAgent ? (threadsByAgentSlug.get(activeAgent.slug) ?? []) : []),
    [activeAgent, threadsByAgentSlug]
  )

  const activeChatThread = useMemo(() => {
    if (!activeAgent || composingFresh) return null
    if (activeChatThreadId) {
      const explicit = activeThreads.find(thread => thread.id === activeChatThreadId)
      if (explicit) return explicit
    }
    if (selectedThreadId) {
      const fromStore = activeThreads.find(thread => thread.id === selectedThreadId)
      if (fromStore) return fromStore
    }
    return latestUpdatedThread(activeThreads)
  }, [activeAgent, activeChatThreadId, activeThreads, composingFresh, selectedThreadId])

  const activeAgentWorkspace = useMemo(
    () => (activeAgent ? agentWorkspaceView(activeAgent) : undefined),
    [activeAgent]
  )

  const activeAgentSkills = useMemo(
    () => (activeAgent ? (skillsByAgent[activeAgent.id] ?? activeAgent.skills) : []),
    [activeAgent, skillsByAgent]
  )

  const starterPrompts = useMemo(
    () => (activeAgent ? deriveAgentStarterPrompts(activeAgent, activeAgentSkills) : [...DEFAULT_STARTER_PROMPTS]),
    [activeAgent, activeAgentSkills]
  )

  const standaloneAgentMeta = useMemo(
    () => (activeAgent
      ? {
          name: activeAgent.name,
          brief: activeAgent.brief,
          provider: activeAgent.provider,
          model: activeAgent.model,
          face: activeAgent.face,
          starters: starterPrompts
        }
      : undefined),
    [activeAgent, starterPrompts]
  )

  // Ensure the active conversation snapshot is loaded when OxeAgents is visible and has an existing thread.
  useEffect(() => {
    if (!active) {
      lastOpenedThreadRef.current = null
      return
    }
    if (viewMode !== 'chat' || creatingMode || composingFresh || !activeChatThread) return
    if (lastOpenedThreadRef.current === activeChatThread.id) return
    if (selectedThreadId === activeChatThread.id) {
      lastOpenedThreadRef.current = activeChatThread.id
      return
    }
    lastOpenedThreadRef.current = activeChatThread.id
    onOpenThread?.(activeChatThread.id)
  }, [active, viewMode, creatingMode, composingFresh, activeChatThread, selectedThreadId, onOpenThread])

  const openCreateForm = (): void => {
    setCreateName('')
    setCreateFace(DEFAULT_AGENT_FACE)
    setCreateProvider('claude')
    setCreateBrief('')
    setCreatingMode(true)
  }

  const handleSelectAgent = (id: string): void => {
    select(id)
    lastOpenedThreadRef.current = null
    setCreatingMode(false)
    setComposingFresh(false)
    setActiveChatThreadId(null)
    setViewMode('chat')
    setQuickPrompt('')
  }

  const handleStartFreshDraft = (): void => {
    setComposingFresh(true)
    setActiveChatThreadId(null)
    setViewMode('chat')
    setQuickPrompt('')
  }

  const handleOpenAgentTab = (threadId: string): void => {
    lastOpenedThreadRef.current = threadId
    setComposingFresh(false)
    setActiveChatThreadId(threadId)
    setViewMode('chat')
    onOpenThread?.(threadId)
  }

  const handleCloseThreadTab = async (threadId: string): Promise<void> => {
    const api = window.oxe?.thread as
      | (typeof window.oxe.thread & { archive?: (id: string) => Promise<unknown> })
      | undefined
    try {
      if (typeof api?.archive === 'function') {
        await api.archive(threadId)
        useThreadStore.setState(state => ({
          threads: state.threads.map(thread => (thread.id === threadId ? { ...thread, archived: true } : thread))
        }))
      } else if (typeof api?.command === 'function') {
        await useThreadStore.getState().archiveThread(threadId)
      } else {
        useThreadStore.setState(state => ({
          threads: state.threads.map(thread => (thread.id === threadId ? { ...thread, archived: true } : thread))
        }))
      }
    } catch {
      return
    }

    if (activeChatThread?.id === threadId || activeChatThreadId === threadId) {
      const remaining = activeThreads.filter(thread => thread.id !== threadId)
      const next = latestUpdatedThread(remaining)
      if (next) {
        lastOpenedThreadRef.current = next.id
        setComposingFresh(false)
        setActiveChatThreadId(next.id)
        onOpenThread?.(next.id)
      } else {
        lastOpenedThreadRef.current = null
        setActiveChatThreadId(null)
        setComposingFresh(true)
      }
    }
  }

  const handleLaunchChat = async (agent: OxePersonalAgentView, prompt?: string): Promise<void> => {
    if (launchingChat) return
    setLaunchingChat(true)
    try {
      const createdId = await onStartChat(agent, prompt)
      if (typeof createdId === 'string' && createdId) {
        lastOpenedThreadRef.current = createdId
        setComposingFresh(false)
        setActiveChatThreadId(createdId)
        setViewMode('chat')
      }
    } finally {
      setLaunchingChat(false)
    }
  }

  const handleLaunchChatRef = useRef(handleLaunchChat)
  handleLaunchChatRef.current = handleLaunchChat

  useEffect(() => {
    if (!pendingLaunch) return
    const req = consumePendingLaunch()
    if (!req) return
    void load().then(() => {
      if (!mountedRef.current) return
      const currentAgents = useOxeAgentsStore.getState().agents
      const needle = req.slug.trim().toLowerCase()
      const target = currentAgents.find(
        agent => agent.slug.toLowerCase() === needle || agent.id.toLowerCase() === needle
      )
      if (!target) return
      select(target.id)
      lastOpenedThreadRef.current = null
      setCreatingMode(false)
      if (req.openSettings) {
        setConfigTab('settings')
        setViewMode('settings')
        return
      }
      const prompt = req.initialPrompt?.trim()
      if (prompt) {
        if (req.autoSend) {
          setComposingFresh(false)
          setViewMode('chat')
          setQuickPrompt('')
          void handleLaunchChatRef.current(target, prompt)
        } else {
          setComposingFresh(true)
          setActiveChatThreadId(null)
          setViewMode('chat')
          setQuickPrompt(req.initialPrompt ?? prompt)
        }
        return
      }
      setComposingFresh(false)
      setActiveChatThreadId(null)
      setViewMode('chat')
      setQuickPrompt('')
    })
  }, [pendingLaunch, consumePendingLaunch, load, select])

  const handleCreateSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmedName = createName.trim()
    if (!trimmedName || submittingCreate) return
    setSubmittingCreate(true)
    try {
      const created = await createAgent({
        name: trimmedName,
        face: createFace,
        provider: createProvider,
        brief: createBrief.trim()
      })
      if (created) {
        lastOpenedThreadRef.current = null
        setCreatingMode(false)
        setComposingFresh(true)
        setActiveChatThreadId(null)
        setViewMode('chat')
        setQuickPrompt('')
      }
    } finally {
      setSubmittingCreate(false)
    }
  }

  const handleQuickPromptSubmit = (event: FormEvent): void => {
    event.preventDefault()
    if (!activeAgent) return
    const trimmed = quickPrompt.trim()
    if (!trimmed) return
    setQuickPrompt('')
    void handleLaunchChat(activeAgent, trimmed)
  }

  const handleQuickProviderChange = async (nextProvider: ThreadProvider): Promise<void> => {
    if (!activeAgent || normalizeProvider(activeAgent.provider) === nextProvider) return
    await updateAgent(activeAgent.id, { provider: nextProvider })
  }

  const handleOpenModelSettings = (): void => {
    setConfigTab('settings')
    setViewMode('settings')
  }

  if (loading && !loaded && agents.length === 0) {
    return (
      <div className={styles.studio} data-testid="oxe-agents-studio">
        <div className={styles.emptyCanvas}>
          <LoadingState label="Carregando seus agentes…" />
        </div>
      </div>
    )
  }

  // Zero agents & not creating: dedicated mascot halo above heading (no 40x40 EmptyState icon collision).
  if (agents.length === 0 && !creatingMode) {
    return (
      <div className={styles.studio} data-testid="oxe-agents-studio">
        <div className={cx(styles.emptyCanvas, 'empty-state')}>
          <SergipeModeStage mascot="mandacaru" modeLabel="OxeAgents" hideBadge />
          {onClose && (
            <div className={styles.emptyCloseWrap}>
              <IconButton icon={<X size={15} />} label="Fechar estúdio" onClick={onClose} />
            </div>
          )}
          <div className={styles.emptyHeroCard} data-testid="oxe-agents-empty-hero">
            <div className={styles.emptyMascotHalo}>
              <SergipeMascot face={DEFAULT_AGENT_FACE} size={56} state="idle" locale="pt-BR" />
            </div>
            <div className={styles.titleRow}>
              <h2 className={cx(styles.emptyHeroTitle, 'sergipe-editorial-heading')}>Criar seu primeiro agente de rotina</h2>
              <InfoHint content="Escolha uma carinha com a qual você se identifique, defina as instruções da sua rotina diária, memória e skills — e converse com ele usando qualquer motor de IA." />
            </div>
            <div className={styles.emptyHeroActions}>
              <Button variant="primary" icon={<Plus size={15} />} onClick={openCreateForm}>
                Criar seu primeiro agente
              </Button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const activeProvider = normalizeProvider(activeAgent?.provider)
  const activeModelLabel = activeAgent?.model?.trim() || 'Modelo padrão'
  const activeState = activeAgent ? deriveAgentState(activeAgent, activeThreads) : 'idle'
  const activeWorkingCount = activeThreads.filter(thread => thread.status === 'running').length
  const activeStatus = statusPillMeta(activeState, activeWorkingCount)
  const showVirtualNewTab = composingFresh || activeThreads.length === 0
  const isFreshChatActive = showVirtualNewTab && !activeChatThread

  return (
    <div className={styles.studio} data-testid="oxe-agents-studio">
      {agents.length > 0 && activeAgent && (
        <aside className={styles.rail} aria-label="Agentes">
          <div className={styles.railHeader}>
            <div className={styles.railHeaderLeft}>
              {onClose && (
                <IconButton
                  size="sm"
                  label="Voltar às conversas"
                  icon={<ArrowLeft size={14} />}
                  onClick={onClose}
                />
              )}
              <h2 className={styles.railTitle}>Agentes</h2>
            </div>
            <IconButton
              size="sm"
              label="Novo agente"
              icon={<Plus size={15} />}
              onClick={openCreateForm}
            />
          </div>

          <AgentIdentityCard
            agent={activeAgent}
            provider={activeProvider}
            providerName={providerLabel(activeAgent.provider)}
            state={activeState}
            skills={skillsByAgent[activeAgent.id] ?? []}
            viewMode={viewMode}
            configTab={configTab}
            onToggleTab={tab => {
              setConfigTab(tab)
              setViewMode(viewMode === 'settings' && configTab === tab ? 'chat' : 'settings')
            }}
          />

          <div className={styles.rosterSectionLabel}>
            <span>{agents.length === 1 ? 'Ativo' : `Todos (${agents.length})`}</span>
          </div>

          <nav className={styles.rosterList} aria-label="Lista de agentes">
            {agents.map(agent => {
              const isSelected = !creatingMode && agent.id === activeAgent.id
              const rowThreads = threadsByAgentSlug.get(agent.slug) ?? []
              const rowState = deriveAgentState(agent, rowThreads)
              const rowWorkingCount = rowThreads.filter(thread => thread.status === 'running').length
              const rowNeedsYou = rowState === 'needs-you'
              const rowLatest = latestUpdatedThread(rowThreads)
              const rowSnippet =
                rowLatest?.title?.trim() ||
                agent.brief.trim() ||
                `Motor: ${providerLabel(agent.provider)}`

              return (
                <Button
                  key={agent.id}
                  variant="ghost"
                  className={styles.rosterRow}
                  aria-current={isSelected ? 'true' : undefined}
                  onClick={() => handleSelectAgent(agent.id)}
                >
                  <span className={styles.mascotStatusWrap}>
                    <SergipeMascot face={agent.face} size={28} state={rowState} decorative />
                    <span
                      className={cx(styles.mascotDot, styles.mascotDotRail, dotToneClass(rowState))}
                      aria-hidden="true"
                    />
                  </span>
                  <span className={styles.rosterRowMeta}>
                    <span className={styles.rosterRowTop}>
                      <span className={styles.rosterRowName}>{agent.name}</span>
                      {rowNeedsYou ? (
                        <span className={styles.rosterBadgeNeedsYou}>Precisa de você</span>
                      ) : rowWorkingCount > 0 ? (
                        <span
                          className={styles.rosterBadgeWorking}
                          aria-label={`${rowWorkingCount} trabalhando`}
                        >
                          {rowWorkingCount}
                        </span>
                      ) : rowLatest ? (
                        <span className={styles.rosterTimestamp}>
                          {formatRelativeTimePt(rowLatest.updatedAt)}
                        </span>
                      ) : null}
                    </span>
                    <span className={styles.rosterRowBrief}>{rowSnippet}</span>
                  </span>
                </Button>
              )
            })}
          </nav>
        </aside>
      )}

      <main className={styles.workspace}>
        {creatingMode ? (
          <>
            <header className={styles.createHeader}>
              <div className={styles.workspaceIdentity}>
                <IconButton
                  size="sm"
                  label="Voltar"
                  icon={<ArrowLeft size={15} />}
                  onClick={() => setCreatingMode(false)}
                />
                <div className={styles.workspaceTitleGroup}>
                  <div className={styles.labelRow}>
                    <h2 className={styles.workspaceTitle}>Novo agente de rotina</h2>
                    <InfoHint content="Personalize a carinha, o motor de IA e o brief inicial." />
                  </div>
                </div>
              </div>
              {onClose && (
                <IconButton icon={<X size={15} />} label="Fechar estúdio" onClick={onClose} />
              )}
            </header>

            <div className={styles.workspaceBody}>
              <form
                className={styles.createCard}
                data-testid="create-agent-form"
                onSubmit={event => { void handleCreateSubmit(event) }}
              >
                {error && <Notice intent="danger">{error}</Notice>}

                <div className={styles.createSplit}>
                  <div className={styles.createVisualCol}>
                    <MascotFacePicker
                      value={createFace}
                      onChange={setCreateFace}
                      agentName={createName}
                      locale="pt-BR"
                    />
                  </div>

                  <div className={styles.createFormCol}>
                    <TextField
                      label="Nome do agente"
                      value={createName}
                      onChange={event => setCreateName(event.currentTarget.value)}
                      placeholder="Ex.: Cafuné Matinal, Guardião de PRs…"
                    />

                    <div className={styles.sectionBlock}>
                      <SectionLabel as="span">Motor de IA</SectionLabel>
                      <SegmentedControl
                        label="Motor de IA"
                        value={createProvider}
                        options={PROVIDER_OPTIONS}
                        onChange={setCreateProvider}
                      />
                    </div>

                    <div className={styles.fieldGroup}>
                      <div className={styles.labelRow}>
                        <label htmlFor={createBriefId} className={styles.fieldLabel}>Brief (Rotina e personalidade)</label>
                        <InfoHint content="Você poderá ajustar memória e skills logo após criar." />
                      </div>
                      <TextArea
                        id={createBriefId}
                        rows={5}
                        value={createBrief}
                        onChange={event => setCreateBrief(event.currentTarget.value)}
                        placeholder="Conte o que este agente faz na sua rotina diária e como ele deve responder…"
                      />
                    </div>

                    <div className={styles.configFooter}>
                      <Button variant="ghost" size="sm" onClick={() => setCreatingMode(false)}>
                        Cancelar
                      </Button>
                      <Button
                        type="submit"
                        variant="primary"
                        size="md"
                        loading={submittingCreate}
                        disabled={!createName.trim()}
                      >
                        Criar agente
                      </Button>
                    </div>
                  </div>
                </div>
              </form>
            </div>
          </>
        ) : activeAgent ? (
          <>
            <header className={styles.workspaceHeader}>
              <div className={styles.workspaceIdentity}>
                <span className={styles.mascotStatusWrap}>
                  <SergipeMascot face={activeAgent.face} size={28} state={activeState} decorative />
                  <span
                    className={cx(styles.mascotDot, styles.mascotDotHeader, dotToneClass(activeState))}
                    aria-hidden="true"
                  />
                </span>
                <div className={styles.workspaceTitleGroup}>
                  <h2 className={styles.workspaceTitle}>{activeAgent.name}</h2>
                  <span className={styles.workspaceSubtitle}>
                    {`Motor: ${providerLabel(activeAgent.provider)}`}
                  </span>
                </div>
              </div>

              {viewMode === 'chat' && (
                <div className={styles.agentTabBar} role="tablist" aria-label="Conversas do agente">
                  {activeThreads.map(thread => {
                    const isActiveTab = !isFreshChatActive && activeChatThread?.id === thread.id
                    const title = thread.title?.trim() || 'Nova conversa'
                    return (
                      <div
                        key={thread.id}
                        className={styles.agentTabItem}
                        data-active={isActiveTab ? 'true' : undefined}
                      >
                        <Button
                          variant="ghost"
                          size="sm"
                          role="tab"
                          className={styles.agentTab}
                          aria-selected={isActiveTab}
                          onClick={() => handleOpenAgentTab(thread.id)}
                        >
                          {thread.status === 'running' ? (
                            <span className={cx(styles.tabDot, styles.dotWorking)} aria-hidden="true" />
                          ) : thread.status === 'approval' ? (
                            <span className={cx(styles.tabDot, styles.dotNeedsYou)} aria-hidden="true" />
                          ) : null}
                          <span className={styles.threadTabTitle}>{title}</span>
                        </Button>
                        <IconButton
                          size="sm"
                          className={styles.agentTabClose}
                          label={`Fechar conversa ${title}`}
                          icon={<X size={11} />}
                          onClick={event => {
                            event.stopPropagation()
                            void handleCloseThreadTab(thread.id)
                          }}
                        />
                      </div>
                    )
                  })}
                  {showVirtualNewTab && (
                    <div
                      className={styles.agentTabItem}
                      data-active={isFreshChatActive ? 'true' : undefined}
                    >
                      <Button
                        variant="ghost"
                        size="sm"
                        role="tab"
                        className={styles.agentTab}
                        aria-selected={isFreshChatActive}
                        onClick={handleStartFreshDraft}
                      >
                        <span className={styles.threadTabTitle}>Nova conversa</span>
                      </Button>
                    </div>
                  )}
                  <IconButton
                    size="sm"
                    label="Nova conversa"
                    icon={<Plus size={13} />}
                    onClick={handleStartFreshDraft}
                  />
                </div>
              )}

              <div className={styles.workspaceActions}>
                {viewMode === 'settings' ? (
                  <IconButton
                    size="sm"
                    label="Voltar ao chat"
                    icon={<X size={15} />}
                    onClick={() => setViewMode('chat')}
                  />
                ) : (
                  <>
                    <Badge
                      intent={activeStatus.intent}
                      data-testid="agent-status-pill"
                      icon={
                        <span
                          className={cx(
                            styles.statusPillDot,
                            activeStatus.dotTone === 'working' && styles.dotWorking,
                            activeStatus.dotTone === 'needs-you' && styles.dotNeedsYou,
                            activeStatus.dotTone === 'done' && styles.dotWorking,
                            activeStatus.dotTone === 'idle' && styles.dotIdle
                          )}
                        />
                      }
                    >
                      {activeStatus.label}
                    </Badge>
                    <IconButton
                      size="sm"
                      label="Configurar agente"
                      icon={<Settings size={15} />}
                      aria-pressed={false}
                      onClick={() => setViewMode('settings')}
                    />
                  </>
                )}
                {onClose && (
                  <IconButton size="sm" icon={<X size={15} />} label="Fechar estúdio" onClick={onClose} />
                )}
              </div>
            </header>

            {viewMode === 'settings' ? (
              <div className={styles.workspaceBody}>
                {error && <Notice intent="danger">{error}</Notice>}
                <OxeAgentConfigTabs
                  agent={activeAgent}
                  activeTab={configTab}
                  onTabChange={setConfigTab}
                  onDeleted={() => {
                    lastOpenedThreadRef.current = null
                    setActiveChatThreadId(null)
                    setComposingFresh(false)
                    setViewMode('chat')
                  }}
                />
              </div>
            ) : activeChatThread && activeAgentWorkspace ? (
              <div className={styles.embeddedChatHost} data-testid="oxe-agent-embedded-chat">
                <ThreadView
                  threadId={activeChatThread.id}
                  workspace={activeAgentWorkspace}
                  standaloneAgent={standaloneAgentMeta}
                  hideHeader
                  onAccounts={onAccounts}
                />
              </div>
            ) : (
              <div className={styles.freshChatShell} data-testid="oxe-agent-fresh-chat">
                {error && (
                  <div className={styles.freshChatNotice}>
                    <Notice intent="danger">{error}</Notice>
                  </div>
                )}
                <div className={styles.freshChatCanvas}>
                  <div className={styles.starterHero}>
                    <div className={styles.starterMascotWrap}>
                      <SergipeMascot face={activeAgent.face} size={44} state={activeState} decorative />
                    </div>
                    <div className={styles.titleRow}>
                      <h3 className={styles.starterTitle}>O que vamos fazer hoje?</h3>
                      {!activeAgent.brief.trim() && (
                        <InfoHint content="Dê uma tarefa ao seu agente. A conversa fica salva aqui." />
                      )}
                    </div>
                    {activeAgent.brief.trim() && (
                      <p className={styles.starterSubtitle}>
                        {activeAgent.brief.trim().length > 160
                          ? `${activeAgent.brief.trim().slice(0, 160)}…`
                          : activeAgent.brief.trim()}
                      </p>
                    )}
                    <div className={styles.starterPills} role="group" aria-label="Sugestões para começar">
                      {starterPrompts.map(prompt => (
                        <Button
                          key={prompt}
                          variant="secondary"
                          size="sm"
                          className={styles.starterPill}
                          disabled={launchingChat}
                          onClick={() => { void handleLaunchChat(activeAgent, prompt) }}
                        >
                          {prompt}
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className={styles.quickPromptFooter}>
                  <div className={styles.starterComposerColumn}>
                    <form className={styles.starterComposerCard} onSubmit={handleQuickPromptSubmit}>
                      <textarea
                        ref={quickPromptRef}
                        rows={1}
                        className={styles.quickPromptInput}
                        aria-label={`Enviar mensagem para ${activeAgent.name}`}
                        placeholder={`Enviar mensagem para ${activeAgent.name}…`}
                        value={quickPrompt}
                        onChange={event => setQuickPrompt(event.currentTarget.value)}
                        onKeyDown={event => {
                          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                            event.preventDefault()
                            if (quickPrompt.trim() && !launchingChat) {
                              const trimmed = quickPrompt.trim()
                              setQuickPrompt('')
                              void handleLaunchChat(activeAgent, trimmed)
                            }
                          }
                        }}
                      />
                      <IconButton
                        type="submit"
                        variant="primary"
                        size="sm"
                        className={styles.quickSendButton}
                        disabled={!quickPrompt.trim() || launchingChat}
                        label={`Enviar mensagem para ${activeAgent.name}`}
                        icon={<ArrowUp size={15} />}
                      />
                    </form>
                    <div className={styles.starterComposerFooter}>
                      <div className={styles.starterComposerControls}>
                        <Menu
                          label="Motor de IA"
                          side="top"
                          align="start"
                          items={PROVIDER_OPTIONS.map(option => ({
                            label: option.label,
                            icon: <AgentProviderIcon provider={option.value} size={14} />,
                            shortcut: option.value === activeProvider ? '✓' : undefined,
                            onSelect: () => { void handleQuickProviderChange(option.value) }
                          }))}
                          trigger={
                            <Button
                              variant="ghost"
                              size="sm"
                              className={styles.composerPickerPill}
                              data-testid="composer-provider-picker"
                              disabled={launchingChat}
                              aria-label={`Motor de IA: ${providerLabel(activeProvider)}`}
                              icon={<AgentProviderIcon provider={activeProvider} size={14} />}
                            >
                              <span>{providerLabel(activeProvider)}</span>
                              <ChevronDown size={12} aria-hidden="true" />
                            </Button>
                          }
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          className={styles.composerModelPill}
                          data-testid="composer-model-picker"
                          disabled={launchingChat}
                          title="Configurar modelo nas configurações do agente"
                          aria-label={`Modelo: ${activeModelLabel}`}
                          onClick={handleOpenModelSettings}
                        >
                          <span className={styles.composerModelText}>{activeModelLabel}</span>
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </>
        ) : null}
      </main>
    </div>
  )
}
