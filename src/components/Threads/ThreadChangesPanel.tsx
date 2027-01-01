import { respondToThreadRequest } from './respondToThreadRequest'
import { Suspense, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronDown, ListTree, Minus, Maximize2, Minimize2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PreviewElementRef } from '../../../shared/types/design-mode'
import { threadAgentName } from '../../../shared/threadProviders'
import { latestPlanEvent } from './threadPresentation'
import type { ThreadEvent, ThreadRequest, ThreadSnapshot } from '../../../shared/types/thread'
import type { Workspace } from '../../../shared/types/workspace'
import type { PreviewAttachment } from '../WebPreview/WebPreviewPanel'
import type { WorkbenchPanelId } from '../Workbench/panelCatalog'
import { threadPanelLabel } from './threadPanelLabels'
import { ThreadPlan } from './ThreadPlan'
import { ThreadRequestCard } from './ThreadRequestCard'
import { ThreadBackgroundTaskList } from './ThreadSubagentActivity'
import { useAuxTabOverflow } from './useAuxTabOverflow'
import { useThreadWorkbenchStore, type ThreadPanel } from '../../store/thread-workbench.store'
import { useEditorStore } from '../../store/editor.store'
import { threadCommitDraft } from '../../../shared/threadCommitDraft'
import { moveTool, useToolLayout } from './useToolLayout'
import { Button, EmptyState, IconButton, LoadingState, Menu, toast, type MenuEntry } from '../../ui'
import { threadWorkingRoot } from './threadChanges'
import { ThreadTurnReview } from './ThreadTurnReview'
import { ThreadSessionPanel } from './ThreadSessionPanel'
import { CollisionChips } from './CollisionChips'
import { placesBridge } from './placesModel'
import { THREAD_TOOL_PANELS } from './threadToolPanels'
import { chunk, lazyFrom } from '../../lib/chunk'
import { SHARED_PANEL_CHUNKS } from '../../lib/panelChunks'

// Standalone callers of the old places API keep their component contract.
// The desktop host always supplies branches and never loads this chunk.
const PlacesChanges = lazyFrom(chunk(() => import('./PlacesChanges')), module => module.PlacesChanges)
const GitControlPanel = lazyFrom(SHARED_PANEL_CHUNKS.git, module => module.GitControlPanel)
const ChangesPanel = lazyFrom(SHARED_PANEL_CHUNKS.changes, module => module.ChangesPanel)
const EditorPane = lazyFrom(SHARED_PANEL_CHUNKS.files, module => module.EditorPane)
const SearchPanel = lazyFrom(SHARED_PANEL_CHUNKS.search, module => module.SearchPanel)
const BackgroundJobsPanel = lazyFrom(SHARED_PANEL_CHUNKS.background, module => module.BackgroundJobsPanel)
const WebPreviewPanel = lazyFrom(SHARED_PANEL_CHUNKS.webPreview, module => module.WebPreviewPanel)
const ThreadProjectTerminal = lazyFrom(SHARED_PANEL_CHUNKS.threadTerminal, module => module.ThreadProjectTerminal)
/** Thread panels named as everywhere else (src/components/Workbench/panelCatalog.ts). */
const ThreadNetworkPanel = lazyFrom(SHARED_PANEL_CHUNKS.threadNetwork, module => module.ThreadNetworkPanel)
const AndroidPanel = lazyFrom(SHARED_PANEL_CHUNKS.android, module => module.AndroidPanel)
/** The conversation's Queries and Containers, which main lists as its tool tabs (OXC-4: from Mais painéis, no tab row). */
const ActivityPanel = lazyFrom(SHARED_PANEL_CHUNKS.activity, module => module.ActivityPanel)
const ContainersPanel = lazyFrom(SHARED_PANEL_CHUNKS.containers, module => module.ContainersPanel)

const PANEL_ID: Partial<Record<ThreadPanel, WorkbenchPanelId>> = {
  session: 'session', changes: 'changes', git: 'git', files: 'files', search: 'search',
  background: 'background', preview: 'browser', terminal: 'terminal', network: 'httpCalls',
  android: 'android', queries: 'queries', containers: 'containers'
}

const AUX_TABS: ReadonlyArray<{ panel: ThreadPanel; key: 'changes' | 'plan' | 'preview' | 'terminal' | 'requests' }> = [
  { panel: 'changes', key: 'changes' },
  { panel: 'plan', key: 'plan' },
  { panel: 'preview', key: 'preview' },
  { panel: 'terminal', key: 'terminal' },
  { panel: 'requests', key: 'requests' }
]

const AUX_TAB_SET = new Set<ThreadPanel>(AUX_TABS.map(tab => tab.panel))

function collectRequests(snapshot: ThreadSnapshot): ThreadRequest[] {
  const byId = new Map<string, ThreadRequest>()
  for (const req of snapshot.pendingRequests ?? []) byId.set(req.id, req)
  const resolved = new Map<string, Extract<ThreadEvent, { type: 'request-resolved' }>>()
  for (const event of snapshot.events) {
    if (event.type === 'request-resolved') resolved.set(event.id, event)
  }
  for (const event of snapshot.events) {
    if (event.type !== 'request') continue
    if (byId.has(event.request.id)) continue
    const outcome = resolved.get(event.request.id) ?? resolved.get(event.id)
    byId.set(event.request.id, outcome ? { ...event.request, state: outcome.state, resolution: outcome.resolution, resolvedAt: outcome.resolvedAt } : event.request)
  }
  return [...byId.values()].sort((a, b) => Number(b.state === 'pending') - Number(a.state === 'pending') || b.createdAt - a.createdAt)
}

export function ThreadChangesPanel({ snapshot, workspace, comparison, panel, onClose, onSendToConversation, onCompact, maximized = false, onToggleMaximized, onMinimize, layoutActions = [] }: { onMinimize?(): void; layoutActions?: MenuEntry[]; snapshot: ThreadSnapshot; workspace?: Workspace; comparison?: 'branches'; panel: ThreadPanel; onClose(): void; onSendToConversation?(prompt: string, extra?: { images?: PreviewAttachment[]; elements?: PreviewElementRef[] }): void | boolean | Promise<void | boolean>; /** Runs /compact in the conversation; without it the session panel offers no Compact. */ onCompact?(): void; maximized?: boolean; onToggleMaximized?(): void }) {
  const { t } = useTranslation('thread')
  const tabBase = useId()
  const subagents = useMemo(() => snapshot.events.filter((event): event is Extract<ThreadEvent, { type: 'subagent' }> => event.type === 'subagent'), [snapshot.events])
  const stopThreadId = snapshot.thread.capabilities?.features.subagentLifecycle?.enabled && window.oxe?.thread?.stopTask
    ? snapshot.thread.id : undefined
  const latestPlan = useMemo(
    () => latestPlanEvent(snapshot.events) ?? null,
    [snapshot.events]
  )
  const requests = useMemo(() => collectRequests(snapshot), [snapshot])
  const pendingRequestCount = useMemo(() => requests.filter(req => req.state === 'pending').length, [requests])
  const id = snapshot.thread.id
  const unavailable = <EmptyState compact title={t('workbench.unavailable')} />
  // Changes, Git, files and search follow the worktree the provider moved into, when it reported one.
  const root = threadWorkingRoot(snapshot.thread)
  const setPanel = (value: ThreadPanel) => { useThreadWorkbenchStore.getState().setView(id, { panel: value }) }
  const turnId = useThreadWorkbenchStore(state => state.views[id]?.turnId)
  const conversationReview = useThreadWorkbenchStore(state => state.views[id]?.conversationReview)
  const bridge = comparison ? undefined : placesBridge()
  const standalonePlaces = Boolean(bridge?.places && bridge.placeDiff)
  const scopedWorkspace = workspace ? { ...workspace, id: snapshot.thread.workspaceId, rootPath: root } : undefined
  // Only retain a Browser that was actually opened in this conversation.
  const previewOwner = JSON.stringify([id, snapshot.thread.workspaceId])
  const [openedPreview, setOpenedPreview] = useState<string | null>(null)
  const retainPreview = scopedWorkspace && (panel === 'preview' || openedPreview === previewOwner)
  const nextPreview = retainPreview ? previewOwner : null
  if (openedPreview !== nextPreview) setOpenedPreview(nextPreview)
  const openSearchFile = (relativePath: string) => {
    void useEditorStore.getState().openFile({ workspaceId: snapshot.thread.workspaceId, rootPath: root, relativePath })
    useThreadWorkbenchStore.getState().setView(id, { panel: 'files' })
  }
  const currentLabel = panel === 'android' ? t('toolPanels.android')
    : panel === 'plan' ? t('panels.plan')
    : panel === 'requests' ? t('panels.requests')
    : threadPanelLabel(PANEL_ID[panel] ?? 'changes')
  const radioOptions = THREAD_TOOL_PANELS.some(item => item.panel === panel)
    ? THREAD_TOOL_PANELS.map(item => ({ value: item.panel, label: item.label }))
    : [{ value: panel, label: currentLabel }, ...THREAD_TOOL_PANELS.map(item => ({ value: item.panel, label: item.label }))]
  const { layout, update, enabled } = useToolLayout(snapshot.thread.projectId)
  const dragging = useRef<ThreadPanel | null>(null)
  const [drop, setDrop] = useState<ThreadPanel | null>(null)
  const visibleAuxTabs = useMemo(
    () => AUX_TABS.filter(tab => tab.panel !== 'plan' || Boolean(latestPlan) || panel === 'plan')
      .sort((a, b) => layout.order.indexOf(a.panel) - layout.order.indexOf(b.panel)),
    [latestPlan, panel, layout.order]
  )
  const visibleAuxOrder = useMemo(() => visibleAuxTabs.map(tab => tab.panel), [visibleAuxTabs])
  const activeIsPrimaryTab = AUX_TAB_SET.has(panel)
  const tabId = (tabPanel: ThreadPanel): string => `${tabBase}-aux-${tabPanel}`
  const move = (source: ThreadPanel, target?: ThreadPanel) => {
    if (!enabled || !target || target === source) return
    if (!update({ order: moveTool(layout.order, source, target) })) toast({ title: t('workbench.layoutFailed'), intent: 'danger' })
  }
  const position = visibleAuxOrder.indexOf(panel)
  const moves: MenuEntry[] = !activeIsPrimaryTab || !enabled ? [] : [
    { label: t('workbench.moveLeft'), disabled: position <= 0, onSelect: () => move(panel, visibleAuxOrder[position - 1]) },
    { label: t('workbench.moveRight'), disabled: position >= visibleAuxOrder.length - 1, onSelect: () => move(panel, visibleAuxOrder[position + 1]) }
  ]
  const extra: MenuEntry[] = moves.length || layoutActions.length ? [{ type: 'separator' }, ...moves, ...layoutActions] : []
  const onTabKeyDown = (event: KeyboardEvent<HTMLElement>, currentPanel: ThreadPanel) => {
    const index = visibleAuxTabs.findIndex(item => item.panel === currentPanel)
    if (index < 0) return
    let nextIndex = -1
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % visibleAuxTabs.length
    else if (event.key === 'ArrowLeft') nextIndex = (index + visibleAuxTabs.length - 1) % visibleAuxTabs.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = visibleAuxTabs.length - 1
    if (nextIndex < 0) return
    event.preventDefault()
    const next = visibleAuxTabs[nextIndex].panel
    setPanel(next)
    document.getElementById(tabId(next))?.focus()
  }
  const planDone = latestPlan ? latestPlan.steps.filter(step => step.status === 'completed').length : 0
  const planBadge = latestPlan ? `${planDone}/${latestPlan.steps.length}` : undefined
  const requestsBadge = pendingRequestCount > 0 ? String(pendingRequestCount) : undefined
  // OXE-559: a tab that does not fit whole leaves the strip for the panel menu, never cut mid-word.
  const { listRef, overflow } = useAuxTabOverflow(visibleAuxOrder, panel, `${planBadge ?? ''}|${requestsBadge ?? ''}`)
  const tabLabel = (key: typeof AUX_TABS[number]['key']): string => t(`workbench.tabs.${key}`)
  const menuOptions = [...visibleAuxTabs.filter(tab => overflow.includes(tab.panel)).map(tab => ({ value: tab.panel, label: tabLabel(tab.key) })),
    ...radioOptions.filter(option => !overflow.includes(option.value as ThreadPanel))]
  return <aside className="thread-review-panel" aria-label={t('workbench.label')}>
    <header className="thread-review-heading">
      <div ref={listRef} className="thread-aux-tabs" role="tablist" data-ui="aux-tabs" aria-label={t('workbench.tabs.label')}>
        {visibleAuxTabs.map((tab, index) => {
          const selected = panel === tab.panel
          const count = tab.panel === 'plan' ? planBadge : tab.panel === 'requests' ? requestsBadge : undefined
          const hidden = overflow.includes(tab.panel)
          // The counter is said apart from the name ("Plan, 3 of 4"), and read apart in the text ("Plan 3/4").
          const spoken = tab.panel === 'plan' && latestPlan ? t('workbench.tabs.planCount', { name: tabLabel(tab.key), done: planDone, total: latestPlan.steps.length })
            : tab.panel === 'requests' && pendingRequestCount > 0 ? t('workbench.tabs.requestsCount', { name: tabLabel(tab.key), count: pendingRequestCount }) : undefined
          return <Button
            key={tab.panel}
            id={tabId(tab.panel)}
            variant="ghost"
            size="sm"
            role="tab"
            className="thread-aux-tab"
            aria-selected={selected}
            tabIndex={!hidden && (selected || (!activeIsPrimaryTab && index === 0)) ? 0 : -1}
            aria-label={spoken}
            aria-hidden={hidden || undefined}
            data-overflow={hidden || undefined}
            data-panel={tab.panel}
            draggable={enabled}
            data-drop-target={drop === tab.panel || undefined}
            onDragStart={event => {
              dragging.current = tab.panel
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('application/x-oxe-aux-tab', tab.panel)
              event.stopPropagation()
            }}
            onDragOver={event => {
              if (!dragging.current) return
              event.preventDefault()
              setDrop(tab.panel)
            }}
            onDrop={event => {
              if (!dragging.current) return
              event.preventDefault()
              event.stopPropagation()
              move(dragging.current, tab.panel)
              dragging.current = null
              setDrop(null)
            }}
            onDragEnd={() => { dragging.current = null; setDrop(null) }}
            onClick={() => { if (!selected) setPanel(tab.panel) }}
            onKeyDown={event => onTabKeyDown(event, tab.panel)}
          >
            <span>{tabLabel(tab.key)}</span>
            {count && <>{' '}<span className="thread-aux-tab-count">{count}</span></>}
          </Button>
        })}
      </div>
      <div className="thread-aux-actions">
        <div className="thread-review-menu"><Menu label={t('workbench.panels')} items={[{ type: 'radio', value: panel, onValueChange: value => setPanel(value as ThreadPanel), options: menuOptions }, ...extra]}
          trigger={<Button variant="ghost" size="sm" aria-label={t('workbench.select', { panel: currentLabel })}><ListTree size={14} aria-hidden="true" />{!activeIsPrimaryTab && <span className="thread-review-menu-label">{currentLabel}</span>}{overflow.length > 0 && activeIsPrimaryTab && <span className="thread-aux-tab-count" aria-hidden="true">+{overflow.length}</span>}<ChevronDown size={12} aria-hidden="true" /></Button>} /></div>
        {onMinimize && <IconButton size="sm" label={t('workbench.minimizeTerminal')} title={t('workbench.minimizeTerminal')} icon={<Minus size={14} aria-hidden="true" />} onClick={onMinimize} />}
        {onToggleMaximized && <IconButton size="sm" label={maximized ? t('workbench.restore') : t('workbench.maximize')} aria-pressed={maximized} title={maximized ? t('workbench.restoreTitle') : t('workbench.maximizeTitle')} icon={maximized ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />} onClick={onToggleMaximized} />}
        <IconButton size="sm" label={t('workbench.close')} title={t('common.close')} icon={<X size={14} aria-hidden="true" />} onClick={onClose} />
      </div>
    </header>
    {panel === 'changes' && (!standalonePlaces || turnId) && <CollisionChips key={id} threadId={id} compact />}
    {panel === 'session' ? <div className="thread-review-body thread-tool-surface"><ThreadSessionPanel snapshot={snapshot} workspace={workspace} running={snapshot.thread.status === 'running' || snapshot.thread.status === 'approval'} onOpenPanel={setPanel} onCompact={onCompact} /></div>
      : panel === 'plan' ? <div className="thread-review-body thread-aux-body" role="tabpanel" aria-labelledby={tabId('plan')}>{latestPlan ? <ThreadPlan event={latestPlan} /> : <EmptyState compact title={t('workbench.tabs.noPlan')} />}</div>
      : panel === 'requests' ? <div className="thread-review-body thread-aux-body thread-aux-requests" role="tabpanel" aria-labelledby={tabId('requests')}>{requests.length ? requests.map(req => <ThreadRequestCard key={JSON.stringify([id, req.generation, req.id])} request={req} agent={snapshot.thread.provider} conversationId={id} disabled={req.state !== 'pending'} onRespond={async response => { await respondToThreadRequest(id, req, response) }} />) : <EmptyState compact title={t('workbench.tabs.noRequests')} />}</div>
      : panel === 'changes' && (turnId || conversationReview) ? <div className="thread-review-body thread-tool-surface" role="tabpanel" aria-labelledby={tabId('changes')}>
        <ThreadTurnReview key={turnId} snapshot={snapshot} turnId={turnId} conversationReview={conversationReview}
          onShowAll={() => setPanel('changes')} onComment={text => onSendToConversation?.(text)} />
      </div>
      : panel === 'changes' && standalonePlaces ? <div className="thread-review-body thread-tool-surface" role="tabpanel" aria-labelledby={tabId('changes')}><Suspense fallback={<LoadingState label={t('workbench.loadingChanges')} />}><PlacesChanges reviewThread={snapshot.thread} threadId={id} workspaceId={snapshot.thread.workspaceId} onSend={onSendToConversation} /></Suspense></div>
      : panel === 'changes' ? <div className="thread-review-body thread-tool-surface" role="tabpanel" aria-labelledby={tabId('changes')}><Suspense fallback={<LoadingState label={t('workbench.loadingChanges')} />}><ChangesPanel
          onExpand={maximized ? undefined : onToggleMaximized}
          prDraft={() => threadCommitDraft(snapshot)}
          gitPanel={<Suspense fallback={<LoadingState label={t('workbench.loadingGit')} />}><GitControlPanel workspaceId={snapshot.thread.workspaceId} rootPath={root} onOpenFile={openSearchFile} draft={() => threadCommitDraft(snapshot)} /></Suspense>}
          workspaceId={snapshot.thread.workspaceId} rootPath={root} threadId={snapshot.thread.id} currentProvider={snapshot.thread.provider} onSendComments={onSendToConversation ? async text => (await onSendToConversation(text)) !== false : undefined} /></Suspense></div>
      : panel === 'git' ? <div className="thread-review-body thread-tool-surface"><Suspense fallback={<LoadingState label={t('workbench.loadingGit')} />}><GitControlPanel workspaceId={snapshot.thread.workspaceId} rootPath={root} onOpenFile={openSearchFile} draft={() => threadCommitDraft(snapshot)} /></Suspense></div>
      : panel === 'files' ? <div className="thread-review-body thread-tool-surface">{scopedWorkspace ? <Suspense fallback={<LoadingState label={t('workbench.loadingFiles')} />}><EditorPane key={previewOwner} draftOwner={id} conversationTitle={snapshot.thread.title} onReturnToChat={onClose} workspaceId={snapshot.thread.workspaceId} rootPath={root} /></Suspense> : unavailable}</div>
      : panel === 'search' ? <div className="thread-review-body thread-tool-surface">{scopedWorkspace ? <Suspense fallback={<LoadingState label={t('workbench.loadingSearch')} />}><SearchPanel workspace={scopedWorkspace} onOpenFile={openSearchFile} /></Suspense> : unavailable}</div>
      : panel === 'background' ? <div className="thread-review-body thread-tool-surface thread-background-surface">{subagents.length > 0 && <section aria-label={t('workbench.nativeActivity')}><ThreadBackgroundTaskList events={subagents} stopThreadId={stopThreadId} /></section>}<Suspense fallback={<LoadingState label={t('workbench.loadingBackground')} />}><BackgroundJobsPanel conversation={snapshot} workspaceId={snapshot.thread.workspaceId} inConversation quietWhenEmpty={subagents.length > 0} /></Suspense></div>
      : panel === 'preview' ? null
      : panel === 'network' ? <div className="thread-review-body thread-tool-surface"><Suspense fallback={<LoadingState label={t('workbench.loadingNetwork')} />}><ThreadNetworkPanel threadId={id} workspaceId={snapshot.thread.workspaceId} /></Suspense></div>
      : panel === 'android' ? <div className="thread-review-body thread-tool-surface"><Suspense fallback={<LoadingState label={t('workbench.loadingAndroid')} />}><AndroidPanel /></Suspense></div>
      : panel === 'queries' ? <div className="thread-review-body thread-tool-surface"><Suspense fallback={null}><ActivityPanel active scope="database" /></Suspense></div>
      : panel === 'containers' ? <div className="thread-review-body thread-tool-surface"><Suspense fallback={null}><ContainersPanel /></Suspense></div>
      : <div className="thread-review-body thread-tool-surface thread-terminal-surface" role="tabpanel" aria-labelledby={tabId('terminal')}><Suspense fallback={<LoadingState label={t('workbench.loadingTerminal')} />}><ThreadProjectTerminal key={id} thread={snapshot.thread} /></Suspense></div>}
    {(panel === 'preview' || retainPreview) && <div key={previewOwner} className="thread-review-body thread-tool-surface" role="tabpanel" aria-labelledby={tabId('preview')}
      hidden={panel !== 'preview'} data-preview-background="" style={panel === 'preview' ? undefined : { display: 'none' }}>
      {scopedWorkspace ? <Suspense fallback={<LoadingState label={t('workbench.loadingPreview')} />}>
        <WebPreviewPanel workspace={scopedWorkspace} threadId={id}
          threadAgent={snapshot.thread.provider && threadAgentName(snapshot.thread.provider)} embedded onClose={onClose} onRunCommand={() => {}} onSendToAgent={onSendToConversation ? prompt => { void onSendToConversation(prompt) } : undefined} onOpenFile={openSearchFile} />
      </Suspense> : unavailable}
    </div>}
  </aside>
}
