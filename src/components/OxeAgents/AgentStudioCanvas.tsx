import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, MessageSquare, Play, Plus } from 'lucide-react'
import type { CustomAgentDefinition } from '../../../shared/types/custom-agents'
import { resolveAgentWorkspaceScope, type MascotState } from '../../../shared/types/oxe-agents'
import type { Schedule } from '../../../shared/schedule'
import type { ConversationThread, ThreadProvider } from '../../../shared/types/thread'
import { startOxeAgentChat } from '../../app/oxeAgentsLaunch'
import { useOxeAgentsStore, type OxePersonalAgentView } from '../../store/oxe-agents.store'
import { useThreadStore } from '../../store/thread.store'
import { useUIStore } from '../../store/ui.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { Badge, Button, EmptyState, InfoHint, LoadingState, type Intent } from '../../ui'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { useCustomAgents } from '../Threads/useCustomAgents'
import { AgentAvatarPopover } from './AgentAvatarPopover'
import { AgentExecutionScopeTab } from './AgentExecutionScopeTab'
import { AgentIdentityBriefTab } from './AgentIdentityBriefTab'
import { derivePersonalAgentLiveState } from './AgentStudioRail'
import { AgentConversationsList, AgentCreateCanvas, AgentWorkspaceDetail } from './AgentStudioSubViews'
import { SergipeMascot } from './mascots'
import { OxeAgentMemoryTab, OxeAgentSkillsTab } from './OxeAgentMemorySkillsTabs'
import { OxeAgentRoutinesTab, isAgentSchedule } from './OxeAgentRoutinesTab'
import styles from './AgentStudioCanvas.module.css'

export type AgentStudioTab = 'identity' | 'execution' | 'memory' | 'skills' | 'routines'

const PROVIDER_LABELS: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity'
}

function normalizeProvider(value?: string): ThreadProvider {
  if (value === 'codex' || value === 'antigravity') return value
  return 'claude'
}

export interface AgentStudioCanvasProps {
  onCreatedAgent?: (agent: OxePersonalAgentView) => void
  activeProjectId?: string
  activeRootPath?: string
  onLeaveDraft?: () => void
  onOpenAddProject?: () => void
  onStartWorkspaceAgent?: (agent: CustomAgentDefinition) => void
  onOpenFileInCode?: (sourcePath: string) => void
}

export function AgentStudioCanvas({
  onCreatedAgent,
  activeProjectId,
  activeRootPath,
  onLeaveDraft,
  onOpenAddProject,
  onStartWorkspaceAgent,
  onOpenFileInCode
}: AgentStudioCanvasProps): ReactElement {
  const { t, i18n } = useTranslation('thread')
  const locale = i18n.language === 'pt-BR' ? 'pt-BR' : 'en'

  const agents = useOxeAgentsStore(state => state.agents)
  const loaded = useOxeAgentsStore(state => state.loaded)
  const loading = useOxeAgentsStore(state => state.loading)
  const load = useOxeAgentsStore(state => state.load)
  const selectedId = useOxeAgentsStore(state => state.selectedId)
  const selectAgent = useOxeAgentsStore(state => state.select)
  const memoryByAgent = useOxeAgentsStore(state => state.memoryByAgent)
  const skillsByAgent = useOxeAgentsStore(state => state.skillsByAgent)
  const loadMemory = useOxeAgentsStore(state => state.loadMemory)
  const loadSkills = useOxeAgentsStore(state => state.loadSkills)
  const pendingLaunch = useOxeAgentsStore(state => state.pendingLaunch)
  const consumePendingLaunch = useOxeAgentsStore(state => state.consumePendingLaunch)

  const threads = useThreadStore(state => state.threads)
  const projects = useThreadStore(state => state.projects)
  const workspaces = useWorkspaceStore(state => state.workspaces)

  const studioTarget = useUIStore(state => state.studioTarget)
  const setStudioTarget = useUIStore(state => state.setStudioTarget)
  const setThreadSidebarTab = useUIStore(state => state.setThreadSidebarTab)
  const setLastRegularSelectedId = useUIStore(state => state.setLastRegularSelectedId)
  const closeOxeAgents = useUIStore(state => state.closeOxeAgents)

  const workspaceAgents = useCustomAgents(activeRootPath)

  const tabId = useId()
  const tabBar = useRef<HTMLDivElement>(null)
  const [activeTab, setActiveTab] = useState<AgentStudioTab>('identity')
  const [showConversations, setShowConversations] = useState(false)
  useEffect(() => {
    const selected = tabBar.current?.querySelector<HTMLElement>('[aria-selected=true]')
    selected?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [activeTab, showConversations, studioTarget])

  const [routines, setRoutines] = useState<Schedule[]>([])
  const [startingChat, setStartingChat] = useState(false)

  useEffect(() => {
    if (!loaded && !loading && !useOxeAgentsStore.getState().loading) void load()
  }, [loaded, loading, load])

  const activePersonalAgent = useMemo<OxePersonalAgentView | null>(() => {
    if (studioTarget?.kind === 'create' || studioTarget?.kind === 'workspace') return null
    if (studioTarget?.kind === 'personal') {
      return agents.find(item => item.id === studioTarget.id) ?? agents[0] ?? null
    }
    return agents.find(item => item.id === selectedId) ?? agents[0] ?? null
  }, [agents, selectedId, studioTarget])

  const activeWorkspaceAgent = useMemo<CustomAgentDefinition | null>(() => {
    if (studioTarget?.kind !== 'workspace') return null
    return workspaceAgents.find(item => item.id === studioTarget.id && item.source !== 'personal') ?? null
  }, [studioTarget, workspaceAgents])

  useEffect(() => {
    setShowConversations(false)
  }, [activePersonalAgent?.id, studioTarget?.kind])

  useEffect(() => {
    if (!activePersonalAgent) return
    void loadMemory(activePersonalAgent.id)
    void loadSkills(activePersonalAgent.id)
  }, [activePersonalAgent?.id, loadMemory, loadSkills])

  useEffect(() => {
    const api = window.oxe?.schedules
    if (!activePersonalAgent || !api) {
      setRoutines([])
      return
    }
    let live = true
    const refresh = (): void => {
      void api.state()
        .then(state => {
          if (!live) return
          setRoutines((state?.schedules ?? []).filter(item => isAgentSchedule(item, activePersonalAgent)))
        })
        .catch(() => { if (live) setRoutines([]) })
    }
    refresh()
    const off = api.onChanged?.(() => refresh())
    return () => { live = false; off?.() }
  }, [activePersonalAgent?.id, activePersonalAgent?.slug, activePersonalAgent?.homePath])

  const handleStartPersonalChat = useCallback(async (agent: OxePersonalAgentView, initialPrompt?: string): Promise<void> => {
    if (startingChat) return
    setStartingChat(true)
    try {
      const threadId = await startOxeAgentChat({
        agent,
        initialPrompt,
        direct: Boolean(onCreatedAgent),
        projects,
        workspaces,
        activeProjectId,
        leaveDraft: onLeaveDraft,
        openAddProject: onOpenAddProject
      })
      if (threadId) {
        useThreadStore.getState().setActiveCell('primary')
        if (!onCreatedAgent) setLastRegularSelectedId(threadId)
        onLeaveDraft?.()
        closeOxeAgents()
        setThreadSidebarTab('conversations')
      }
    } finally {
      setStartingChat(false)
    }
  }, [onCreatedAgent, activeProjectId, closeOxeAgents, onLeaveDraft, onOpenAddProject, projects, setLastRegularSelectedId, setThreadSidebarTab, startingChat, workspaces])

  // Consume MCP `oxespace_oxeagent_open` launch requests.
  useEffect(() => {
    if (!pendingLaunch || !loaded) return
    const request = consumePendingLaunch()
    if (!request) return
    const matched = agents.find(item => item.slug === request.slug || item.id === request.slug)
    if (!matched) return
    selectAgent(matched.id)
    setStudioTarget({ kind: 'personal', id: matched.id })
    if (request.initialPrompt?.trim()) {
      void handleStartPersonalChat(matched, request.initialPrompt.trim())
    }
  }, [agents, consumePendingLaunch, handleStartPersonalChat, loaded, pendingLaunch, selectAgent, setStudioTarget])

  const agentConversations = useMemo<ConversationThread[]>(() => {
    if (!activePersonalAgent) return []
    const customId = `personal:${activePersonalAgent.slug}`
    const projectKey = `oxeagent:${activePersonalAgent.slug}`
    return threads
      .filter(thread => !thread.archived && ((!onCreatedAgent && thread.customAgentId === customId) || thread.projectId === projectKey))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }, [activePersonalAgent, threads, onCreatedAgent])

  const handleOpenConversation = (threadId: string): void => {
    if (!onCreatedAgent) setLastRegularSelectedId(threadId)
    onLeaveDraft?.()
    closeOxeAgents()
    setThreadSidebarTab('conversations')
    void useThreadStore.getState().openInActiveCell(threadId)
  }

  const resolveScopeLabel = (agent: OxePersonalAgentView): string => {
    const scope = resolveAgentWorkspaceScope(agent.workspaceScope, agent.defaultWorkspaceId)
    if (scope === 'fixed' && agent.defaultWorkspaceId) {
      const proj = projects.find(item => item.projectId === agent.defaultWorkspaceId)
      if (proj) return proj.displayName
      const ws = workspaces.find(item => item.id === agent.defaultWorkspaceId)
      if (ws) return ws.name
    }
    if (scope === 'active') return t('oxeAgents.sidebar.scopeActiveShort')
    return t('oxeAgents.sidebar.scopePersonalShort')
  }

  const liveStatusBadge = (state: MascotState): { label: string; intent: Intent } => {
    if (state === 'needs-you') return { label: t('oxeAgents.status.needsYou'), intent: 'attention' }
    if (state === 'working' || state === 'thinking') {
      const workingCount = Math.max(1, agentConversations.filter(item => item.status === 'running').length)
      return { label: t('oxeAgents.status.working', { count: workingCount }), intent: 'info' }
    }
    if (state === 'done') return { label: t('oxeAgents.status.done'), intent: 'success' }
    return { label: t('oxeAgents.status.ready'), intent: 'neutral' }
  }

  if (loading && !loaded) {
    return (
      <section className={styles.canvas} aria-label={t('oxeAgents.canvas.region')} data-testid="agent-studio-canvas">
        <div className={styles.emptyWrap}>
          <LoadingState label={t('common.loading')} />
        </div>
      </section>
    )
  }

  if (studioTarget?.kind === 'create') {
    return (
      <section className={styles.canvas} aria-label={t('oxeAgents.canvas.region')} data-testid="agent-studio-canvas">
        <div className={styles.scrollArea}>
          <AgentCreateCanvas
            onCreated={created => {
              if (onCreatedAgent) { onCreatedAgent(created); return }
              selectAgent(created.id)
              setStudioTarget({ kind: 'personal', id: created.id })
              setActiveTab('identity')
            }}
            onCancel={agents.length > 0 ? () => {
              setStudioTarget({ kind: 'personal', id: selectedId ?? agents[0].id })
              document.querySelector<HTMLButtonElement>('[data-agent-create-launcher]')?.focus()
            } : undefined}
          />
        </div>
      </section>
    )
  }

  if (activeWorkspaceAgent) {
    return (
      <section className={styles.canvas} aria-label={t('oxeAgents.canvas.region')} data-testid="agent-studio-canvas">
        <div className={styles.scrollArea}>
          <AgentWorkspaceDetail
            agent={activeWorkspaceAgent}
            onStartChat={agent => {
              onStartWorkspaceAgent?.(agent)
            }}
            onOpenInCode={onOpenFileInCode}
          />
        </div>
      </section>
    )
  }

  if (!activePersonalAgent) {
    return (
      <section className={styles.canvas} aria-label={t('oxeAgents.canvas.region')} data-testid="agent-studio-canvas">
        <div className={styles.emptyWrap}>
          <EmptyState
            title={
              <span className={styles.titleRow}>
                <span>{t('oxeAgents.canvas.emptyTitle')}</span>
                <InfoHint content={t('oxeAgents.canvas.emptyDescription')} />
              </span>
            }
            actions={
              <Button
                variant="primary"
                size="sm"
                icon={<Plus size={14} aria-hidden="true" />}
                onClick={() => setStudioTarget({ kind: 'create' })}
              >
                {t('oxeAgents.newAgent')}
              </Button>
            }
          />
        </div>
      </section>
    )
  }

  const provider = normalizeProvider(activePersonalAgent.provider)
  const providerName = PROVIDER_LABELS[provider] ?? 'Claude'
  const liveState = derivePersonalAgentLiveState(activePersonalAgent, threads)
  const statusBadge = liveStatusBadge(liveState)
  const memoryCount = (memoryByAgent[activePersonalAgent.id] ?? activePersonalAgent.memory).notes.length
  const skillsCount = (skillsByAgent[activePersonalAgent.id] ?? activePersonalAgent.skills).length
  const routinesCount = routines.length
  const modeLabel =
    activePersonalAgent.mode === 'plan'
      ? t('oxeAgents.execution.modePlan')
      : activePersonalAgent.mode === 'ask'
        ? t('oxeAgents.execution.modeAsk')
        : t('oxeAgents.execution.modeAgent')

  const tabs: Array<{ id: AgentStudioTab; label: string; count?: number }> = [
    { id: 'identity', label: t('oxeAgents.canvas.tabIdentity') },
    { id: 'execution', label: t('oxeAgents.canvas.tabExecution') },
    { id: 'memory', label: t('oxeAgents.canvas.tabMemory'), count: memoryCount },
    { id: 'skills', label: t('oxeAgents.canvas.tabSkills'), count: skillsCount },
    { id: 'routines', label: t('oxeAgents.canvas.tabRoutines'), count: routinesCount }
  ]

  return (
    <section className={styles.canvas} aria-label={t('oxeAgents.canvas.region')} data-testid="agent-studio-canvas">
      <header className={styles.pageHeader} data-testid="agent-studio-header">
        <div className={styles.pageHeaderInner}>
          <div className={styles.pageHeaderTop}>
            <div className={styles.headerIdentity}>
              <AgentAvatarPopover
                agent={activePersonalAgent}
                liveState={liveState}
                locale={locale}
              />
              <div className={styles.identityCopy}>
                <h2 className={styles.agentTitle}>{activePersonalAgent.name}</h2>
                {activePersonalAgent.role && <p className={styles.agentRole}>{activePersonalAgent.role}</p>}
                <div className={styles.pillStrip}>
                  <span className={styles.pill}>
                    <AgentProviderIcon provider={provider} size={12} />
                    <span>{activePersonalAgent.model ? `${providerName} · ${activePersonalAgent.model}` : providerName}</span>
                  </span>
                  <span className={styles.pill}>{resolveScopeLabel(activePersonalAgent)}</span>
                  <span className={styles.pill}>{modeLabel}</span>
                  <Badge intent={statusBadge.intent} data-testid="studio-status-pill">
                    {statusBadge.label}
                  </Badge>
                </div>
              </div>
            </div>

            <div className={styles.headerActions}>
              <Button
                variant="secondary"
                size="sm"
                className={styles.secondaryAction}
                icon={showConversations ? <ArrowLeft size={14} aria-hidden="true" /> : <MessageSquare size={14} aria-hidden="true" />}
                onClick={() => setShowConversations(prev => !prev)}
              >
                {showConversations
                  ? t('oxeAgents.canvas.backToConfig')
                  : t('oxeAgents.canvas.conversationsBtn', { count: agentConversations.length })}
              </Button>
              <Button
                variant="primary"
                size="sm"
                className={styles.primaryAction}
                data-testid="studio-new-conversation-btn"
                loading={startingChat}
                icon={<Play size={14} aria-hidden="true" />}
                onClick={() => { void handleStartPersonalChat(activePersonalAgent) }}
              >
                {t('oxeAgents.canvas.newConversation')}
              </Button>
            </div>
          </div>

          {!showConversations && (
            <div ref={tabBar} className={styles.tabBar} role="tablist" aria-label={t('oxeAgents.canvas.tabsLabel')}>
              {tabs.map((tab, index) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  id={`${tabId}-${tab.id}`}
                  aria-controls={`${tabId}-panel`}
                  tabIndex={activeTab === tab.id ? 0 : -1}
                  onKeyDown={event => {
                    if (event.altKey || event.ctrlKey || event.metaKey) return
                    let next: number
                    switch (event.key) {
                      case 'ArrowRight': next = (index + 1) % tabs.length; break
                      case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break
                      case 'Home': next = 0; break
                      case 'End': next = tabs.length - 1; break
                      default: return
                    }
                    event.preventDefault()
                    setActiveTab(tabs[next].id)
                    tabBar.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus()
                  }}
                  aria-selected={activeTab === tab.id}
                  className={styles.tabBtn}
                  data-testid={`studio-tab-${tab.id}`}
                  onClick={() => setActiveTab(tab.id)}
                >
                  <span>{tab.label}</span>
                  {tab.count !== undefined && (
                    <Badge intent="neutral" className={styles.tabCount}>
                      {tab.count}
                    </Badge>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      </header>

      <div className={styles.scrollArea}>
        <div
          className={styles.container}
          role={showConversations ? undefined : 'tabpanel'}
          id={showConversations ? undefined : `${tabId}-panel`}
          aria-labelledby={showConversations ? undefined : `${tabId}-${activeTab}`}
        >
          {showConversations ? (
            <AgentConversationsList
              agent={activePersonalAgent}
              conversations={agentConversations}
              onOpenConversation={handleOpenConversation}
              onNewConversation={() => { void handleStartPersonalChat(activePersonalAgent) }}
            />
          ) : (
            <>
              {activeTab === 'identity' && (
                <AgentIdentityBriefTab
                  key={activePersonalAgent.id}
                  agent={activePersonalAgent}
                  onDeleted={() => setStudioTarget(null)}
                />
              )}

              {activeTab === 'execution' && (
                <AgentExecutionScopeTab
                  key={activePersonalAgent.id}
                  agent={activePersonalAgent}
                  activeRootPath={activeRootPath}
                  routines={routines}
                  onOpenTab={tab => setActiveTab(tab)}
                />
              )}

              {activeTab === 'memory' && <OxeAgentMemoryTab key={activePersonalAgent.id} agent={activePersonalAgent} />}
              {activeTab === 'skills' && <OxeAgentSkillsTab key={activePersonalAgent.id} agent={activePersonalAgent} />}
              {activeTab === 'routines' && <OxeAgentRoutinesTab key={activePersonalAgent.id} agent={activePersonalAgent} />}
            </>
          )}
        </div>
      </div>
    </section>
  )
}
