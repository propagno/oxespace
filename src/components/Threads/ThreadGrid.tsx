import { onMemoryPressure, memoryPressure } from '../../lib/memoryPressure'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type { Workspace } from '../../../shared/types/workspace'
import type { ConversationThread } from '../../../shared/types/thread'
import { i18n } from '../../i18n'
import { useOxeAgentsStore, type OxeAgentSkillDetail, type OxePersonalAgentView } from '../../store/oxe-agents.store'
import { INACTIVE_SNAPSHOT_BYTES, retainThreadSnapshots } from '../../store/threadSnapshotCache'
import { useThreadStore } from '../../store/thread.store'
import { ViewSkeleton } from '../Navigation/ModeViews'
import { Button, Splitter } from '../../ui'
import { deriveAgentStarterPrompts } from '../OxeAgents/agentPresentation'
import { startLiveText } from './threadLiveText'
import { ThreadView, type ThreadStandaloneAgent } from './ThreadView'
import { ErrorBoundary } from '../common/ErrorBoundary'
import { recoverComposer } from './composerRecovery'
import { SPLIT_RATIO_DEFAULT, SPLIT_RATIO_MAX, SPLIT_RATIO_MIN } from './threadGridLayout'
import { noteThreadViewShown, warmThreadRenderWorker } from './threadRenderClient'

/** Keep both mounted panes and a small warm history when another workspace is visible. */
function trimInactiveSnapshots(): void {
  const { selectedId, secondaryId, snapshotCache, snapshotCacheOrder } = useThreadStore.getState()
  const cache = retainThreadSnapshots({ snapshots: snapshotCache, order: snapshotCacheOrder, pinned: [selectedId, secondaryId] },
    new Set(snapshotCacheOrder), INACTIVE_SNAPSHOT_BYTES / 4)
  if (cache.order.length < snapshotCacheOrder.length) {
    useThreadStore.setState({ snapshotCache: cache.snapshots, snapshotCacheOrder: cache.order })
  }
}

/** One arrow key moves the side-by-side divider by this many percent. */
const SPLIT_RATIO_STEP = 5

/** View context for reusable file/Git panels; never persisted as a Code workspace. */
function projectView(thread: ConversationThread | undefined, name: string | undefined): Workspace | undefined {
  if (!thread) return undefined
  return { id: `thread:${thread.projectId}`, name: name ?? thread.rootPath.split(/[\\/]/).filter(Boolean).at(-1) ?? i18n.t('thread:common.project'), rootPath: thread.rootPath,
    layout: '1x1', layoutPreset: 1, themeId: 'midnight', uiDensity: 'compact', defaultShellProfileId: '', autoStart: false, isActive: false, color: null, panes: [] }
}

/**
 * OXE-547: a conversation re-renders from its own stores, not with App. Every view switch re-renders App, and with
 * it, when the grid handed new props down each time, the whole conversation (header, timeline rows, composer).
 */
const ConversationView = memo(ThreadView)
type GridCallbacks = { onNewThread?: (draft?: string) => void; onAccounts?: () => void; onDelegations?: () => void }

/** Callbacks that keep their identity across renders and call the latest ones given; absent ones stay absent. */
function useStableCallbacks({ onNewThread, onAccounts, onDelegations }: GridCallbacks): GridCallbacks {
  const latest = useRef<GridCallbacks>({})
  latest.current = { onNewThread, onAccounts, onDelegations }
  const newThread = useCallback((draft?: string) => latest.current.onNewThread?.(draft), [])
  const accounts = useCallback(() => latest.current.onAccounts?.(), [])
  const delegations = useCallback(() => latest.current.onDelegations?.(), [])
  return { onNewThread: onNewThread && newThread, onAccounts: onAccounts && accounts, onDelegations: onDelegations && delegations }
}
const activatePrimary = (): void => useThreadStore.getState().setActiveCell('primary')
const activateSecondary = (): void => useThreadStore.getState().setActiveCell('secondary')

function summarizeAgentBrief(agent: Pick<OxePersonalAgentView, 'role' | 'brief'>): string | undefined {
  const rawBrief = agent.brief.trim()
  if (rawBrief.length > 0 && rawBrief.length <= 220 && !/^#+\s/m.test(rawBrief)) {
    return rawBrief
  }
  const role = agent.role.trim()
  if (role) return role
  if (!rawBrief) return undefined
  const plain = rawBrief
    .replace(/^#+\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.length > 200 ? `${plain.slice(0, 197).trimEnd()}…` : plain
}

function resolveStandaloneAgent(
  thread: ConversationThread | undefined,
  agents: readonly OxePersonalAgentView[],
  skillsByAgent: Record<string, OxeAgentSkillDetail[]>,
  language: string
): ThreadStandaloneAgent | undefined {
  if (!thread || !thread.projectId.startsWith('oxeagent:')) return undefined
  const slug = thread.projectId.slice('oxeagent:'.length)
  const matched = agents.find(agent => agent.slug === slug || agent.id === slug)
  if (!matched) {
    return {
      name: slug || i18n.t('thread:sidebar.personalSpace'),
      provider: thread.provider
    }
  }
  const skills = skillsByAgent[matched.id] ?? matched.skills
  return {
    name: matched.name,
    brief: summarizeAgentBrief(matched),
    provider: thread.provider,
    model: thread.model ?? undefined,
    face: matched.face,
    starters: deriveAgentStarterPrompts(matched, skills, language)
  }
}

export function ThreadGrid({ onNewThread, onAccounts, onDelegations, agentView }: { agentView?: boolean; onNewThread?: (draft?: string) => void; onAccounts?: () => void; onDelegations?: () => void }) {
  const { t, i18n: language } = useTranslation('thread')
  // OXE-510: before the first conversation's answers render (the same commit), the render worker starts warming: their
  // Markdown is drawn from the main thread a frame later and the worker boots at idle. Once per session; a no-op after.
  warmThreadRenderWorker()
  const selectedId = useThreadStore(state => state.selectedId)
  // Do not build an empty welcome screen and composer just to tear them
  // down when the initial catalog picks an existing conversation.
  const mountedPrimary = useRef(false)
  const pending = useThreadStore(state => !state.snapshot && !state.secondaryId &&
    !state.errors.selection && ((!state.listLoaded && state.loading) || !!state.selectedId))
  const opening = !mountedPrimary.current && pending
  useLayoutEffect(() => { if (!opening) mountedPrimary.current = true }, [opening])
  const snapshotThreadId = useThreadStore(state => state.snapshot?.thread.id ?? null)
  // The conversation on screen: while the next one loads (F7.2) it is still the previous one, which keeps its view
  // mounted (its scroll position, review state and project) until the next one replaces it.
  const shownId = snapshotThreadId ?? selectedId
  const secondaryId = useThreadStore(state => agentView ? null : state.secondaryId)
  const activeCell = useThreadStore(state => state.activeCell)
  const splitRatio = useThreadStore(state => state.splitRatio)
  const setSplitRatio = useThreadStore(state => state.setSplitRatio)
  const primary = useThreadStore(state => {
    const id = state.snapshot?.thread.id ?? state.selectedId
    if (!id) return undefined
    return state.threads.find(thread => thread.id === id) ?? (state.snapshot?.thread.id === id ? state.snapshot.thread : undefined)
  })
  const secondary = useThreadStore(state => (state.secondaryId ? state.threads.find(thread => thread.id === state.secondaryId) : undefined))
  const primaryProjectName = useThreadStore(state => {
    const projectId = primary?.projectId
    if (!projectId || projectId.startsWith('oxeagent:')) return undefined
    return state.projects.find(project => project.projectId === projectId)?.displayName
  })
  const secondaryProjectName = useThreadStore(state => {
    const projectId = secondary?.projectId
    if (!projectId || projectId.startsWith('oxeagent:')) return undefined
    return state.projects.find(project => project.projectId === projectId)?.displayName
  })
  const personalAgents = useOxeAgentsStore(state => state.agents)
  const personalAgentsLoaded = useOxeAgentsStore(state => state.loaded)
  const personalAgentsLoading = useOxeAgentsStore(state => state.loading)
  const loadPersonalAgents = useOxeAgentsStore(state => state.load)
  const skillsByAgent = useOxeAgentsStore(state => state.skillsByAgent)
  const hasPersonalOpen = Boolean(primary?.projectId.startsWith('oxeagent:') || secondary?.projectId.startsWith('oxeagent:'))
  useEffect(() => {
    if (hasPersonalOpen && !personalAgentsLoaded && !personalAgentsLoading) void loadPersonalAgents()
  }, [hasPersonalOpen, personalAgentsLoaded, personalAgentsLoading, loadPersonalAgents])
  const primaryStandalone = useMemo(
    () => resolveStandaloneAgent(primary, personalAgents, skillsByAgent, language.language),
    [primary, personalAgents, skillsByAgent, language.language]
  )
  const secondaryStandalone = useMemo(
    () => resolveStandaloneAgent(secondary, personalAgents, skillsByAgent, language.language),
    [secondary, personalAgents, skillsByAgent, language.language]
  )
  const primaryName = primary?.projectId.startsWith('oxeagent:')
    ? (primaryStandalone?.name ?? t('sidebar.personalSpace'))
    : primaryProjectName
  const secondaryName = secondary?.projectId.startsWith('oxeagent:')
    ? (secondaryStandalone?.name ?? t('sidebar.personalSpace'))
    : secondaryProjectName
  const primaryWorkspace = useMemo(() => projectView(primary, primaryName), [primary, primaryName])
  const secondaryWorkspace = useMemo(() => projectView(secondary, secondaryName), [secondary, secondaryName])
  const callbacks = useStableCallbacks({ onNewThread, onAccounts, onDelegations })

  // The divider's value is a share of the grid in percent: while dragging, one point is a hundredth of its width.
  const gridRef = useRef<HTMLDivElement>(null)
  // Keyed conversation views remount on selection. Keep the window's subscription
  // stable while threadLiveText replaces the primary and secondary targets.
  useEffect(() => startLiveText(undefined, undefined, gridRef.current?.closest('.thread-host')), [])
  const [unit, setUnit] = useState(1)
  const measure = useCallback(() => {
    const width = gridRef.current?.getBoundingClientRect().width ?? 0
    setUnit(width > 0 ? width / 100 : 1)
  }, [])
  const split = Boolean(secondaryId)
  useLayoutEffect(() => { if (split) measure() }, [split, measure])
  useEffect(() => {
    const node = gridRef.current
    if (!split || !node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measure())
    observer.observe(node)
    return () => observer.disconnect()
  }, [split, measure])

  useEffect(() => {
    if (memoryPressure() === 'high' || memoryPressure() === 'critical') trimInactiveSnapshots()
    return onMemoryPressure(level => {
      if (level === 'high' || level === 'critical') trimInactiveSnapshots()
    })
  }, [])

  // OXE-549: OxeChat hidden (its host keeps the grid mounted) gives the render worker back after a while; shown, warms it.
  useEffect(() => {
    const host = gridRef.current?.closest('.thread-host')
    if (!host || typeof MutationObserver === 'undefined') return
    const report = (): void => noteThreadViewShown(!host.classList.contains('thread-host-hidden'), trimInactiveSnapshots)
    report()
    const observer = new MutationObserver(report)
    observer.observe(host, { attributes: true, attributeFilter: ['class'] })
    return () => { observer.disconnect(); noteThreadViewShown(false) }
  }, [])

  const style = split ? { '--thread-split': `${splitRatio}%` } as CSSProperties : undefined
  return <div ref={gridRef} className={`thread-grid${split ? ' is-split' : ''}`} style={style} role="group" aria-label={split ? t('grid.split') : t('grid.single')}
      onPointerDownCapture={split ? measure : undefined}>
    {secondaryId && <div className="thread-compact-switch" role="group" aria-label={t('grid.split')}>
      {([primary, secondary] as const).map((thread, index) => {
        const label = t('grid.compactPane', { number: index + 1, name: thread?.title || t('grid.single') })
        return <Button key={index} size="sm" variant="ghost" title={label} aria-label={label}
          aria-pressed={activeCell === (index ? 'secondary' : 'primary')}
          onClick={index ? activateSecondary : activatePrimary}>
          <span>{index + 1} · {thread?.title || t('grid.single')}</span>
        </Button>
      })}
    </div>}
    <div className={`thread-cell${activeCell === 'primary' ? ' is-active' : ''}`}>
      {opening ? <ViewSkeleton name="Chat" /> : <ErrorBoundary key={shownId ?? 'empty-primary'} id="conversations" label={i18n.t('app.boundary.conversations')} onReset={recoverComposer}><ConversationView gridStream threadId={selectedId} workspace={primaryWorkspace} standaloneAgent={primaryStandalone} active={!secondaryId || activeCell === 'primary'} cell={secondaryId ? 'primary' : undefined} onActivate={activatePrimary} {...callbacks} /></ErrorBoundary>}
    </div>
    {secondaryId && <Splitter className="thread-split-handle" orientation="vertical" label={t('grid.resize')} value={splitRatio} min={SPLIT_RATIO_MIN} max={SPLIT_RATIO_MAX}
      defaultValue={SPLIT_RATIO_DEFAULT} step={SPLIT_RATIO_STEP} unit={unit} onChange={setSplitRatio} />}
    {secondaryId && <div className={`thread-cell${activeCell === 'secondary' ? ' is-active' : ''}`}>
      <ErrorBoundary key={secondaryId} id="conversations" label={i18n.t('app.boundary.conversations')} onReset={recoverComposer}><ConversationView gridStream threadId={secondaryId} workspace={secondaryWorkspace} standaloneAgent={secondaryStandalone} active={activeCell === 'secondary'} cell="secondary" onActivate={activateSecondary} {...callbacks} /></ErrorBoundary>
    </div>}
  </div>
}
