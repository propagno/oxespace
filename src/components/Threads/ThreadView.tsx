import { FactoryEntry } from '../Factory/FactoryEntry'
import { resumeConversation } from '../../app/resumeConversation'
import { useThreadFolds } from './useThreadFolds'
import { RequestNavigation, focusRequest } from './ThreadRequestSlot'
import { useSingleApprovalVisible } from './useInlineApproval'
import { Button, cx, ErrorState, Skeleton, Spinner, toast } from '../../ui'
import type { PreviewAttachment } from '../WebPreview/WebPreviewPanel'
import { attachmentFile } from '../WebPreview/previewAttachment'
import { composeMessageWithElements, type PreviewElementRef } from '../../../shared/types/design-mode'
import { composeMessageWithContext, type ComposerContextItem } from '../../../shared/types/composer-context'
import { composeMessageWithMcpResources, type McpResourceAttachment } from '../../../shared/types/mcp'
import { useMcpPickerStore } from '../../store/mcp-picker.store'
import { threadProductName, THREAD_PROVIDERS } from '../../../shared/threadProviders'
import skeletonStyles from '../Navigation/ModeViews.module.css'
import { useTranslation } from 'react-i18next'
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowDown, ArrowUp, MessageSquarePlus, TerminalSquare } from 'lucide-react'
import { blocksThreadInput } from '../../../shared/threadHistoryNotice'
import type { Workspace } from '../../../shared/types/workspace'
import type { ThreadEvent, ThreadTurn } from '../../../shared/types/thread'
import { taskNotification } from '../../../shared/native-session-text'
import { useGitBranch } from '../../hooks/useGitBranch'
import { StandaloneAgentEmptyState, ThreadEmptyState, threadStarters, type StandaloneAgentEmptyInfo } from './ThreadEmptyState'
import { SergipeModeStage } from '../Branding/SergipeModeStage'
import { useWorkspaceStore } from '../../store/workspace.store'
import { useOxeAgentsStore } from '../../store/oxe-agents.store'
import { EARLIER_EVENT_LIMIT, useThreadStore } from '../../store/thread.store'
import { validAttachment } from './composerRecovery'
import { useAgentStore } from '../../store/agent.store'
import { useThreadPrefs } from '../../store/thread-prefs.store'
import { useAccountStore, selectAccount } from '../../store/account.store'
import { accountContext, accountMessage } from './accountMessages'
import { threadAccountId } from './AccountRoutingCanvas'
import { PrStatusBar } from '../GitHub/PrStatusBar'
import { usePrArchiveOffer } from './usePrArchiveOffer'
import { ThreadLiveActivity } from './ThreadLiveActivity'
import { ThreadMcpReceipts } from './ThreadMcpReceipts'
import { threadQuickReplies } from './threadQuickReplies'
import { createThreadTimelineProjection, summarizeThreadEvents } from './threadTimelineModel'
import { errorText, humanizeError } from '../../utils/humanizeError'

// Stable empty values, so rows do not get a new prop on every render.
const NO_EVENTS: import('../../../shared/types/thread').ThreadEvent[] = []
const NO_REPLIES: ReturnType<typeof threadQuickReplies> = []
const NO_REQUESTS: import('../../../shared/types/thread').ThreadRequest[] = []
// A stable empty list: a fresh [] per store read makes zustand 5 re-render forever.
const NO_ATTACHMENTS: import('../../../shared/types/thread').ThreadAttachment[] = []
const NO_PREVIEW_ELEMENTS: PreviewElementRef[] = []
const NO_CONTEXT_ITEMS: ComposerContextItem[] = []
import { useThreadViewModeStore } from '../../store/thread-view-mode.store'
import { ThreadTimelineWindow } from './ThreadTimeline'
import { deriveThreadComposerState } from './threadComposerState'
import { hasDesktopCommand } from '../../../shared/threadDesktopCommands'
import { useUIStore } from '../../store/ui.store'
import { CONVERSATION_MIN_WIDTH, REVIEW_MIN_WIDTH, useThreadWorkbenchStore, type ThreadPanel } from '../../store/thread-workbench.store'
import { useOutgoingPrompt } from './useOutgoingPrompt'
import { authText } from './ThreadMessageRow'
import { ThreadHeader } from './ThreadHeader'
import { useOwnWorktreeFileCount } from './placesModel'
import { useThreadToolTabs } from './useThreadToolTabs'
import { useCompactFeedback } from './useCompactFeedback'
import type { NowLineAction } from './threadMoreActions'
import { useThreadShortcuts } from './useThreadShortcuts'
const ThreadSearchBar = lazyFrom(chunk(() => import('./ThreadSearchBar')), module => module.ThreadSearchBar)
import { ThreadAnnouncer } from './ThreadAnnouncer'
import { ThreadTimelineEntry } from './ThreadTimelineEntry'
import { requestThreadOpenInCode } from './threadMoreActions'
import './ThreadWorkbench.css'
import './ThreadView.css'
import { ThreadComposerForm, type ThreadComposerCommandsHandle } from './ThreadComposerForm'
import { ThreadHandoffBar } from './ThreadHandoffBar'
import { resolveHandoffConfiguration, useCustomAgents } from './useCustomAgents'
import { planOnlyTurn } from './ThreadPlanOnlyHint'
import { executePlanPrompt, hasActiveBackgroundWork, planExecution } from '../../../shared/threadPlanExecution'
import type { CustomAgentHandoff } from '../../../shared/types/custom-agents'
const ThreadSideChat = lazyFrom(chunk(() => import('./side/ThreadSideChat')), module => module.ThreadSideChat)
import { askSideChat, openSideChatWithDraft, showSideChat, toggleSideChat, useSideChatStore } from './side/sideChatStore'
import { ThreadDockQueue, ThreadDockRequests } from './ThreadDockRequests'
import { ThreadDockPlan } from './ThreadDockPlan'
import { ThreadDockChanges } from './ThreadDockChanges'
import { ThreadPromptNavigator } from './ThreadPromptNavigator'
import { ThreadTurnMinimap } from './ThreadTurnMinimap'
import type { ThreadTimelineItem } from './threadTimelineModel'
import { useThreadScrollAnchor } from './useThreadScrollAnchor'
import { isAccountUnavailable, threadError } from './threadError'
import { startLiveText } from './threadLiveText'
import { quoteMarkdown } from './threadComposerState'
import { ThreadContextMenu } from './ThreadContextMenu'
import { codexCommandPanel, NATIVE_SESSION_ID, loadDelegationPanel, loadResumeData, type ThreadPanelState } from './threadCommandPanels'

import { chunk, lazyFrom } from '../../lib/chunk'

export const THREAD_COMMAND_DIALOG_CHUNK = chunk(() => import('./ThreadCommandDialog'))
export const THREAD_REVIEW_HOST_CHUNK = chunk(() => import('./ThreadReviewHost'))
const ThreadCommandDialog = lazyFrom(THREAD_COMMAND_DIALOG_CHUNK, module => module.default)
const ThreadReviewHost = lazyFrom(THREAD_REVIEW_HOST_CHUNK, module => module.default)
// OXE-539: the confirmation before a code block reaches a terminal, in a chunk of its own.
const CodeBlockRunConfirm = lazyFrom(chunk(() => import('./CodeBlockRunConfirm')), module => module.default)
const DelegationCreateDialog = lazyFrom(chunk(() => import('../Delegation/DelegationCreateDialog')), module => module.DelegationCreateDialog)
import { createThreadFileCounter, threadWorkingRoot } from './threadChanges'
import { useThreadWorktreeFinishStore } from '../../store/thread-worktree-finish.store'
import type { CodeBlockRunRequest } from './codeBlockRun'
import { openCodeBlockInEditor, ThreadCodeBlockActionsContext, type ThreadCodeBlockActions } from './threadCodeBlockActions'
import { ThreadMediaGalleryProvider } from '../Media/ThreadMediaGalleryContext'
import { i18n } from '../../i18n'
import { formatClock } from '../../utils/formatTime'
import { openExternalLink } from '../../lib/externalLinks'

export type ThreadStandaloneAgent = StandaloneAgentEmptyInfo

/**
 * SCROLL-PERF-FIX: content-aware row height estimator for the timeline virtualizer.
 * Using a flat 132px estimate for every row caused 400-800px deltas whenever tall code/table
 * responses mounted during upward scroll. Estimating from event kind & text structure sharply
 * reduces height-compensation churn and scrollbar jump before real measurements settle.
 */
function estimateTimelineRowSize(row: ThreadTimelineItem): number {
  const ev = row.event
  if (ev.type === 'turn-fold' || ev.type === 'completed') return 44
  if (ev.type === 'tool' || ev.type === 'reasoning' || ev.type === 'activity-group') return 52
  if (ev.type === 'message') {
    if (ev.role === 'user') return Math.min(260, 68 + Math.ceil(ev.text.length / 72) * 22)
    const fences = (ev.text.match(/```/g)?.length ?? 0) / 2
    const tableLines = ev.text.split('\n').filter(line => line.startsWith('|')).length
    const lines = Math.max(2, Math.ceil(ev.text.length / 92))
    return Math.min(760, Math.round(76 + lines * 22 + fences * 150 + tableLines * 26))
  }
  return 132
}

export function ThreadView({ workspace, threadId, active = true, gridStream = false, cell, standaloneAgent, hideHeader = false, onActivate, onCloseCell, onNewThread, onAccounts, onDelegations }: { workspace?: Workspace; threadId?: string | null; active?: boolean; gridStream?: boolean; cell?: 'primary' | 'secondary'; standaloneAgent?: ThreadStandaloneAgent; hideHeader?: boolean; onActivate?: () => void; onCloseCell?: () => void; onNewThread?: (draft?: string) => void; onAccounts?: () => void; onDelegations?: () => void }) {
  const { t } = useTranslation('thread')
  const storeSelectedId = useThreadStore(state => state.selectedId)
  const snapshot = useThreadStore(state => {
    if (threadId === null) return null
    return threadId ? (state.selectedId === threadId ? state.snapshot : state.snapshotCache[threadId] ?? null) : state.snapshot
  })
  const isPersonalAgentThread = Boolean(standaloneAgent || snapshot?.thread.projectId.startsWith('oxeagent:'))
  const personalAgentMeta: ThreadStandaloneAgent | undefined = standaloneAgent ?? (
    snapshot?.thread.projectId.startsWith('oxeagent:')
      ? { name: snapshot.thread.projectId.slice('oxeagent:'.length) || t('sidebar.personalSpace'), provider: snapshot.thread.provider }
      : undefined
  )
  const selectedId = threadId === undefined ? storeSelectedId : threadId
  // While the next conversation loads (F7.2) the previous one is still on screen: what belongs to a conversation
  // (scroll position, review state, history feedback) follows the one shown, not the one selected.
  const shownId = snapshot?.thread.id ?? selectedId
  const threadFontSize = useThreadPrefs(state => state.fontSize)
  const foldCompletedTurns = useThreadPrefs(state => state.foldCompletedTurns)
  const workbench = useRef<HTMLDivElement>(null)
  const threadContainer = useRef<HTMLElement>(null)
  const [availableWidth, setAvailableWidth] = useState(0)
  const review = useThreadWorkbenchStore(state => shownId ? state.views[shownId] : undefined)
  // The panel sits beside the conversation, as OxeCode's do, whenever both keep their minimum width; only a workbench
  // too narrow for that gets the drawer over the conversation.
  const drawer = availableWidth > 0 && availableWidth < CONVERSATION_MIN_WIDTH + REVIEW_MIN_WIDTH
  const [error, setError] = useState(''), [pending, setPending] = useState(false)
  // What the person can't act on (a code from main), shown under Details; cleared with the error.
  const [errorDetail, setErrorDetail] = useState('')
  // Standalone views (including Agent Studio) have no grid to own the stream.
  useEffect(() => gridStream ? undefined : startLiveText(undefined, undefined, workbench.current?.closest('.thread-host')), [gridStream])
  const [commandPanel, setPanel] = useState<ThreadPanelState | null>(null)
  const panel = commandPanel?.codex && commandPanel.codex.owner !== shownId ? null : commandPanel
  const panelOpener = useRef<HTMLElement | null>(null)
  const [openControl, setOpenControl] = useState<'model' | 'effort' | 'permissions' | null>(null)
  const viewMode = useThreadViewModeStore(state => state.mode)
  const debug = viewMode === 'debug'
  const [finding, setFinding] = useState(false)
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null)
  const [delegationOpen, setDelegationOpen] = useState(false)
  const [runRequest, setRunRequest] = useState<CodeBlockRunRequest | null>(null)
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null)
  const [prOfThread, setPrOfThread] = useState<{ threadId: string; url: string | null } | null>(null)
  const textarea = useRef<HTMLTextAreaElement>(null), fileInput = useRef<HTMLInputElement>(null), actionInFlight = useRef(false)
  const commandsRef = useRef<ThreadComposerCommandsHandle | null>(null)
  // T40: its own PR closed or merged, the conversation offers to archive itself (src/components/Threads/usePrArchiveOffer.ts).
  const onPrStatus = usePrArchiveOffer(snapshot?.thread)
  const hasPullRequest = Boolean(snapshot && prOfThread?.threadId === snapshot.thread.id && prOfThread.url)
  const {
    timeline,
    content: timelineContent,
    following: timelineFollowing, pauseFollowing,
    updateTimelineViewport,
    timelineProps,
    showEnd,
    newMessages, newActivity,
    loadingEarlier,
    historyFeedback,
    scrollEnd,
    loadEarlier,
    reinitialize: reinitializeScroll
  } = useThreadScrollAnchor(snapshot, shownId, finding || Boolean(panel) || debug)
  // The branch of the checkout the conversation works in, which is a worktree once the provider moves into one.
  // Personal space agents live in ~/.oxespace/agents/<slug> (not a Git repo), so skip Git branch polling.
  const branch = useGitBranch(
    isPersonalAgentThread ? '' : (workspace?.id ?? ''),
    isPersonalAgentThread ? null : (snapshot ? threadWorkingRoot(snapshot.thread) : workspace?.rootPath ?? ''),
    !isPersonalAgentThread
  )
  const api = window.oxe?.thread
  useEffect(() => {
    const node = workbench.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setAvailableWidth(node.clientWidth))
    observer.observe(node)
    setAvailableWidth(node.clientWidth)
    return () => observer.disconnect()
  }, [])
  /** Header toggles: a second click closes the panel; `keepOpen` is for the menu radios. */
  const togglePanel = (panelId: ThreadPanel, keepOpen = false): void => {
    if (!snapshot) return
    const current = useThreadWorkbenchStore.getState().views[snapshot.thread.id]?.panel ?? null
    // The control that opens the panel gets focus back when it closes (HML FINDING M on #227, DESIGN on F14).
    if (current === null && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) panelOpener.current = document.activeElement
    useThreadWorkbenchStore.getState().setView(snapshot.thread.id, { panel: current === panelId && !keepOpen ? null : panelId })
  }
  /** Back to what opened the panel (the header toggle), or the composer when that is gone (a menu item, say). */
  const returnFocusFromPanel = (): void => {
    const opener = panelOpener.current
    panelOpener.current = null
    requestAnimationFrame(() => { if (opener?.isConnected) opener.focus(); else textarea.current?.focus() })
  }
  const [findFocusToken, setFindFocusToken] = useState(0)
  const openFind = useCallback((): void => {
    setFinding(true)
    setFindFocusToken(value => value + 1)
  }, [])
  const scrollToRow = useRef<((index: number) => void) | null>(null)
  const scrollTo = useCallback((index: number) => scrollToRow.current?.(index), [])
  const sideChatOpen = useSideChatStore(store => Boolean(shownId && store.shown[shownId]))
  const agentProfiles = useAgentStore(state => state.allProfiles)
  const availableSideProviders = useMemo(() => {
    const configured = THREAD_PROVIDERS.filter(provider => agentProfiles.some(profile => !profile.parentProvider && profile.provider === provider))
    return configured.length ? configured : [...THREAD_PROVIDERS]
  }, [agentProfiles])
  const handleToggleSideChat = (): void => { if (snapshot) toggleSideChat(snapshot.thread.id) }
  const handleSlashSideChat = (question?: string): void => {
    if (!snapshot) return
    if (question) void askSideChat(snapshot.thread.id, question)
    else showSideChat(snapshot.thread.id, true)
  }
  const handleAskInSideChat = (question?: string): void => {
    if (!snapshot) return
    openSideChatWithDraft(snapshot.thread.id, question)
  }
  useThreadShortcuts({ active, togglePanel, openControl: setOpenControl, onFind: openFind, onSideChat: handleToggleSideChat, runCommand: text => action(() => runCommand(text)) })
  const closeReview = () => { if (snapshot) useThreadWorkbenchStore.getState().setView(snapshot.thread.id, { panel: null }); if (useThreadWorkbenchStore.getState().maximizedId === snapshot?.thread.id) useThreadWorkbenchStore.getState().setMaximized(null); requestAnimationFrame(() => textarea.current?.focus()) }
  const reviewMaximized = useThreadWorkbenchStore(state => Boolean(snapshot) && state.maximizedId === snapshot?.thread.id) && Boolean(review?.panel) && !drawer
  // `extra.elements`: Web Preview element references rendered as structured removable chips in the composer (OXE-10).
  // `extra.images`: captures that come with plain text, attached like a pasted image.
  const appendToConversation = (prompt: string, extra?: { images?: PreviewAttachment[]; elements?: PreviewElementRef[] }) => {
    if (!snapshot) return
    if (prompt.trim()) {
      const current = useThreadStore.getState().drafts[snapshot.thread.id] ?? ''
      useThreadStore.getState().setDraft(snapshot.thread.id, current ? `${current}\n\n${prompt}` : prompt)
    }
    if (extra?.elements?.length) {
      const store = useThreadStore.getState()
      for (const element of extra.elements) store.addPreviewElement(snapshot.thread.id, element)
    }
    if (extra?.images?.length) void uploadFiles(extra.images.flatMap(image => attachmentFile(image) ?? []))
    if (drawer) closeReview()
    else requestAnimationFrame(() => textarea.current?.focus())
  }
  const activeAccountId = threadAccountId(snapshot?.thread)
  const accountProvider = snapshot?.thread.provider ?? 'claude'
  const accountWorkspaceId = snapshot?.thread.workspaceId ?? workspace?.id ?? ''
  const accountThreadId = snapshot?.thread?.id
  const context = useMemo(() => {
    const base = accountContext(
      accountProvider,
      accountWorkspaceId,
      accountThreadId !== undefined ? { id: accountThreadId, provider: accountProvider } : undefined
    )
    return activeAccountId ? { ...base, accountId: activeAccountId } : base
  }, [accountProvider, accountWorkspaceId, accountThreadId, activeAccountId])
  const accountSelector = useMemo(() => selectAccount(context), [context])
  const account = useAccountStore(accountSelector)
  useEffect(() => { if (context.workspaceId) void useAccountStore.getState().read(context) }, [context])
  useEffect(() => { void useAccountStore.getState().loadAccounts() }, [])
  const running = snapshot?.thread.status === 'running' || snapshot?.thread.status === 'approval'
  // One pass per events array instead of several scans per render.
  const events = snapshot?.events ?? NO_EVENTS
  const summary = useMemo(() => summarizeThreadEvents(events), [events])
  const pendingRequests = snapshot?.pendingRequests ?? (summary.pendingRequests.length ? summary.pendingRequests : NO_REQUESTS)
  useCompactFeedback(snapshot)
  // A stable key, so the timeline is not rebuilt on every render only because this array is new.
  const pendingRequestKey = pendingRequests.map(request => request.id).join('\n')
  const shownThreadId = snapshot?.thread.id
  const { expanded: expandedFolds, toggle: toggleFold } = useThreadFolds(shownThreadId)
  // Rebuilds only the turns a streamed delta changed (threadTimelineModel.ts).
  const [projectTimeline] = useState(createThreadTimelineProjection)
  const folds = viewMode === 'verbose' || debug || finding || !foldCompletedTurns ? null : expandedFolds
  const { turns, timelineRows } = useMemo(() => projectTimeline(events, viewMode, folds, pendingRequestKey, running),
    [projectTimeline, events, viewMode, folds, pendingRequestKey, running])
  const requestFocus = useRef(0)
  const jumpToRequest = useCallback((id: string | undefined) => {
    const root = timeline.current
    if (!root || !id) return
    const ticket = ++requestFocus.current
    pauseFollowing()
    if (focusRequest(id, root)) return
    const index = timelineRows.findIndex(row => row.event.type === 'request' && row.event.request.id === id)
    if (index < 0) return
    scrollTo(index)
    let tries = 0
    const focus = () => {
      if (requestFocus.current === ticket && timeline.current === root && !focusRequest(id, root) && ++tries < 30) requestAnimationFrame(focus)
    }
    requestAnimationFrame(focus)
  }, [pauseFollowing, scrollTo, timeline, timelineRows])
  useEffect(() => () => { requestFocus.current++ }, [shownThreadId])
  // Precompute effective turn durations (combining trailing continuation turns) once per structural change, not per 60fps text delta.
  const eventsRef = useRef(events)
  eventsRef.current = events
  const effectiveTurnById = useMemo(() => {
    const map = new Map<string, ThreadTurn>()
    const rawTurns = snapshot?.turns
    if (!rawTurns?.length) return map
    const currentEvents = eventsRef.current
    const userIds = new Set(currentEvents.flatMap(ev => ev.type === 'message' && ev.role === 'user' && !taskNotification(ev.text) ? [ev.id] : []))
    for (let index = 0; index < rawTurns.length; index++) {
      const base = rawTurns[index]
      let completedAt = base.completedAt
      let status = base.status
      for (let next = index + 1; next < rawTurns.length; next++) {
        if (userIds.has(rawTurns[next].id)) break
        if (rawTurns[next].completedAt !== undefined) completedAt = rawTurns[next].completedAt
        status = rawTurns[next].status
      }
      map.set(base.id, completedAt === base.completedAt && status === base.status ? base : { ...base, status, completedAt })
    }
    return map
  }, [snapshot?.turns, events.length, summary.lastPrompt?.id])
  const { begin: previewPrompt, mountAlias, visibleRows, pendingMessage } = useOutgoingPrompt(shownThreadId, timelineRows, pending)
  const { lastResult, lastMessage: lastConversationMessage, lastPrompt } = summary
  const idle = snapshot?.thread.status === 'idle'
  const quickReplies = useMemo(() => lastConversationMessage?.role === 'assistant' && idle && !summary.pendingRequests.length
    ? threadQuickReplies(lastConversationMessage.text) : NO_REPLIES, [lastConversationMessage, idle, summary])
  const cardShowsAuthFailure = lastResult?.type === 'completed' && (lastResult.failure?.code === 'authentication' || lastResult.errorCode === 'authentication')
  const authFailure = snapshot?.thread.status === 'failed' && (cardShowsAuthFailure || turns.at(-1)?.events.some(e => e.type === 'message' && e.role === 'assistant' && authText(e.text)))
  const legacyAuthFailure = authFailure && !cardShowsAuthFailure
  // The failure card owns a failed sign-in: with the account connected again it resends the last prompt, as the strip's Retry did.
  const resendPrompt = authFailure && cardShowsAuthFailure && account?.state === 'connected' && account.method === 'subscription' && lastPrompt?.type === 'message' ? lastPrompt : undefined
  // Only something to act on: a legacy failed sign-in (not already owned by the failure card), no account, a missing CLI
  // or another auth method. A check that merely could not confirm the account ('error'), or is still running, is not shown by default.
  const signInNeeded = Boolean(snapshot && (legacyAuthFailure || account && !['connected', 'error', 'checking', 'connecting'].includes(account.state) || account?.state === 'connected' && account.method !== 'subscription'))
  // While the card owns the current failed sign-in there is no strip, whatever the account's state (LOGIN A, OXE-388).
  const needsLogin = signInNeeded && !(cardShowsAuthFailure && !running)
  const degradedConnection = snapshot?.thread.connection?.state === 'degraded' ? snapshot.thread.connection : undefined
  const copyMessage = async (id: string, text: string) => {
    let copied = false
    try { copied = await window.oxe?.clipboard?.writeText(text) ?? false } catch { /* Browser clipboard remains available. */ }
    if (!copied) { try { await navigator.clipboard.writeText(text); copied = true } catch { /* Report the failed copy below. */ } }
    if (copied) setCopiedMessageId(id)
    else setError(t('view.copyFailed'))
  }
  const action = async (run: () => Promise<unknown>, onSettled?: (success: boolean) => void, received?: (events: ThreadEvent[]) => boolean): Promise<void> => {
    if (actionInFlight.current) return
    actionInFlight.current = true
    setPending(true); setError(''); setErrorDetail('')
    let success = false
    try {
      await run()
      const store = useThreadStore.getState()
      // A pushed snapshot may already contain the new prompt before send resolves.
      if (snapshot && !(store.snapshot?.thread.id === snapshot.thread.id && received?.(store.snapshot.events))) {
        await store.refresh(snapshot.thread.id)
      }
      success = true
    } catch (error) {
      if (String(error).includes('THREAD_AUTH_REQUIRED')) { await useAccountStore.getState().read(context); onAccounts?.(); setError(t('view.connectFirst')) }
      // T88: no agent found, or its account can't be read: say what to do, keep main's words under Details.
      else if (isAccountUnavailable(error)) { void useAccountStore.getState().read(context); setError(threadError(error)); setErrorDetail(errorText(error)) }
      else setError(threadError(error))
    } finally { onSettled?.(success); actionInFlight.current = false; setPending(false) }
  }
  // Stop is never held back by another action of this view. `action` runs one thing at a time and drops the rest:
  // while a message was still being accepted (a session resumed after the app closed takes its time) every Stop was
  // dropped without a word, or disabled, and the turn went on.
  const stopKey = running && snapshot ? JSON.stringify([snapshot.thread.id, snapshot.thread.generation, snapshot.turns?.at(-1)?.id]) : null
  const stopInFlight = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [stopping, setStopping] = useState(false)
  useLayoutEffect(() => () => {
    if (stopInFlight.current === null) return
    clearTimeout(stopInFlight.current)
    stopInFlight.current = null
    setStopping(false)
  }, [stopKey])
  const stopTurn = (): void => {
    if (!snapshot || !running || stopInFlight.current !== null) return
    const interrupt = api?.interrupt
    if (!interrupt) { setError(t('live.stopUnavailable')); return }
    const id = snapshot.thread.id
    setError(''); setErrorDetail(''); setStopping(true)
    // A late response must not clear a newer turn's spinner or surface its error there.
    const failed = (error: string) => {
      if (stopInFlight.current !== timer) return
      clearTimeout(timer)
      stopInFlight.current = null
      setStopping(false)
      setError(error)
    }
    const timer = setTimeout(() => failed(t('live.stopTimeout')), 10_000)
    stopInFlight.current = timer
    void interrupt(id).then(() => {
      if (stopInFlight.current !== timer) return
      // An acknowledgement can precede the terminal event. Keep this turn locked until status changes.
      void useThreadStore.getState().refresh(id)
    }, cause => failed(threadError(cause)))
  }
  const runCommand = async (text: string) => {
    if (!snapshot || !api?.command) throw Error(t('view.restartForCommands'))
    const id = snapshot.thread.id
    if (text.trim() === '/usage') {
      useUIStore.getState().openUsage()
      if (useThreadStore.getState().drafts[id] === text) useThreadStore.getState().setDraft(id, '')
      return
    }
    const ending = /^\/(archive|delete)$/i.exec(text.trim())
    if (ending && snapshot.thread.ownedWorktree) {
      useThreadWorktreeFinishStore.getState().ask(id, ending[1].toLowerCase() as 'archive' | 'delete')
      if (useThreadStore.getState().drafts[id] === text) useThreadStore.getState().setDraft(id, '')
      return
    }
    const resume = /^\/resume\s+(.+)$/i.exec(text.trim())
    if (resume) {
      useThreadStore.getState().adopt(await resumeConversation(api, id, resume[1].trim()))
      setPanel(null)
      if (useThreadStore.getState().drafts[id] === text) useThreadStore.getState().setDraft(id, '')
      return
    }
    const response = await api.command(id, text)
    const result: ThreadPanelState = snapshot.thread.provider === 'codex' ? await codexCommandPanel(api.command, id, text, response, panel) : response
    if (result.kind === 'navigate') {
      if (result.threadId) useThreadStore.getState().adopt(await api.read(result.threadId))
      else await useThreadStore.getState().load()
      setPanel(null)
    } else if (result.surface === 'model' || result.surface === 'effort' || result.surface === 'permissions') setOpenControl(result.surface)
    else if (result.surface === 'accounts') onAccounts?.()
    else if (result.surface === 'usage') useUIStore.getState().openUsage()
    else if (result.surface === 'settings') useUIStore.setState({ isSettingsOpen: true, settingsInitialPage: result.settingsPage })
    else if (result.surface === 'commands') { commandsRef.current?.show(); return }
    else if (result.surface === 'changes') { togglePanel('changes', true); return }
    else if (result.surface === 'background') { togglePanel('background', true); return }
    else if (result.surface === 'sessions') setPanel({ ...result, title: t('commandDialog.resume'), resume: await loadResumeData(snapshot.thread) })
    else if (result.surface === 'delegations') setPanel(await loadDelegationPanel(snapshot.thread, result))
    else if (result.codex && panel) setPanel(current => current === panel ? result : current)
    else if (result.kind === 'panel' || result.kind === 'confirm') setPanel(result)
    if (useThreadStore.getState().drafts[id] === text) useThreadStore.getState().setDraft(id, '')
    await useThreadStore.getState().refresh(id)
  }
  const uploadFiles = async (files: File[]) => {
    if (!snapshot || !api?.attach || !files.length) return
    const id = snapshot.thread.id
    await action(async () => {
      const existingCount = (useThreadStore.getState().attachments[id] ?? NO_ATTACHMENTS).length
      for (const file of files.slice(0, Math.max(0, 8 - existingCount))) {
        if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) throw Error(t('view.unsupportedImage', { name: file.name }))
        const attachment: unknown = await api.attach!(id, { name: file.name, mimeType: file.type as import('../../../shared/types/thread').ThreadAttachment['mimeType'], data: await file.arrayBuffer() })
        // OXE-535: an answer without an attachment is a failed attach, said by the composer; the draft stays.
        if (!validAttachment(attachment)) throw Error(t('view.attachFailed'))
        useThreadStore.getState().addAttachment(id, attachment)
      }
    })
  }
  const removeAttachment = async (attachmentId: string) => {
    if (!snapshot || !api?.removeAttachment) return
    const id = snapshot.thread.id
    await action(async () => { await api.removeAttachment!(id, attachmentId); useThreadStore.getState().removeAttachment(id, attachmentId) })
  }
  const attachPreviewElementImages = async (id: string, elements: readonly PreviewElementRef[], existingCount: number): Promise<string[]> => {
    if (!api?.attach) return []
    const files = elements.flatMap(element => (element.image ? attachmentFile(element.image) ?? [] : []))
    if (!files.length) return []
    const ids: string[] = []
    for (const file of files.slice(0, Math.max(0, 8 - existingCount))) {
      if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) continue
      const uploaded = await api.attach(id, {
        name: file.name,
        mimeType: file.type as import('../../../shared/types/thread').ThreadAttachment['mimeType'],
        data: await file.arrayBuffer()
      })
      if (validAttachment(uploaded)) ids.push(uploaded.id)
    }
    return ids
  }
  const send = (mode: 'queue' | 'steer' = 'queue') => {
    if (!snapshot || pending || actionInFlight.current) return
    const id = snapshot.thread.id
    const storeState = useThreadStore.getState()
    const draft = storeState.drafts[id] ?? ''
    const attachments = storeState.attachments[id] ?? NO_ATTACHMENTS
    const previewElements = storeState.previewElements[id] ?? NO_PREVIEW_ELEMENTS
    const contextItems = storeState.contextItems[id] ?? NO_CONTEXT_ITEMS
    const mcpResources: readonly McpResourceAttachment[] = useMcpPickerStore.getState().mcpResourcesByThread[id] ?? []
    if (!draft.trim() && !attachments.length && !previewElements.length && !contextItems.length && !mcpResources.length) return
    const command = draft.trim().match(/^\/([\w:-]+)/)?.[1]
    if (commandsRef.current?.executeLocal(draft)) return
    if (command && hasDesktopCommand(snapshot.thread.provider, command) && api?.command) { void action(() => runCommand(draft)); return }
    if (snapshot.thread.cliActive) { setError(t('view.cliOwns')); return }
    const text = draft
    const keptElements = previewElements
    const keptContext = contextItems
    const keptResources = mcpResources
    const attachmentIds = attachments.map(value => value.id)
    const composed = composeMessageWithMcpResources(composeMessageWithContext(composeMessageWithElements(text, keptElements), keptContext), keptResources)
    const message = composed || t('view.inspectImage')
    // The person's authority is for what they typed, alone: not a selected element's text, not attached context, not the image note.
    const typed = Boolean(text.trim()) && message === text
    const deliver = mode === 'steer' ? (typed && api!.steerTyped) || api!.steer! : (typed && api!.sendTyped) || api!.send
    const dispatchSend = (): Promise<unknown> => {
      const hasElementImages = keptElements.some(element => Boolean(element.image)) && Boolean(api?.attach)
      if (!hasElementImages) {
        return deliver(id, message, attachmentIds)
      }
      return (async () => {
        const elementAttachmentIds = await attachPreviewElementImages(id, keptElements, attachments.length)
        const allIds = [...attachmentIds, ...elementAttachmentIds]
        await deliver(id, message, allIds)
      })()
    }
    // A local submission resumes following immediately. A later acknowledgement
    // must not pull the reader back down if they have already scrolled up again.
    if (!timelineFollowing.current) scrollEnd()
    if (/^\s*\//.test(text)) {
      void action(async () => {
        await dispatchSend()
        if (useThreadStore.getState().drafts[id] === text) useThreadStore.getState().setDraft(id, '')
        useThreadStore.getState().clearAttachments(id)
        useThreadStore.getState().clearPreviewElements(id)
        useThreadStore.getState().clearContextItems(id)
        useMcpPickerStore.getState().clearMcpResources(id)
      })
      return
    }
    // A running turn already has its own queue/steering UI.
    const outgoing = running ? undefined : previewPrompt(id, message, attachments, snapshot.events)
    if (draft) storeState.setDraft(id, '')
    if (attachments.length) storeState.clearAttachments(id)
    if (keptElements.length) storeState.clearPreviewElements(id)
    if (keptContext.length) storeState.clearContextItems(id)
    if (keptResources.length) useMcpPickerStore.getState().clearMcpResources(id)
    void action(dispatchSend, sent => {
      if (!sent) {
        const store = useThreadStore.getState()
        if (!store.drafts[id]) store.setDraft(id, text)
        for (const attachment of attachments) store.addAttachment(id, attachment)
        for (const element of keptElements) store.addPreviewElement(id, element)
        for (const item of keptContext) store.addContextItem(id, item)
        for (const resource of keptResources) useMcpPickerStore.getState().addMcpResource(id, resource)
      }
      if (!sent) outgoing?.discard()
    }, outgoing?.received)
  }
  const composerState = useMemo(() => deriveThreadComposerState(snapshot?.thread, pending), [snapshot?.thread, pending])
  const returnFromCli = async () => {
    if (!snapshot) return
    if (api?.recover) await api.recover(snapshot.thread.id)
    await useThreadStore.getState().refresh(snapshot.thread.id)
    await useAccountStore.getState().read(context)
    reinitializeScroll()
  }
  const handleNowAction = (act: NowLineAction): void => {
    // The pull request opens on its provider's site, as the PR bar's own Open does (the Pull request tab left in 1.5.2).
    if (act === 'open-pr' && hasPullRequest && prOfThread?.url) void openExternalLink(prOfThread.url, { source: 'github' })
  }
  // The desktop badge uses the conversation's existing file evidence. Opening a chat
  // must not materialize a worktree diff. Places-only clients lack the Git summary API.
  const ownWorktreePath = typeof window.oxe?.git?.getDiffSummary === 'function' ? undefined : snapshot?.thread.ownedWorktree?.path
  const worktreeFiles = useOwnWorktreeFileCount(snapshot?.thread.id, ownWorktreePath)
  const threadRootPath = snapshot?.thread.rootPath
  const threadWorkingRootPath = snapshot ? threadWorkingRoot(snapshot.thread) : undefined
  const changeRoots = useMemo(
    () => (threadWorkingRootPath && threadRootPath ? [threadWorkingRootPath, threadRootPath] : []),
    [threadWorkingRootPath, threadRootPath]
  )
  const [countFiles] = useState(createThreadFileCounter)
  const turnFiles = useMemo(
    () => (ownWorktreePath ? 0 : countFiles(events, changeRoots)),
    [ownWorktreePath, countFiles, events, changeRoots]
  )
  const changesCount = ownWorktreePath ? worktreeFiles ?? 0 : turnFiles
  // The tool tabs main lists (read again on every push) open from Mais painéis: the conversation has no tab row (A27).
  const toolTabs = useThreadToolTabs(snapshot?.thread.id)
  const toolPanels = useMemo(() => toolTabs.flatMap(entry => entry.tab === 'queries' || entry.tab === 'containers' ? [entry.tab] : []), [toolTabs])
  // The panel width follows the conversation shown in the active cell (one width per conversation, OXC-4).
  useEffect(() => { if (active && shownId) useThreadWorkbenchStore.getState().focus(shownId) }, [active, shownId])
  const jumpToDockRequest = useRef<((request: (typeof pendingRequests)[number]) => void) | null>(null)
  const orphanPendingRequests = useMemo(
    () => (snapshot ? pendingRequests.filter(req => !snapshot.events.some(ev => ev.type === 'request' && ev.request.id === req.id && ev.request.generation === req.generation && ev.request.state === 'pending')) : NO_REQUESTS),
    [snapshot, pendingRequests]
  )
  const compactRequests = pendingRequests.length - orphanPendingRequests.length > 3
  const actionsThreadId = snapshot?.thread.id ?? null
  const singleApprovalVisible = useSingleApprovalVisible(shownThreadId, pendingRequests, orphanPendingRequests, jumpToRequest)
  const actionsWorkspaceId = snapshot?.thread.workspaceId ?? null
  const actionsWorkingRoot = snapshot ? threadWorkingRoot(snapshot.thread) : null
  const customAgents = useCustomAgents(isPersonalAgentThread ? undefined : (actionsWorkingRoot ?? undefined))
  const desiredConfig = snapshot ? (snapshot.thread.pendingConfiguration ?? snapshot.thread) : null
  const desiredCustomAgentId = desiredConfig?.customAgentId ?? null
  const desiredMode = desiredConfig?.mode
  const desiredAccess = desiredConfig?.access
  const activeCustomAgent = useMemo(
    () => (desiredCustomAgentId ? customAgents.find(agent => agent.id === desiredCustomAgentId) ?? null : null),
    [customAgents, desiredCustomAgentId]
  )
  const handoffBar = useMemo(() => {
    if (!snapshot || running || hasActiveBackgroundWork(snapshot) || pendingRequests.length > 0 || pendingMessage) return null
    if (lastResult?.type !== 'completed' || lastResult.status !== 'completed') return null
    const latestTurn = turns.at(-1)
    const latestTurnId = latestTurn?.id
    const latestTurnEvents = latestTurn?.events ?? NO_EVENTS
    if (activeCustomAgent && activeCustomAgent.handoffs.length > 0) {
      return { sourceLabel: activeCustomAgent.name, handoffs: activeCustomAgent.handoffs }
    }
    if (desiredMode === 'plan' && (desiredAccess ?? 'read-only') !== 'read-only') {
      // A mode change applies to the next prompt. Do not offer a fallback for a refused turn.
      if (snapshot.turns?.length || typeof api?.executePlan === 'function') {
        if (!latestTurnId || !planExecution(snapshot, latestTurnId).available) return null
      }
      const runPlanShown = Boolean(
        typeof api?.executePlan === 'function'
        && (latestTurnEvents.some(event => event.type === 'plan' && event.steps.length > 0) || !snapshot.events.some(event => event.type === 'plan' && event.steps.length > 0))
      )
      const planOnlyShown = Boolean(latestTurnId && planOnlyTurn(snapshot, latestTurnId))
      if (!runPlanShown && !planOnlyShown) {
        return {
          sourceLabel: t('config.plan'),
          handoffs: [{ label: t('handoffs.implementPlan'), mode: 'agent' as const, prompt: executePlanPrompt(i18n.language), send: false }]
        }
      }
    }
    return null
  }, [snapshot, running, pendingRequests.length, pendingMessage, lastResult, turns, activeCustomAgent, desiredMode, desiredAccess, api?.executePlan, t])
  const [handoffBusy, setHandoffBusy] = useState(false)
  const handleHandoff = async (handoff: CustomAgentHandoff): Promise<void> => {
    if (!snapshot || handoffBusy) return
    setHandoffBusy(true)
    setError(''); setErrorDetail('')
    try {
      const id = snapshot.thread.id
      const patch = resolveHandoffConfiguration(handoff, customAgents, desiredConfig)
      if (api?.configure) {
        const next = await api.configure(id, patch, snapshot.thread.configurationRevision ?? 0)
        useThreadStore.getState().updateSnapshot(next)
      }
      const prompt = handoff.prompt?.trim() ?? ''
      if (prompt) {
        if (handoff.send === true && api?.send) {
          await api.send(id, prompt, [])
          await useThreadStore.getState().refresh(id)
          requestAnimationFrame(scrollEnd)
        } else {
          useThreadStore.getState().setDraft(id, handoff.prompt ?? prompt)
          requestAnimationFrame(() => textarea.current?.focus())
        }
      } else {
        requestAnimationFrame(() => textarea.current?.focus())
      }
    } catch (cause) {
      setError(humanizeError(cause, t('config.applyFailed')))
    } finally {
      setHandoffBusy(false)
    }
  }
  const codeBlockActions = useMemo<ThreadCodeBlockActions | null>(() => {
    if (!actionsThreadId || !actionsWorkspaceId || !actionsWorkingRoot) return null
    return {
      // OXE-539: nothing reaches a terminal from here; the confirmation shows the command, its risk and the terminal first.
      onRunInTerminal: ({ command }) => {
        const trimmed = command.trim()
        if (!trimmed || !window.oxe?.terminal?.start || !window.oxe?.terminal?.write) return
        setRunRequest({ threadId: actionsThreadId, workspaceId: actionsWorkspaceId, workingRoot: actionsWorkingRoot, command: trimmed })
      },
      onOpenInEditor: async ({ code, language, filename }) => {
        await openCodeBlockInEditor({
          threadId: actionsThreadId,
          workspaceId: actionsWorkspaceId,
          rootPath: actionsWorkingRoot,
          code,
          language,
          filename
        })
      }
    }
  }, [actionsThreadId, actionsWorkspaceId, actionsWorkingRoot])
  const handlersRef = useRef({ action, runCommand, copyMessage, appendToConversation, handleNowAction, togglePanel, submitTurn: send, stopTurn, handleSlashSideChat, handleAskInSideChat, uploadFiles, removeAttachment, snapshot })
  useLayoutEffect(() => {
    handlersRef.current = { action, runCommand, copyMessage, appendToConversation, handleNowAction, togglePanel, submitTurn: send, stopTurn, handleSlashSideChat, handleAskInSideChat, uploadFiles, removeAttachment, snapshot }
  })
  const stableAction = useCallback((run: () => Promise<unknown>) => handlersRef.current.action(run), [])
  const stableRunCommand = useCallback((cmd: string) => handlersRef.current.runCommand(cmd), [])
  const handleCopyMessage = useCallback((id: string, text: string) => { void handlersRef.current.copyMessage(id, text) }, [])
  const handleOpenPermissions = useCallback(() => setOpenControl('permissions'), [])
  const handleQuote = useCallback((text: string) => handlersRef.current.appendToConversation(quoteMarkdown(text)), [])
  const stableAppend = useCallback((text: string) => handlersRef.current.appendToConversation(text), [])
  const stableNowAction = useCallback((act: NowLineAction) => handlersRef.current.handleNowAction(act), [])
  const stableTogglePanel = useCallback((p: Parameters<typeof togglePanel>[0]) => handlersRef.current.togglePanel(p), [])
  const stableHeaderCommand = useCallback((command: string) => { void handlersRef.current.action(async () => { setPanel(null); await handlersRef.current.runCommand(command) }) }, [])
  const stableHeaderDelegate = useCallback(() => setDelegationOpen(true), [])
  const stableHeaderPin = useCallback(() => { const s = handlersRef.current.snapshot; if (s && api) void handlersRef.current.action(() => api.pin(s.thread.id, !s.thread.pinned)) }, [api])
  const stableHeaderExport = useMemo(() => (snapshot?.thread.id && api?.exportPortable
    ? () => void handlersRef.current.action(async () => { const s = handlersRef.current.snapshot; if (!s) return; const path = await api.exportPortable!(s.thread.id); if (path) setPanel({ kind: 'panel', title: t('view.exported'), text: path }) })
    : undefined), [snapshot?.thread.id, api, t])
  const stableHeaderImport = useMemo(() => (snapshot?.thread.id && api?.importPortable
    ? () => { const s = handlersRef.current.snapshot; if (!s) return; setPending(true); setError(''); void api.importPortable!(s.thread.id).then(imported => { if (imported) useThreadStore.getState().adopt(imported) }).catch(cause => setError(humanizeError(cause, t('view.importFailed')))).finally(() => setPending(false)) }
    : undefined), [snapshot?.thread.id, api, t])
  const stableSend = useCallback((...args: Parameters<typeof send>) => handlersRef.current.submitTurn(...args), [])
  const stableStopTurn = useCallback(() => handlersRef.current.stopTurn(), [])
  const stableSlashSideChat = useCallback((...args: Parameters<typeof handleSlashSideChat>) => handlersRef.current.handleSlashSideChat(...args), [])
  const stableAskInSideChat = useCallback((...args: Parameters<typeof handleAskInSideChat>) => handlersRef.current.handleAskInSideChat(...args), [])
  const stableComposerRunCommand = useCallback((text: string) => { void handlersRef.current.action(() => handlersRef.current.runCommand(text)) }, [])
  const stableUpload = useCallback((files: File[]) => { void handlersRef.current.uploadFiles(files) }, [])
  const stableRemoveAttachment = useCallback((attachmentId: string) => { void handlersRef.current.removeAttachment(attachmentId) }, [])
  const stableRemovePreviewElement = useCallback((elementId: string) => { const s = handlersRef.current.snapshot; if (s) useThreadStore.getState().removePreviewElement(s.thread.id, elementId) }, [])
  const stableControlClosed = useCallback(() => setOpenControl(null), [])
  const handleQuickReply = useCallback((value: string) => {
    const id = snapshot?.thread.id
    if (!id) return
    useThreadStore.getState().setDraft(id, value)
    requestAnimationFrame(() => textarea.current?.focus())
  }, [snapshot?.thread.id])
  const handleResend = useMemo(() => (resendPrompt && snapshot?.thread.id && api
    ? () => { const s = handlersRef.current.snapshot; if (s) void handlersRef.current.action(() => api.send(s.thread.id, resendPrompt.text, resendPrompt.attachments?.map(attachment => attachment.id) ?? [])) }
    : undefined), [resendPrompt, snapshot?.thread.id, api])
  const renderTimelineRow = useCallback((row: ThreadTimelineItem) => {
    const store = useThreadStore.getState()
    const currentSnapshot = shownId
      ? (store.snapshot?.thread.id === shownId ? store.snapshot : store.snapshotCache[shownId] ?? null)
      : store.snapshot
    return (
      <ThreadTimelineEntry
        row={row}
        snapshot={currentSnapshot}
        effectiveTurn={effectiveTurnById.get(row.turnId)}
        viewMode={viewMode}
        running={running}
        pending={pending}
        pendingRequests={pendingRequests}
        lastResult={lastResult}
        lastMessageId={lastConversationMessage?.id}
        quickReplies={quickReplies}
        copiedMessageId={copiedMessageId}
        action={stableAction}
        runCommand={stableRunCommand}
        onCopy={handleCopyMessage}
        onPermissions={handleOpenPermissions}
        onReconnect={onAccounts}
        onResend={handleResend}
        onQuote={handleQuote}
        onDraft={stableAppend}
        onQuickReply={handleQuickReply}
        onToggleFold={toggleFold}
      />
    )
  }, [shownId, snapshot?.deliveries, effectiveTurnById, viewMode, running, pending, pendingRequests, lastResult, lastConversationMessage?.id, quickReplies, copiedMessageId, stableAction, stableRunCommand, handleCopyMessage, handleOpenPermissions, onAccounts, handleResend, handleQuote, stableAppend, handleQuickReply, toggleFold])
  const handlePrStatus = useCallback((pr: Parameters<typeof onPrStatus>[0]) => {
    const threadId = snapshot?.thread.id
    if (threadId) {
      const nextUrl = pr?.url ?? null
      setPrOfThread(current => (pr ? (current?.threadId === threadId && current.url === nextUrl ? current : { threadId, url: nextUrl }) : (current === null ? current : null)))
    }
    onPrStatus(pr)
  }, [snapshot?.thread.id, onPrStatus])
  const personalAgents = useOxeAgentsStore(state => state.agents)
  const agentTint = useMemo(() => {
    if (personalAgentMeta?.face?.color) return personalAgentMeta.face.color
    const customId = snapshot?.thread.customAgentId
    if (customId?.startsWith('personal:')) {
      const slug = customId.slice('personal:'.length)
      return personalAgents.find(item => item.slug === slug || item.id === slug)?.face?.color
    }
    return undefined
  }, [personalAgentMeta?.face?.color, snapshot?.thread.customAgentId, personalAgents])
  const workingSetNode = useMemo(
    () => (snapshot ? <ThreadDockChanges snapshot={snapshot} running={running || pendingMessage} /> : undefined),
    [snapshot, running, pendingMessage]
  )
  // Esc first gives a maximized panel its place back, then closes it; Ctrl+F / Cmd+F opens transcript search.
  return <div ref={workbench} className={`thread-workbench${drawer ? ' is-drawer' : ''}${active ? ' is-active-cell' : ''}${reviewMaximized ? ' is-review-maximized' : ''}`} onPointerDown={onActivate} onKeyDown={event => {
    if (active && event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'j' && pendingRequests.length && !event.repeat) {
      event.preventDefault()
      const request = pendingRequests[0]
      if (orphanPendingRequests.includes(request)) jumpToDockRequest.current?.(request)
      else jumpToRequest(request.id)
      return
    }
    if (active && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f' && !(event.target instanceof Element && event.target.closest('.monaco-editor'))) { event.preventDefault(); event.stopPropagation(); openFind(); return } if (event.key === 'Escape' && review?.panel && !panel && !commandsRef.current?.isOpen() && !openControl && event.target instanceof Element && event.target.closest('.thread-review-host')) { event.preventDefault(); if (reviewMaximized) useThreadWorkbenchStore.getState().setMaximized(null); else { closeReview(); returnFocusFromPanel() } } }}>
    <ThreadCodeBlockActionsContext.Provider value={codeBlockActions}>
    <ThreadMediaGalleryProvider threadId={snapshot?.thread.id ?? ''} eventCount={events.length} events={events} running={snapshot?.thread.status === 'running'} sync={snapshot?.sync} workspaceId={snapshot?.thread.workspaceId} rootPath={snapshot?.thread.rootPath}>
    <section ref={threadContainer} className="thread-view" aria-label={t('view.region')} data-agent-tinted={agentTint ? 'true' : undefined} style={{ '--thread-reader-font-size': `${threadFontSize}px`, ...(agentTint ? { '--agent-tint': agentTint } : {}) } as React.CSSProperties}>
    <ThreadContextMenu onQuote={handleQuote} />
    {!hideHeader && <ThreadHeader agentSnapshot={snapshot ?? undefined} thread={snapshot?.thread} workspace={workspace} branch={branch?.branch ?? undefined} pending={pending} running={running} activePanel={review?.panel} changesCount={changesCount} toolPanels={toolPanels} cell={cell}
      hasExecution={events.length > 0} hasPullRequest={hasPullRequest} personalSpace={isPersonalAgentThread} onNowAction={stableNowAction}
      onTogglePanel={stableTogglePanel} onCloseCell={onCloseCell} onOpenInCode={requestThreadOpenInCode}
      onCommand={stableHeaderCommand}
      onExport={stableHeaderExport}
      onImport={stableHeaderImport}
      onDelegate={stableHeaderDelegate} onPin={stableHeaderPin} />}
    {finding && <Suspense fallback={null}><ThreadSearchBar rows={timelineRows} events={events} scrollRoot={timeline} scrollTo={scrollTo} focusToken={findFocusToken} onClose={() => { setFinding(false); requestAnimationFrame(() => textarea.current?.focus()) }} /></Suspense>}
    {debug && snapshot && <Button size="sm" variant="secondary" onClick={() => setPanel({ kind: 'panel', surface: 'events', title: t('presentation.inspect') })}>{t('presentation.inspect')}</Button>}
    <RequestNavigation.Provider value={jumpToRequest}>
    <div ref={timeline} className="thread-timeline" role="region" tabIndex={0} aria-label={t('view.history')} {...timelineProps}>
      {!snapshot && !selectedId && <SergipeModeStage modeLabel="Chat" hideBadge />}
      {snapshot && <ThreadTurnMinimap containerRef={threadContainer} rows={timelineRows} activeTurnId={activeTurnId} scrollTo={scrollTo} />}
      <div ref={timelineContent} className="thread-reading-column" data-ui="chat-column">
        {/* Zero-height sticky anchor: the strip overlays the top edge without shifting the rows below. */}
        {snapshot && <div className="thread-sticky-prompt-anchor"><ThreadPromptNavigator rows={timelineRows} scrollRef={timeline} scrollTo={scrollTo} onActiveTurnChange={setActiveTurnId} /></div>}
        {snapshot?.page?.hasMore && (
          <div className="thread-load-earlier-wrap">
            <Button
              size="sm"
              variant="secondary"
              className="thread-load-earlier thread-load-earlier-pill"
              data-ui="load-earlier-pill"
              data-testid="thread-load-earlier-pill"
              disabled={loadingEarlier}
              onClick={() => void loadEarlier()}
              icon={loadingEarlier ? <Spinner size="sm" decorative /> : <ArrowUp size={13} aria-hidden="true" />}
            >
              {t('view.loadEarlierBatch', { count: EARLIER_EVENT_LIMIT })}
            </Button>
          </div>
        )}
        {historyFeedback?.id === shownId && <p className="thread-history-feedback" role={historyFeedback.error ? 'alert' : 'status'}>{historyFeedback.text}</p>}
        {!snapshot && selectedId && <div className={cx('thread-opening', skeletonStyles.viewSkeleton)} role="status" aria-label={t('view.opening')} data-view-skeleton=""><Skeleton decorative lines={2} /><Skeleton decorative variant="block" /><Skeleton decorative lines={3} /></div>}
        {!snapshot && !selectedId && <div className="thread-welcome">
          <span className="thread-welcome-mark"><MessageSquarePlus size={26} strokeWidth={1.5} /></span>
          <h2>{t('view.welcomeTitle')}</h2>
          <p>{t('view.welcomeBody')}</p>
          <div className="thread-welcome-actions">
            {onNewThread && <Button variant="primary" icon={<MessageSquarePlus size={14} />} onClick={() => onNewThread()}>{t('view.newConversation')}</Button>}
          </div>
          {onNewThread && workspace && <div className="thread-opening-starters">
            {threadStarters().map(starter => <Button key={starter.id} variant="secondary" className="thread-opening-starter" onClick={() => onNewThread(starter.prompt)}><strong>{starter.label}</strong><span>{starter.prompt}</span></Button>)}
          </div>}
        </div>}
        <ThreadTimelineWindow key={'timeline:' + (snapshot?.thread.id ?? 'empty')} rows={visibleRows} mountAlias={mountAlias} scrollRef={timeline} followingRef={timelineFollowing} onViewportUpdateRef={updateTimelineViewport} scrollToRef={scrollToRow} estimateRowSize={estimateTimelineRowSize}>{renderTimelineRow}</ThreadTimelineWindow>
        {debug && snapshot && <ThreadMcpReceipts key={snapshot.thread.id} threadId={snapshot.thread.id} events={snapshot.events} />}
        {snapshot && !pendingMessage && !snapshot.page?.hasMore && !lastPrompt && !lastConversationMessage && snapshot.thread.status === 'idle'
          && (NATIVE_SESSION_ID.test(snapshot.thread.nativeSessionId ?? '') ? <p role="status">{t('commandDialog.linkedWithoutHistory')}</p> :
          personalAgentMeta ? (
            <StandaloneAgentEmptyState
              agent={personalAgentMeta}
              thread={snapshot.thread}
              onStarter={prompt => {
                useThreadStore.getState().setDraft(snapshot.thread.id, prompt)
                requestAnimationFrame(() => textarea.current?.focus())
              }}
            />
          ) : (
            <ThreadEmptyState thread={snapshot.thread} branch={branch?.branch} onStarter={prompt => { useThreadStore.getState().setDraft(snapshot.thread.id, prompt); requestAnimationFrame(() => textarea.current?.focus()) }} />
          ))}
        {handoffBar && <ThreadHandoffBar sourceLabel={handoffBar.sourceLabel} handoffs={handoffBar.handoffs} disabled={pending || handoffBusy} onSelect={handoff => void handleHandoff(handoff)} />}
        {/* Reserve the agent's line to avoid shifting the prompt when the turn starts. */}
        {pendingMessage && !running
          ? <div className="thread-live-activity" aria-hidden="true" />
          : snapshot && <ThreadLiveActivity snapshot={snapshot} />}
      </div>
    </div>
    </RequestNavigation.Provider>
    {(Boolean(snapshot) || Boolean(error) || !api) && <div className="thread-composer-dock"><div className="thread-composer-column">
      {snapshot && <ThreadAnnouncer requestKey={JSON.stringify(pendingRequests.map(item => [item.generation, item.id]))} thread={snapshot.thread} pendingRequests={pendingRequests.length} />}
      {!singleApprovalVisible && pendingRequests.length > orphanPendingRequests.length && <nav className="thread-request-links" data-compact={compactRequests || undefined} aria-label={t('requests.positionLabel')} aria-keyshortcuts="Alt+Shift+J">
        {compactRequests && <span aria-hidden="true">{t('panels.requests')}</span>}
        {pendingRequests.map((request, index) => orphanPendingRequests.includes(request) ? null :
          <Button key={request.id} size="sm" variant={compactRequests ? "ghost" : "secondary"} aria-label={[t('requests.jumpTo', { position: index + 1 }), request.title].filter(Boolean).join(' · ')} title={request.title} onClick={() => jumpToRequest(request.id)}>{compactRequests ? index + 1 : t('requests.jumpTo', { position: index + 1 })}</Button>)}
      </nav>}
      {snapshot && <ThreadDockRequests key={`requests:${snapshot.thread.id}`} jumpRef={jumpToDockRequest} snapshot={snapshot} pendingRequests={orphanPendingRequests} waiting={pendingRequests.length} pending={pending} action={action} />}
      {showEnd && <Button size="sm" variant="secondary" className="thread-scroll-end" icon={<ArrowDown size={12} aria-hidden="true" />} onClick={scrollEnd}>{newMessages > 0 ? t('view.latestCount', { count: newMessages }) : newActivity ? t('view.newActivity') : t('view.latest')}</Button>}
      {snapshot && needsLogin && <div className="thread-connection-notice"><AlertCircle size={14} /><span>{authFailure ? t('view.signIn', { provider: threadProductName(snapshot.thread.provider) }) : accountMessage(account)}</span><Button size="sm" variant={authFailure && account?.state === 'connected' ? 'secondary' : 'primary'} onClick={onAccounts}>{authFailure ? t('view.reconnect') : t('view.connect')}</Button>{authFailure && lastPrompt?.type === 'message' && <Button size="sm" variant={account?.state === 'connected' && account.method === 'subscription' ? 'primary' : 'secondary'} title={t('view.resendTitle')} disabled={pending || account?.state !== 'connected' || account.method !== 'subscription'} onClick={() => void action(() => api!.send(snapshot.thread.id, lastPrompt.text, lastPrompt.attachments?.map(attachment => attachment.id) ?? []))}>{t('view.retry')}</Button>}</div>}
      {degradedConnection && !signInNeeded && <div className="thread-connection-notice is-warning" role="status"><AlertCircle size={14} /><span>{degradedConnection.detail || t('view.connectionUnavailable')}{degradedConnection.nextRetryAt ? ` ${t('view.retryAfter', { time: formatClock(degradedConnection.nextRetryAt, { hour: '2-digit', minute: '2-digit', second: '2-digit' }) })}` : ''}</span></div>}
      {snapshot && blocksThreadInput(snapshot.thread) && <div className="thread-connection-notice"><TerminalSquare size={14} /><span>{t('view.recoverBody')}</span><Button size="sm" variant="secondary" disabled={pending} onClick={() => void action(returnFromCli)}>{t('view.recover')}</Button></div>}
      {(error || !api) && <div className="thread-action-error"><ErrorState compact title={error || t('view.serviceUnavailable')} detail={errorDetail || undefined} actions={error && <>
        {errorDetail && onAccounts ? <Button size="sm" onClick={() => { setError(''); setErrorDetail(''); onAccounts() }}>{t('view.connectAgent')}</Button> : null}
        <Button size="sm" variant="secondary" onClick={() => { setError(''); setErrorDetail('') }}>{t('view.dismissError')}</Button></>} /></div>}
      {snapshot && <ThreadDockPlan events={snapshot.events} />}
      {snapshot && <ThreadDockQueue snapshot={snapshot} pending={pending} textarea={textarea} action={action} />}
      {snapshot && !isPersonalAgentThread && <FactoryEntry contextual workspaceId={snapshot.thread.workspaceId} rootPath={snapshot.thread.rootPath} />}
      {snapshot && !isPersonalAgentThread && <PrStatusBar key={`pull-request:${snapshot.thread.id}`} workspaceId={snapshot.thread.workspaceId} rootPath={snapshot.thread.rootPath} onFix={appendToConversation} onStatus={handlePrStatus} />}
      <ThreadComposerForm snapshot={snapshot} pending={pending} running={running} active={active} composerState={composerState} textarea={textarea} fileInput={fileInput} commandsRef={commandsRef} customAgents={customAgents}
        workingSet={workingSetNode}
        openControl={openControl} onControlClosed={stableControlClosed} onError={setError} onSend={stableSend} onRunAction={stableAction} onRunCommand={stableComposerRunCommand} onSideChat={stableSlashSideChat} onAskInSideChat={stableAskInSideChat} onNewThread={onNewThread} onAccounts={onAccounts}
        onUpload={stableUpload} onRemoveAttachment={stableRemoveAttachment} onRemovePreviewElement={stableRemovePreviewElement} stopping={stopping} onInterrupt={stableStopTurn} />
    </div></div>}
    {runRequest && <Suspense fallback={null}><CodeBlockRunConfirm request={runRequest} onClose={() => setRunRequest(null)} onFailed={() => toast({ title: i18n.t('thread:markdown.runFailed'), intent: 'danger' })} /></Suspense>}
    {panel && <Suspense fallback={null}><ThreadCommandDialog key={panel.codex ? `${panel.codex.owner}:${panel.codex.section}` : `${panel.surface ?? panel.kind}:${panel.title ?? ''}`} panel={panel} snapshot={snapshot} pending={pending} error={error} onError={setError} action={action} runCommand={runCommand} onDelegations={onDelegations}
      onClose={() => { setPanel(null); requestAnimationFrame(() => textarea.current?.focus()) }} /></Suspense>}
    {delegationOpen && snapshot && <Suspense fallback={null}><DelegationCreateDialog thread={snapshot.thread} onClose={() => setDelegationOpen(false)} /></Suspense>}
  </section>
    </ThreadMediaGalleryProvider>
    </ThreadCodeBlockActionsContext.Provider>
    {snapshot && sideChatOpen && (
      <Suspense fallback={null}><ThreadSideChat
        key={snapshot.thread.id}
        threadId={snapshot.thread.id}
        defaultProvider={snapshot.thread.provider}
        availableProviders={availableSideProviders}
        shortcutId="thread.sideChat"
        onClose={() => showSideChat(snapshot.thread.id, false)}
        onLeave={() => { requestAnimationFrame(() => textarea.current?.focus()) }}
      /></Suspense>
    )}
    {snapshot && review?.panel && <Suspense fallback={null}><ThreadReviewHost snapshot={snapshot} workspace={workspace} panel={review.panel} drawer={drawer} availableWidth={availableWidth} workbench={workbench}
      onClose={() => { closeReview(); if (!drawer) returnFocusFromPanel() }} onReturnFocus={returnFocusFromPanel} onSendToConversation={appendToConversation} onCompact={api?.command ? () => void action(() => runCommand('/compact')) : undefined} /></Suspense>}
  </div>
}
