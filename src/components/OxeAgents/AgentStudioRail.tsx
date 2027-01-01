import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, ChevronDown, Hash, Plus, RefreshCw, Search } from 'lucide-react'
import { resolveAgentWorkspaceScope, type MascotState } from '../../../shared/types/oxe-agents'
import type { CustomAgentSource } from '../../../shared/types/custom-agents'
import type { ConversationThread } from '../../../shared/types/thread'
import { i18n } from '../../i18n'
import { useOxeAgentsStore, type OxePersonalAgentView } from '../../store/oxe-agents.store'
import { useThreadStore } from '../../store/thread.store'
import { useUIStore } from '../../store/ui.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { Badge, Button, IconButton, SidebarFilter, SidebarGroup, SidebarSection } from '../../ui'
import { useCustomAgents } from '../Threads/useCustomAgents'
import { dispatchOpenChannels } from '../Channels/ChannelsHost'
import { SergipeMascot } from './mascots'
import styles from './AgentStudioRail.module.css'

const PROVIDER_LABELS: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity'
}

const SOURCE_LABELS: Record<CustomAgentSource, string> = {
  oxe: '.oxe',
  claude: '.claude',
  github: '.github',
  user: '~/.oxe',
  personal: 'pessoal'
}

function searchKey(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ')
}

function providerLabel(provider?: string): string {
  return (provider && PROVIDER_LABELS[provider]) || 'Claude'
}

export function derivePersonalAgentLiveState(
  agent: OxePersonalAgentView,
  threads: readonly ConversationThread[]
): MascotState {
  const customId = `personal:${agent.slug}`
  const projectKey = `oxeagent:${agent.slug}`
  let working = false
  for (const thread of threads) {
    if (thread.archived) continue
    if (thread.customAgentId !== customId && thread.projectId !== projectKey) continue
    if (thread.status === 'approval') return 'needs-you'
    if (thread.status === 'running') working = true
  }
  if (working) return 'working'
  return agent.state ?? 'idle'
}

export interface AgentStudioRailProps {
  activeRootPath?: string
}

export function AgentStudioRail({ activeRootPath }: AgentStudioRailProps): ReactElement {
  const { t } = useTranslation('thread')
  const agents = useOxeAgentsStore(state => state.agents)
  const loaded = useOxeAgentsStore(state => state.loaded)
  const loading = useOxeAgentsStore(state => state.loading)
  const listFailed = useOxeAgentsStore(state => state.listFailed)
  const load = useOxeAgentsStore(state => state.load)
  const selectPersonal = useOxeAgentsStore(state => state.select)
  const selectedPersonalId = useOxeAgentsStore(state => state.selectedId)

  const threads = useThreadStore(state => state.threads)
  const projects = useThreadStore(state => state.projects)
  const workspaces = useWorkspaceStore(state => state.workspaces)

  const studioTarget = useUIStore(state => state.studioTarget)
  const setStudioTarget = useUIStore(state => state.setStudioTarget)

  const [query, setQuery] = useState('')
  const [workspaceOpen, setWorkspaceOpen] = useState(true)
  const [channelsEnabled, setChannelsEnabled] = useState(false)

  useEffect(() => {
    const chApi = window.oxe?.channel
    if (!chApi?.state) return
    let live = true
    chApi.state().then(s => { if (live) setChannelsEnabled(Boolean(s?.enabled)) }, () => {})
    return () => { live = false }
  }, [])

  useEffect(() => {
    // Files may have been restored since Conversations cached an empty list.
    // Check once on entry, never in response to another empty result.
    const current = useOxeAgentsStore.getState()
    if (!current.loading && (!current.loaded || current.agents.length === 0)) void load()
  }, [load])

  const allCustomAgents = useCustomAgents(activeRootPath)
  const workspaceAgents = useMemo(
    () => allCustomAgents.filter(agent => agent.source !== 'personal'),
    [allCustomAgents]
  )

  const trimmed = searchKey(query)
  const refreshLabel = t('oxeAgents.sidebar.refreshPersonal')
  function emptyLabel(): string {
    if (trimmed && agents.length > 0) return t('oxeAgents.sidebar.emptyFiltered')
    if (!loaded || loading) return t('common.loading')
    if (listFailed) return t('oxeAgents.sidebar.loadFailed')
    return threads.some(thread => thread.projectId.startsWith('oxeagent:'))
      ? t('oxeAgents.sidebar.missingPersonal')
      : t('oxeAgents.sidebar.emptyPersonal')
  }

  const filteredPersonal = useMemo(() => {
    if (!trimmed) return agents
    return agents.filter(agent =>
      searchKey(`${agent.name} ${agent.role} ${agent.provider ?? ''} ${agent.slug}`).includes(trimmed)
    )
  }, [agents, trimmed])

  const filteredWorkspace = useMemo(() => {
    if (!trimmed) return workspaceAgents
    return workspaceAgents.filter(agent =>
      searchKey(`${agent.name} ${agent.description} ${agent.source} ${agent.id}`).includes(trimmed)
    )
  }, [workspaceAgents, trimmed])

  const resolveScopeSublabel = (agent: OxePersonalAgentView): string => {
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

  const effectiveSelectedPersonalId =
    studioTarget?.kind === 'personal'
      ? studioTarget.id
      : studioTarget === null
        ? (selectedPersonalId ?? agents[0]?.id ?? null)
        : null

  return (
    <div className={styles.rail} data-testid="agent-studio-rail">
      <SidebarFilter
        icon={<Search size={14} />}
        aria-label={t('oxeAgents.sidebar.filterLabel')}
        placeholder={t('oxeAgents.sidebar.filterPlaceholder')}
        value={query}
        onChange={event => setQuery(event.target.value)}
        onClear={() => setQuery('')}
        clearLabel={i18n.t('common:nav.clearSearch')}
        autoComplete="off"
        spellCheck={false}
      />

      <nav className={styles.list} aria-label={t('oxeAgents.sidebar.agentsTab')}>
        <section className={styles.section} aria-label={t('oxeAgents.sidebar.myAgents')}>
          <SidebarSection
            label={t('oxeAgents.sidebar.myAgents')}
            alwaysShowAction={agents.length === 0}
            action={<IconButton size="sm" label={refreshLabel} title={refreshLabel}
              icon={<RefreshCw size={14} aria-hidden="true" />} disabled={loading} onClick={() => void load()} />}
          />
          {filteredPersonal.length === 0 ? (
            <p className={styles.emptyNote} role="status">
              {emptyLabel()}
            </p>
          ) : (
            <div className={styles.rows}>
              {filteredPersonal.map(agent => {
                const liveState = derivePersonalAgentLiveState(agent, threads)
                const isSelected = effectiveSelectedPersonalId === agent.id
                const dotTone =
                  liveState === 'needs-you'
                    ? 'needs-you'
                    : liveState === 'working' || liveState === 'thinking'
                      ? 'working'
                      : liveState === 'done'
                        ? 'done'
                        : 'idle'
                const status = dotTone === 'needs-you' ? t('status.attention')
                  : dotTone === 'working' ? t('status.running')
                    : dotTone === 'done' ? t('status.completed') : ''
                const sublabel = `${providerLabel(agent.provider)} · ${resolveScopeSublabel(agent)}`

                return (
                  <button
                    key={agent.id}
                    type="button"
                    className={styles.agentRow}
                    data-testid={`rail-personal-agent-${agent.slug}`}
                    aria-current={isSelected ? 'true' : undefined}
                    onClick={() => {
                      selectPersonal(agent.id)
                      setStudioTarget({ kind: 'personal', id: agent.id })
                    }}
                  >
                    <span className={styles.avatarWrap}>
                      <SergipeMascot face={agent.face} size={20} state={liveState} decorative />
                      {dotTone !== 'idle' && (
                        <span className={styles.statusDot} data-tone={dotTone} aria-hidden="true" />
                      )}
                    </span>
                    <span className={styles.rowCopy}>
                      <span className={styles.rowName} title={agent.name}>{agent.name}</span>
                      <span className={styles.agentMeta}>
                        {status && <span className={styles.stateWord} data-tone={dotTone}>{status}</span>}
                        <span className={styles.rowSub} title={sublabel}>{sublabel}</span>
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </section>

        {workspaceAgents.length > 0 && (
          <section className={styles.section} aria-label={t('oxeAgents.sidebar.workspaceAgents')}>
            <SidebarGroup
              className={styles.workspaceGroup}
              aria-expanded={trimmed ? true : workspaceOpen}
              lead={<ChevronDown size={12} className={styles.chevron} aria-hidden="true" />}
              title={t('oxeAgents.sidebar.workspaceAgents')}
              meta={<span className={styles.count}>{filteredWorkspace.length}</span>}
              onSelect={() => setWorkspaceOpen(open => !open)}
            />
            {(trimmed || workspaceOpen) && (
              <div className={styles.rows}>
                {filteredWorkspace.length === 0 ? (
                  <p className={styles.emptyNote}>{t('oxeAgents.sidebar.emptyFiltered')}</p>
                ) : (
                  filteredWorkspace.map(agent => {
                    const isSelected = studioTarget?.kind === 'workspace' && studioTarget.id === agent.id
                    return (
                      <button
                        key={agent.id}
                        type="button"
                        className={styles.agentRow}
                        data-testid={`rail-workspace-agent-${agent.id}`}
                        aria-current={isSelected ? 'true' : undefined}
                        onClick={() => setStudioTarget({ kind: 'workspace', id: agent.id })}
                      >
                        <span className={styles.avatarWrap}>
                          <Bot size={15} aria-hidden="true" />
                        </span>
                        <span className={styles.rowCopy}>
                          <span className={styles.rowName} title={agent.name}>{agent.name}</span>
                          {agent.description && <span className={styles.rowSub} title={agent.description}>{agent.description}</span>}
                        </span>
                        <Badge intent="neutral" className={styles.sourceTag}>
                          {SOURCE_LABELS[agent.source]}
                        </Badge>
                      </button>
                    )
                  })
                )}
              </div>
            )}
          </section>
        )}
      </nav>

      <div className={styles.footer}>
        <Button
          variant="secondary"
          size="sm"
          className={styles.newBtn}
          data-agent-create-launcher=""
          data-testid="rail-new-agent-button"
          icon={<Plus size={14} aria-hidden="true" />}
          onClick={() => setStudioTarget({ kind: 'create' })}
        >
          {t('oxeAgents.newAgent')}
        </Button>
        {channelsEnabled && (
          <Button
            variant="ghost"
            size="sm"
            className={styles.newChannelBtn}
            data-testid="rail-new-channel-button"
            icon={<Hash size={13} aria-hidden="true" />}
            title={i18n.language === 'pt-BR' ? 'Novo canal (#)' : 'New channel (#)'}
            onClick={() => dispatchOpenChannels({ focusCreate: true })}
          >
            {i18n.language === 'pt-BR' ? 'Canal' : 'Channel'}
          </Button>
        )}
      </div>
    </div>
  )
}
