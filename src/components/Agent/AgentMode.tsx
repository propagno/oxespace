import { ConversationHeaderSlot } from '../Threads/ConversationHeaderSlot'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, BookOpen, Clock3, Hash, PanelLeft, Plus, Settings2, X } from 'lucide-react'
import type { Channel } from '../../../shared/types/channel'
import type { ConversationThread } from '../../../shared/types/thread'
import { isSameRootPath } from '../../../shared/utils/path'
import { startOxeAgentChat } from '../../app/oxeAgentsLaunch'
import { useThreadStore } from '../../store/thread.store'
import { useUIStore } from '../../store/ui.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { useOxeAgentsStore, type OxePersonalAgentView } from '../../store/oxe-agents.store'
import { Button, EmptyState, IconButton, LoadingState, Notice, SearchInput } from '../../ui'
import { ThreadGrid } from '../Threads/ThreadGrid'
import { AgentStudioCanvas } from '../OxeAgents/AgentStudioCanvas'
import { AgentStudioRail, derivePersonalAgentLiveState } from '../OxeAgents/AgentStudioRail'
import { SergipeMascot } from '../OxeAgents/mascots'
import { dispatchOpenChannels } from '../Channels/ChannelsHost'
import { EmbeddedChannel } from '../Channels/ChannelsDialog'
import { AgentContext } from './AgentContext'
import { directThreads, keyOf, lastConversation, readSelection, rememberSelection } from './agentNavigation'
import './AgentMode.css'

export interface AgentModeProps {
  legacy: boolean
  go: (view: 'agent' | 'thread') => void
  openCode: (root: string) => Promise<void>
  root?: string
  projectId?: string
  onLeave: () => void
  onAdd: () => void
  onProject: (id: string) => void
  onAccounts: () => void
  onDelegations: () => void
}

function Studio({ mode, created }: { mode: AgentModeProps; created?: (agent: OxePersonalAgentView) => void }) {
  const projects = useThreadStore(s => s.projects)
  const project = mode.projectId ?? projects.find(p => !p.hidden)?.projectId
  return <AgentStudioCanvas activeProjectId={project} activeRootPath={mode.root} onCreatedAgent={created}
    onLeaveDraft={mode.onLeave} onOpenAddProject={mode.onAdd}
    onStartWorkspaceAgent={agent => {
      useUIStore.getState().setThreadSidebarTab('conversations')
      useOxeAgentsStore.getState().setComposerAgentId(agent.id)
      mode.go('thread')
      if (project) mode.onProject(project)
      else mode.onAdd()
    }}
    onOpenFileInCode={sourcePath => {
      const root = mode.root
      if (!root) return
      void mode.openCode(root).then(async () => {
        const ws = useWorkspaceStore.getState().workspaces.find(w => isSameRootPath(w.rootPath, root, window.oxe.app.platform))
        if (!ws) return
        const { useEditorStore } = await import('../../store/editor.store')
        await useEditorStore.getState().openFile({ workspaceId: ws.id, rootPath: ws.rootPath, relativePath: sourcePath.replace(/^[\\/]+/, '') })
      }).catch(() => undefined)
    }} />
}

export function AgentMode(props: AgentModeProps) {
  return props.legacy ? <Studio mode={props} /> : <Workspace mode={props} />
}

function Workspace({ mode }: { mode: AgentModeProps }) {
  const { t, i18n } = useTranslation('thread')
  const agents = useOxeAgentsStore(s => s.agents)
  const loaded = useOxeAgentsStore(s => s.loaded)
  const error = useOxeAgentsStore(s => s.error)
  const selected = useOxeAgentsStore(s => s.selectedId)
  const threads = useThreadStore(s => s.threads)
  const ready = useThreadStore(s => s.listLoaded)
  const current = useThreadStore(s => s.selectedId)
  const snapshotId = useThreadStore(s => s.snapshot?.thread.id)
  const editing = useUIStore(s => s.threadSidebarTab === 'agents')
  const [saved] = useState(readSelection)
  const [filter, setFilter] = useState('')
  const [pending, setPending] = useState(false)
  const [panel, setPanel] = useState<'history' | 'context' | null>(null)
  const [channels, setChannels] = useState<Channel[] | null>(null)
  const [channelId, setChannelId] = useState<string | null>(saved.channelId)
  const [collapsed, setCollapsed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const lock = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const origin = useRef<HTMLElement | null>(null)
  const history = useMemo(() => directThreads(threads, agents), [threads, agents])
  const owner = agents.find(agent => history.get(agent.id)?.some(row => row.id === current))
  const agent = owner ?? agents.find(item => item.id === selected) ?? agents.find(item => item.id === saved.agentId) ?? agents[0]
  const channel = channels?.find(ch => ch.id === channelId)
  const active = history.get(agent?.id)?.find(row => row.id === current)
  const pendingCount = Array.from(history.values()).flat().filter(item => item.status === 'approval').length
  const showRail = !collapsed
  const space = useRef<HTMLDivElement>(null)
  const hideOnSmallScreen = () => {
    if (space.current && space.current.clientWidth <= 730) setCollapsed(true)
  }
  const clean = () => {
    hideOnSmallScreen()
    setPanel(null)
    setChannelId(null)
    setFailure('')
    useUIStore.getState().setThreadSidebarTab('conversations')
  }
  const closePanel = () => {
    setPanel(null)
    origin.current?.focus()
  }
  const choose = (person: OxePersonalAgentView, row?: ConversationThread) => {
    if (lock.current) return
    clean()
    useOxeAgentsStore.getState().select(person.id)
    const next = row ?? history.get(person.id)?.[0]
    rememberSelection(person.id, next?.id)
    if (next) void useThreadStore.getState().select(next.id)
    else void create(person)
  }
  async function create(person: OxePersonalAgentView) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    clean()
    useOxeAgentsStore.getState().select(person.id)
    try {
      const id = await startOxeAgentChat({ agent: person, direct: true, shouldSelect: () => mounted.current })
      if (!mounted.current) return
      if (id) rememberSelection(person.id, id)
      else setFailure(t('oxeAgents.launchFailed'))
    } catch { setFailure(t('oxeAgents.launchFailed')) }
    finally { lock.current = false; setBusy(false) }
  }

  useEffect(() => {
    const store = useOxeAgentsStore.getState()
    if (!store.loaded && !store.loading) void store.load()
    const focused = useThreadStore.getState().activeCell
    useThreadStore.getState().setActiveCell('primary')
    const api = window.oxe?.channel
    let live = true
    let revision = 0
    let off: (() => void) | undefined
    const refresh = async () => {
      const seq = ++revision
      try {
        const list = await api?.listAll?.()
        if (live && seq === revision) {
          const available = (list ?? []).filter(item => !item.archivedAt)
          setChannels(available)
          setChannelId(value => available.some(ch => ch.id === value) ? value : null)
        }
      } catch { if (live) setFailure(t('channels.failed')) }
    }
    void api?.state?.().then(result => {
      if (!live) return
      if (!result.enabled) { setChannelId(null); return }
      off = api.onChanged?.(refresh)
      void refresh()
    }).catch(() => undefined)
    const reload = (event: Event) => {
      const id = (event as CustomEvent<string>).detail
      if (id) {
        setPanel(null)
        setChannelId(id)
        rememberSelection(null, undefined, id)
      }
      void refresh()
    }
    const direct = () => { setChannelId(null); setPanel(null) }
    window.addEventListener('oxe:reload-channels', reload)
    window.addEventListener('oxe:open-agent-direct', direct)
    return () => {
      live = false
      off?.()
      window.removeEventListener('oxe:reload-channels', reload)
      window.removeEventListener('oxe:open-agent-direct', direct)
      if (focused === 'secondary' && useThreadStore.getState().secondaryId) useThreadStore.getState().setActiveCell(focused)
    }
  }, [t])

  const initialized = useRef(false)
  useEffect(() => {
    if (!loaded || !ready || initialized.current) return
    initialized.current = true
    if (editing) return
    if (!agents.length) {
      if (!channelId && !error) useUIStore.getState().openAgentInStudio({ kind: 'create' })
      return
    }
    const person = owner ?? agents.find(item => item.id === saved.agentId) ?? agent
    const item = history.get(person.id)?.find(row => row.id === saved.conversationId) ?? history.get(person.id)?.[0]
    useOxeAgentsStore.getState().select(person.id)
    if (!owner && item && !channelId) void useThreadStore.getState().select(item.id, false)
  }, [loaded, ready, editing, agents, owner, saved, channelId, error, agent, history])
  useEffect(() => {
    if (active && agent && !channelId && !editing) rememberSelection(agent.id, active.id)
  }, [active, agent, channelId, editing])
  const canShow = !editing && !channel && !busy && active && snapshotId === active.id
  const search = keyOf(filter)
  const heading = (title: string, action?: ReactNode) => <div className="agent-section"><strong>{title}</strong>{action}</div>
  const toggle = (name: 'history' | 'context') => {
    origin.current = document.activeElement as HTMLElement
    setPanel(previous => previous === name ? null : name)
  }
  const time = new Intl.DateTimeFormat(i18n.language, { hour: '2-digit', minute: '2-digit' })
  const rows = agents.flatMap(person => {
    const items = history.get(person.id) ?? []
    const matches = keyOf(person.name).includes(search)
    const visible = items.filter(item => (!pending || item.status === 'approval') && (matches || keyOf(item.title).includes(search)))
    if (!visible.length && (pending || !matches)) return []
    const lastId = lastConversation(person.id)
    const recent = visible.find(row => row.id === current) ?? visible.find(row => row.id === lastId)
    return (pending ? visible : [recent ?? visible[0]]).map(item => {
      const needs = item?.status === 'approval'
      return <Button variant="ghost" className="agent-row" type="button" key={item?.id ?? person.id} disabled={busy}
        aria-current={!channel && !editing && (pending ? item.id === current : agent?.id === person.id) ? 'true' : undefined}
        title={person.name} onClick={() => choose(person, item)}>
        <SergipeMascot size={28} decorative face={person.face} state={derivePersonalAgentLiveState(person, items)} />
        <span className="agent-copy"><strong>{person.name}</strong><small data-attention={needs}>
          {needs ? t('status.attention') + ' · ' : item?.status === 'running' ? t('status.running') + ' · ' : ''}{item?.title || person.role || t('agentMode.new')}
        </small></span>{item && <time>{time.format(item.updatedAt)}</time>}
      </Button>
    })
  })
  const sidebar = <aside className="agent-rail" aria-label={t('oxeAgents.sidebar.agentsTab')}>
    <header><strong>{t('oxeAgents.sidebar.agentsTab')}</strong>
      <IconButton label={t('agentMode.create')} data-agent-create-launcher icon={<Plus size={16}/>} onClick={() => {
        origin.current = document.activeElement as HTMLElement
        hideOnSmallScreen()
        useUIStore.getState().openAgentInStudio({ kind: 'create' })
      }}/>
    </header>
    <SearchInput value={filter} aria-label={t('agentMode.search')} placeholder={t('agentMode.search')}
      onChange={setFilter} onKeyDown={event => { if (event.key === 'Escape') setFilter('') }} />
    <div className="agent-filters">{[false,true].map(value => <Button key={String(value)} variant="ghost" size="sm"
      aria-pressed={pending === value} onClick={() => setPending(value)}>{value ? t('agentMode.pending') + ' · ' + pendingCount : t('agentMode.all')}</Button>)}</div>
    <div className="agent-list">
      {heading(t('agentMode.mine'))}
      {rows.length ? rows : <p>{t('agentMode.none')}</p>}
      {!pending && channels && <>
        {heading(t('channels.title'), <IconButton size="sm" label={t('channels.newName')} icon={<Plus size={14}/>} onClick={() => dispatchOpenChannels({ focusCreate: true })}/>)}
        {channels.filter(row => keyOf(row.name).includes(search)).map(row =>
          <Button variant="ghost" key={row.id} type="button" className="agent-row" aria-current={channelId === row.id && !editing} onClick={() => {
            clean()
            setChannelId(row.id)
            rememberSelection(null, undefined, row.id)
          }}><Hash size={16}/><span className="agent-copy"><strong>{row.name}</strong><small>{row.purpose}</small></span></Button>)}
      </>}
    </div>
  </aside>
  const back = () => { clean(); requestAnimationFrame(() => origin.current?.focus()) }
  const controls = <div className="agent-bar">
    <IconButton size="sm" label={t('agentMode.sidebar')} icon={<PanelLeft size={16}/>} onClick={() => setCollapsed(!collapsed)}/>
    {editing ? <Button variant="ghost" size="sm" icon={<ArrowLeft size={15}/>} onClick={back}>{t('agentMode.back')}</Button>
    : channel ? <strong>#{channel.name}</strong> : agent && <>
      <SergipeMascot size={28} face={agent.face} decorative state={derivePersonalAgentLiveState(agent, history.get(agent.id) ?? [])}/>
      <span className="agent-copy"><strong>{agent.name}</strong>{agent.role && <small>{agent.role}</small>}</span>
      <IconButton label={t('agentMode.history')} icon={<Clock3 size={16}/>} onClick={() => toggle('history')}/>
      <IconButton label={t('agentMode.new')} disabled={busy} icon={<Plus size={16}/>} onClick={() => void create(agent)}/>
      <IconButton label={t('agentMode.context')} icon={<BookOpen size={16}/>} onClick={() => toggle('context')}/>
      <IconButton label={t('agentMode.configure')} icon={<Settings2 size={16}/>} onClick={() => {
        origin.current = document.activeElement as HTMLElement
        setPanel(null)
        useOxeAgentsStore.getState().select(agent.id)
        useUIStore.getState().openAgentInStudio({ kind: 'personal', id: agent.id })
      }}/>
    </>}
  </div>
  return <div ref={space} className="agent-space" data-testid="agent-mode" data-collapsed={collapsed} onKeyDown={event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('[aria-modal=true]')) {
      if (panel) closePanel()
      else if (showRail && (space.current?.clientWidth ?? 0) <= 730) setCollapsed(true)
      else if (editing) back()
    }
  }}>
    {showRail && <IconButton className="agent-rail-dismiss" label={t('common.close')} icon={<X size={16}/>} onClick={() => setCollapsed(true)}/>}
    {showRail && (editing ? <aside className="agent-rail"><AgentStudioRail activeRootPath={mode.root}/></aside> : sidebar)}
    <section className="agent-main">
      {!canShow && <header>{controls}</header>}
      {(failure || error) && <Notice intent="danger">{failure || error}</Notice>}
      {editing ? <Studio mode={mode} created={person => void create(person)} /> : channel ? <EmbeddedChannel key={channel.id} channelId={channel.id} />
        : canShow ? <ConversationHeaderSlot.Provider value={controls}><ThreadGrid agentView onAccounts={mode.onAccounts} onDelegations={mode.onDelegations} onNewThread={() => void create(agent)}/></ConversationHeaderSlot.Provider>
        : <div className="agent-start">{!ready || !loaded || busy ? <LoadingState label={t('common.loading')} /> :
          <EmptyState compact title={agent?.name || t('agentMode.sidebar')} actions={
            <Button onClick={() => agent ? void create(agent) : useUIStore.getState().openAgentInStudio({ kind: 'create' })}>{agent ? t('agentMode.new') : t('agentMode.create')}</Button>
          } />}</div>}
    </section>
    {panel && agent && !editing && <aside className="agent-panel" onKeyDownCapture={event => {
      if (event.key !== 'Escape' || document.querySelector('[aria-modal=true]')) return
      event.stopPropagation()
      closePanel()
    }} aria-label={t(panel === 'history' ? 'agentMode.history' : 'agentMode.context')}>
      <header><strong>{t(panel === 'history' ? 'agentMode.history' : 'agentMode.context')}</strong><IconButton autoFocus label={t('common.close')} icon={<X size={16}/>} onClick={closePanel}/></header>
      {panel === 'history' ? <>
        <Button variant="secondary" size="sm" onClick={() => void create(agent)}>{t('agentMode.new')}</Button>
        {history.get(agent.id)?.map(item => <Button variant="ghost" className="agent-row" type="button" aria-current={item.id === current} key={item.id}
          onClick={() => choose(agent,item)}><span className="agent-copy"><strong>{item.title}</strong><small>{new Date(item.updatedAt).toLocaleString(i18n.language)} · {item.provider}</small></span></Button>)}
      </> : <AgentContext agent={agent} thread={active}/>}
    </aside>}
  </div>
}
