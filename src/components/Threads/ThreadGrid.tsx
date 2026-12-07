import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type { Workspace } from '../../../shared/types/workspace'
import type { ConversationThread } from '../../../shared/types/thread'
import { i18n } from '../../i18n'
import { useThreadStore } from '../../store/thread.store'
import { Splitter } from '../../ui'
import { ThreadView } from './ThreadView'
import { ErrorBoundary } from '../common/ErrorBoundary'
import { recoverComposer } from './composerRecovery'
import { SPLIT_RATIO_DEFAULT, SPLIT_RATIO_MAX, SPLIT_RATIO_MIN } from './threadGridLayout'
import { noteThreadViewShown, warmThreadRenderWorker } from './threadRenderClient'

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

function isOxeAgentThreadId(
  id: string | null,
  threads: readonly ConversationThread[],
  snapshotThreadId?: string | null,
  snapshotThreadProjectId?: string | null
): boolean {
  if (!id) return false
  const fromList = threads.find(thread => thread.id === id)
  if (fromList) return fromList.projectId.startsWith('oxeagent:')
  if (snapshotThreadId === id && snapshotThreadProjectId) return snapshotThreadProjectId.startsWith('oxeagent:')
  return false
}

export function ThreadGrid({ onNewThread, onAccounts, onDelegations }: { onNewThread?: (draft?: string) => void; onAccounts?: () => void; onDelegations?: () => void }) {
  const { t } = useTranslation('thread')
  // OXE-510: before the first conversation's answers render (the same commit), the render worker starts warming: their
  // Markdown is drawn from the main thread a frame later and the worker boots at idle. Once per session; a no-op after.
  warmThreadRenderWorker()
  const storeSelectedId = useThreadStore(state => state.selectedId)
  const snapshotThreadId = useThreadStore(state => state.snapshot?.thread.id ?? null)
  const snapshotThreadProjectId = useThreadStore(state => state.snapshot?.thread.projectId ?? null)
  // The conversation on screen: while the next one loads (F7.2) it is still the previous one, which keeps its view
  // mounted (its scroll position, review state and project) until the next one replaces it.
  const storeShownId = snapshotThreadId ?? storeSelectedId
  const storeSecondaryId = useThreadStore(state => state.secondaryId)
  const activeCell = useThreadStore(state => state.activeCell)
  const splitRatio = useThreadStore(state => state.splitRatio)
  const setSplitRatio = useThreadStore(state => state.setSplitRatio)
  const threads = useThreadStore(state => state.threads)
  const projects = useThreadStore(state => state.projects)
  const regularThreads = useMemo(
    () => threads.filter(thread => !thread.projectId.startsWith('oxeagent:')),
    [threads]
  )
  const selectedId = isOxeAgentThreadId(storeSelectedId, threads, snapshotThreadId, snapshotThreadProjectId) ? null : storeSelectedId
  const shownId = isOxeAgentThreadId(storeShownId, threads, snapshotThreadId, snapshotThreadProjectId) ? selectedId : storeShownId
  const secondaryId = isOxeAgentThreadId(storeSecondaryId, threads, snapshotThreadId, snapshotThreadProjectId) ? null : storeSecondaryId
  const primary = regularThreads.find(thread => thread.id === shownId)
  const secondary = regularThreads.find(thread => thread.id === secondaryId)
  const primaryName = projects.find(project => project.projectId === primary?.projectId)?.displayName
  const secondaryName = projects.find(project => project.projectId === secondary?.projectId)?.displayName
  const primaryWorkspace = useMemo(() => projectView(primary, primaryName), [primary, primaryName])
  const secondaryWorkspace = useMemo(() => projectView(secondary, secondaryName), [secondary, secondaryName])
  const callbacks = useStableCallbacks({ onNewThread, onAccounts, onDelegations })

  // The divider's value is a share of the grid in percent: while dragging, one point is a hundredth of its width.
  const gridRef = useRef<HTMLDivElement>(null)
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

  // OXE-549: OxeChat hidden (its host keeps the grid mounted) gives the render worker back after a while; shown, warms it.
  useEffect(() => {
    const host = gridRef.current?.closest('.thread-host')
    if (!host || typeof MutationObserver === 'undefined') return
    const report = (): void => noteThreadViewShown(!host.classList.contains('thread-host-hidden'))
    report()
    const observer = new MutationObserver(report)
    observer.observe(host, { attributes: true, attributeFilter: ['class'] })
    return () => { observer.disconnect(); noteThreadViewShown(false) }
  }, [])

  const style = split ? { '--thread-split': `${splitRatio}%` } as CSSProperties : undefined
  return <div ref={gridRef} className={`thread-grid${split ? ' is-split' : ''}`} style={style} role="group" aria-label={split ? t('grid.split') : t('grid.single')}
      onPointerDownCapture={split ? measure : undefined}>
    <div className={`thread-cell${activeCell === 'primary' ? ' is-active' : ''}`}>
      <ErrorBoundary key={shownId ?? 'empty-primary'} id="conversations" label={i18n.t('app.boundary.conversations')} onReset={recoverComposer}><ConversationView threadId={selectedId} workspace={primaryWorkspace} active={!secondaryId || activeCell === 'primary'} cell={secondaryId ? 'primary' : undefined} onActivate={activatePrimary} {...callbacks} /></ErrorBoundary>
    </div>
    {secondaryId && <Splitter className="thread-split-handle" orientation="vertical" label={t('grid.resize')} value={splitRatio} min={SPLIT_RATIO_MIN} max={SPLIT_RATIO_MAX}
      defaultValue={SPLIT_RATIO_DEFAULT} step={SPLIT_RATIO_STEP} unit={unit} onChange={setSplitRatio} />}
    {secondaryId && <div className={`thread-cell${activeCell === 'secondary' ? ' is-active' : ''}`}>
      <ErrorBoundary key={secondaryId} id="conversations" label={i18n.t('app.boundary.conversations')} onReset={recoverComposer}><ConversationView threadId={secondaryId} workspace={secondaryWorkspace} active={activeCell === 'secondary'} cell="secondary" onActivate={activateSecondary} {...callbacks} /></ErrorBoundary>
    </div>}
  </div>
}
