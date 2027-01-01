import { respondToThreadRequest } from '../Threads/respondToThreadRequest'
import { useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type ReactElement } from 'react'
import { threadAgentName } from '../../../shared/threadProviders'
import type { ThreadRequest } from '../../../shared/types/thread'
import { ErrorBoundary } from '../common/ErrorBoundary'
import { i18n } from '../../i18n'
import { useKeybindings } from '../../keyboard/keybindings'
import { useThreadStore } from '../../store/thread.store'
import { usePendingView } from '../../app/viewSwitch'
import { useGitBranch } from '../../hooks/useGitBranch'
import { scopeBadgeLabel } from '../../utils/paneGitContext'
import { approvalsApi } from './approvalsApi'
import { handBackAll, OPEN_APPROVAL_QUEUE_EVENT, schedulePreload, startApprovals } from './approvalsBoot'
import type { ApprovalToast as ApprovalToastType } from './ApprovalToast'
import type { ImpactPreviewProps } from './ImpactPreview'
import { startOpenRequestListener, useOpenRequest } from './openRequest'

export { OPEN_APPROVAL_HISTORY_EVENT, OPEN_APPROVAL_QUEUE_EVENT } from './approvalsBoot'

interface OpenedThreadApproval {
  threadId: string
  workspaceId: string
  rootPath: string
  ownedWorktreeBranch: string | null
  request: ThreadRequest
  agent: string
  conversation: string
}

function collectSnapshots(
  snapshot: ReturnType<typeof useThreadStore.getState>['snapshot'],
  snapshotCache: ReturnType<typeof useThreadStore.getState>['snapshotCache']
): Map<string, NonNullable<typeof snapshot>> {
  const entries = new Map<string, NonNullable<typeof snapshot>>()
  for (const snap of Object.values(snapshotCache)) entries.set(snap.thread.id, snap)
  if (snapshot) entries.set(snapshot.thread.id, snapshot)
  return entries
}

function findPendingThreadApproval(
  requestId: string | null,
  threadId: string | null,
  snapshot: ReturnType<typeof useThreadStore.getState>['snapshot'],
  snapshotCache: ReturnType<typeof useThreadStore.getState>['snapshotCache']
): OpenedThreadApproval | null {
  if (!requestId) return null
  const entries = collectSnapshots(snapshot, snapshotCache)
  for (const snap of entries.values()) {
    if (threadId && snap.thread.id !== threadId) continue
    // A pending card can be outside the currently loaded page of timeline events.
    const pending = snap.pendingRequests?.find(item => item.id === requestId)
    const event = pending ? undefined : snap.events.find(item => item.type === 'request' && item.request.id === requestId)
    const request = pending ?? (event?.type === 'request' ? event.request : undefined)
    if (request?.state !== 'pending') continue
    return {
      threadId: snap.thread.id,
      workspaceId: snap.thread.workspaceId,
      rootPath: snap.thread.rootPath,
      ownedWorktreeBranch: snap.thread.ownedWorktree?.branch ?? null,
      request,
      agent: threadAgentName(snap.thread.provider),
      conversation: snap.thread.title || i18n.t('thread:notify.untitled')
    }
  }
  return null
}

function findBackgroundToastApproval(
  snapshot: ReturnType<typeof useThreadStore.getState>['snapshot'],
  snapshotCache: ReturnType<typeof useThreadStore.getState>['snapshotCache'],
  visibleThreadIds: Set<string>,
  dismissedIds: ReadonlySet<string>,
  openedRequestId: string | null
): OpenedThreadApproval | null {
  const entries = collectSnapshots(snapshot, snapshotCache)
  let best: OpenedThreadApproval | null = null
  for (const snap of entries.values()) {
    if (visibleThreadIds.has(snap.thread.id)) continue
    const agent = threadAgentName(snap.thread.provider)
    const conversation = snap.thread.title || i18n.t('thread:notify.untitled')
    for (const event of snap.events) {
      if (event.type !== 'request' || event.request.kind !== 'approval' || event.request.state !== 'pending') continue
      if (!event.request.impact) continue
      if (dismissedIds.has(event.request.id) || event.request.id === openedRequestId) continue
      if (!best || event.request.createdAt < best.request.createdAt) {
        best = {
          threadId: snap.thread.id,
          workspaceId: snap.thread.workspaceId,
          rootPath: snap.thread.rootPath,
          ownedWorktreeBranch: snap.thread.ownedWorktree?.branch ?? null,
          request: event.request,
          agent,
          conversation
        }
      }
    }
  }
  return best
}

/**
 * What stands in for the approval window when it crashed after mounting: every request it held, and every one that
 * arrives later, goes back to main's own dialog (`approvals.unavailable`, once each), and the person is told where to
 * answer. Never an answer, and never nothing (R4).
 */
function ApprovalsUnavailable(): ReactElement {
  useEffect(() => { handBackAll() }, [])
  return <p role="status" data-testid="approvals-unavailable" style={{ position: 'fixed', insetInline: 0, bottom: 0, margin: 0, padding: 'var(--space-2) var(--space-3)', background: 'var(--intent-warning-bg)', color: 'var(--tx-primary)', fontSize: 'var(--fs-sm)', zIndex: 'var(--layer-toast)' }}>
    {i18n.t('approvals.unavailableWindow')}
  </p>
}

export function ApprovalsHost(): ReactElement | null {
  const [Center, setCenter] = useState<ComponentType | null>(null)
  const [queueOpen, setQueueOpen] = useState(false)
  const [initialQueueSelection, setInitialQueueSelection] = useState<{ requestId: string; threadId: string | null } | null>(null)
  const [QueueModal, setQueueModal] = useState<ComponentType<{ onClose: () => void; initialSelectedId?: string | null; initialThreadId?: string | null }> | null>(null)
  const [PreviewModal, setPreviewModal] = useState<ComponentType<ImpactPreviewProps> | null>(null)
  const [ToastView, setToastView] = useState<ComponentType<ComponentProps<typeof ApprovalToastType>> | null>(null)
  const [dismissedToastIds, setDismissedToastIds] = useState<Set<string>>(() => new Set())

  const pendingView = usePendingView()
  const openedRequestId = useOpenRequest(state => state.requestId)
  const reviewImpact = useOpenRequest(state => state.reviewImpact)
  const openedThreadId = useOpenRequest(state => state.threadId)
  /** The opened request already sent to OxeChat (OXE-332): once per opening, not on every snapshot refresh. */
  const sentToThread = useRef<string | null>(null)
  const pendingApprovalSig = useThreadStore(state => {
    let sig = ''
    const seen = new Set<string>()
    const visit = (snap: typeof state.snapshot | undefined) => {
      if (!snap || seen.has(snap.thread.id)) return
      seen.add(snap.thread.id)
      for (const request of snap.pendingRequests ?? []) {
        if (request.kind === 'approval' && request.state === 'pending') sig += `pending:${snap.thread.id}:${request.id}:${request.generation}|`
      }
      for (const ev of snap.events) {
        if (ev.type === 'request' && ev.request.kind === 'approval' && ev.request.state === 'pending') {
          sig += `${snap.thread.id}:${ev.request.id}:${ev.request.generation}|`
        }
      }
    }
    visit(state.snapshot)
    for (const snap of Object.values(state.snapshotCache)) visit(snap)
    return sig
  })
  const selectedThreadId = useThreadStore(state => state.selectedId)
  const secondaryThreadId = useThreadStore(state => state.secondaryId)

  useEffect(() => {
    if (pendingView) {
      setQueueOpen(false)
      setInitialQueueSelection(null)
    }
  }, [pendingView])

  const visibleThreadIds = useMemo(() => {
    const ids = new Set<string>()
    if (selectedThreadId) ids.add(selectedThreadId)
    if (secondaryThreadId) ids.add(secondaryThreadId)
    return ids
  }, [selectedThreadId, secondaryThreadId])

  const openedTarget = useMemo(() => {
    if (!openedRequestId && !pendingApprovalSig) return null
    const { snapshot, snapshotCache } = useThreadStore.getState()
    return findPendingThreadApproval(openedRequestId, openedThreadId, snapshot, snapshotCache)
  }, [openedRequestId, openedThreadId, pendingApprovalSig])
  const needsImpactPreview = Boolean(openedTarget?.request.impact && (reviewImpact || !openedTarget.request.impact.reversible))
  // OXE-332: a request whose conversation is not cached loads it (select reads it); the request shows once it arrives.
  const hasOpenedTarget = Boolean(openedTarget)
  useEffect(() => {
    if (!openedRequestId) { sentToThread.current = null; return }
    if (!hasOpenedTarget && openedThreadId) void useThreadStore.getState().select(openedThreadId)
  }, [openedRequestId, openedThreadId, hasOpenedTarget])

  const toastTarget = useMemo(() => {
    if (!pendingApprovalSig) return null
    const { snapshot, snapshotCache } = useThreadStore.getState()
    return findBackgroundToastApproval(snapshot, snapshotCache, visibleThreadIds, dismissedToastIds, openedRequestId)
  }, [pendingApprovalSig, visibleThreadIds, dismissedToastIds, openedRequestId])
  const [approvalsQueueLength, setApprovalsQueueLength] = useState<number | null>(null)
  const hasToastTarget = Boolean(toastTarget)
  useEffect(() => {
    if (!hasToastTarget) return
    let alive = true
    let unsubscribe: (() => void) | undefined
    void Promise.all([import('./approvals.store'), import('./ApprovalToast')])
      .then(([mod, toastMod]) => {
        if (!alive) return
        setToastView(() => toastMod.ApprovalToast)
        setApprovalsQueueLength(mod.useApprovalsStore.getState().queue.length)
        unsubscribe = mod.useApprovalsStore.subscribe(state => {
          if (alive) setApprovalsQueueLength(state.queue.length)
        })
      })
      .catch(() => {
        if (alive) setApprovalsQueueLength(0)
      })
    return () => {
      alive = false
      unsubscribe?.()
    }
  }, [hasToastTarget])
  const queuedCount = useMemo(() => {
    if (!toastTarget || approvalsQueueLength === null) return 0
    const { snapshot, snapshotCache } = useThreadStore.getState()
    let pending = approvalsQueueLength
    for (const snap of collectSnapshots(snapshot, snapshotCache).values()) {
      for (const event of snap.events) {
        if (event.type === 'request' && event.request.kind === 'approval' && event.request.state === 'pending') pending += 1
      }
    }
    return Math.max(0, pending - 1)
  }, [toastTarget, approvalsQueueLength, pendingApprovalSig])
  const needsBranchLookup = Boolean(toastTarget && !toastTarget.ownedWorktreeBranch)
  const gitBranchStatus = useGitBranch(
    toastTarget?.workspaceId ?? '',
    needsBranchLookup ? (toastTarget?.rootPath ?? null) : null,
    needsBranchLookup
  )
  const toastPlace = useMemo(() => {
    if (!toastTarget) return undefined
    if (toastTarget.ownedWorktreeBranch) return toastTarget.ownedWorktreeBranch
    const folderName = toastTarget.rootPath.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() ?? toastTarget.rootPath
    if (!gitBranchStatus) return folderName
    return scopeBadgeLabel(gitBranchStatus, folderName) || folderName
  }, [toastTarget, gitBranchStatus])

  useKeybindings({
    'approvals.queue': () => window.dispatchEvent(new CustomEvent(OPEN_APPROVAL_QUEUE_EVENT))
  })
  useEffect(() => {
    const toggle = (): void => {
      setQueueOpen(open => {
        if (open) {
          setInitialQueueSelection(null)
          return false
        }
        const { requestId, threadId } = useOpenRequest.getState()
        setInitialQueueSelection(requestId ? { requestId, threadId } : null)
        if (requestId) useOpenRequest.getState().close()
        return true
      })
    }
    window.addEventListener(OPEN_APPROVAL_QUEUE_EVENT, toggle)
    return () => window.removeEventListener(OPEN_APPROVAL_QUEUE_EVENT, toggle)
  }, [])

  useEffect(() => {
    if (!queueOpen || QueueModal) return
    let alive = true
    void import('./ApprovalQueue')
      .then(mod => {
        if (alive) setQueueModal(() => mod.ApprovalQueueModal)
      })
      .catch(() => {})
    return () => { alive = false }
  }, [queueOpen, QueueModal])

  useEffect(() => {
    if (!needsImpactPreview || PreviewModal) return
    let alive = true
    void import('./ImpactPreview')
      .then(mod => {
        if (alive) setPreviewModal(() => mod.ImpactPreview)
      })
      .catch(() => {})
    return () => { alive = false }
  }, [needsImpactPreview, PreviewModal])

  useEffect(() => {
    if (!openedTarget) return
    // Only when it is not already the selected one: select re-reads the conversation, and the fresh snapshot would
    // rebuild openedTarget and run this again without end (OXE-332).
    if (useThreadStore.getState().selectedId !== openedTarget.threadId) void useThreadStore.getState().select(openedTarget.threadId)
    // Answered inline: the window goes to OxeChat on that conversation (App listens; src/app/openThread.ts).
    if (!needsImpactPreview && sentToThread.current !== openedTarget.request.id) {
      sentToThread.current = openedTarget.request.id
      window.dispatchEvent(new CustomEvent('oxe:open-thread', { detail: { threadId: openedTarget.threadId } }))
    }
    if (!needsImpactPreview) {
      const frame = requestAnimationFrame(() => {
        const deny = document.querySelector<HTMLElement>('.thread-request-approval .thread-request-decline')
        deny?.scrollIntoView?.({ block: 'nearest' })
        deny?.focus()
      })
      return () => cancelAnimationFrame(frame)
    }
    return undefined
  }, [openedTarget, needsImpactPreview])

  useEffect(() => {
    const stopOpen = startOpenRequestListener()
    const api = approvalsApi()
    if (!api) return stopOpen
    const stop = startApprovals({ api, onReady: module => setCenter(() => module.ApprovalCenter) })
    const cancelPreload = schedulePreload()
    return () => { stopOpen(); stop(); cancelPreload() }
  }, [])

  const showPreview = Boolean(needsImpactPreview && openedTarget && PreviewModal && !queueOpen)
  const showCenter = Boolean(Center && !queueOpen)
  const showToast = Boolean(toastTarget && ToastView && !queueOpen && !showPreview && approvalsQueueLength !== null)

  if (!showCenter && !(queueOpen && QueueModal) && !showPreview && !showToast) return null
  return <>
    {showCenter && Center ? <ErrorBoundary id="approvals" label={i18n.t('approvals.boundaryLabel')} fallback={<ApprovalsUnavailable />}><Center /></ErrorBoundary> : null}
    {queueOpen && QueueModal ? <QueueModal initialSelectedId={initialQueueSelection?.requestId} initialThreadId={initialQueueSelection?.threadId} onClose={() => { setQueueOpen(false); setInitialQueueSelection(null) }} /> : null}
    {showPreview && openedTarget && PreviewModal ? (
      <PreviewModal
        key={`${openedTarget.threadId}:${openedTarget.request.id}:${openedTarget.request.generation}`}
        request={openedTarget.request}
        agent={openedTarget.agent}
        conversation={openedTarget.conversation}
        onClose={() => useOpenRequest.getState().close()}
        onRespond={async response => {
          useOpenRequest.getState().close()
          if (window.oxe?.thread?.respondPending || window.oxe?.thread?.respond) {
            await respondToThreadRequest(openedTarget.threadId, openedTarget.request, response)
            await useThreadStore.getState().refresh(openedTarget.threadId)
          }
        }}
      />
    ) : null}
    {showToast && toastTarget && ToastView ? (
      <ToastView
        request={toastTarget.request}
        agent={toastTarget.agent}
        conversation={toastTarget.conversation}
        place={toastPlace}
        queued={queuedCount}
        onClose={() => setDismissedToastIds(prev => new Set(prev).add(toastTarget.request.id))}
        onOpenConversation={() => {
          setDismissedToastIds(prev => new Set(prev).add(toastTarget.request.id))
          void useThreadStore.getState().select(toastTarget.threadId)
        }}
        onSeeImpact={() => {
          setDismissedToastIds(prev => new Set(prev).add(toastTarget.request.id))
          if (toastTarget.request.impact && !toastTarget.request.impact.reversible) {
            useOpenRequest.getState().open(toastTarget.request.id, toastTarget.threadId)
          } else {
            void useThreadStore.getState().select(toastTarget.threadId)
          }
        }}
        onRespond={async response => {
          setDismissedToastIds(prev => new Set(prev).add(toastTarget.request.id))
          if (window.oxe?.thread?.respondPending || window.oxe?.thread?.respond) {
            await respondToThreadRequest(toastTarget.threadId, toastTarget.request, response)
            await useThreadStore.getState().refresh(toastTarget.threadId)
          }
        }}
      />
    ) : null}
  </>
}
