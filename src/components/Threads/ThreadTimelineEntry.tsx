import { indexAgents } from './parallelAgentModel'
import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { AlertCircle, Check, ChevronDown } from 'lucide-react'
import { threadAgentName } from '../../../shared/threadProviders'
import { planExecution } from '../../../shared/threadPlanExecution'
import { activeBackgroundTask, threadActivity } from '../../../shared/threadBackground'
import { useLiveNow } from './liveClock'
import { useTranslation } from 'react-i18next'
import { i18n } from '../../i18n'
import { Button, Spinner, toast } from '../../ui'
import type { ThreadEvent, ThreadRequest, ThreadSnapshot, ThreadTurn } from '../../../shared/types/thread'
import type { ThreadViewMode } from '../../store/thread-view-mode.store'
import { useThreadStore } from '../../store/thread.store'
import { useThreadWorkbenchStore } from '../../store/thread-workbench.store'
import { useEditorStore } from '../../store/editor.store'
import { ThreadActivityGroup } from './ThreadActivityGroup'
import { ThreadApprovalDetails } from './ThreadApprovalDetails'
import { threadAccountId } from './AccountRoutingCanvas'
import { ThreadFailureCard } from './ThreadFailureCard'
import { ThreadFileActivity, ThreadTurnChanges } from './ThreadFileActivity'
import { ThreadMessageRow } from './ThreadMessageRow'
import { ThreadPlan } from './ThreadPlan'
import { planOnlyTurn, ThreadPlanOnlyHint } from './ThreadPlanOnlyHint'
import { ThreadReasoning } from './ThreadReasoning'
import { ThreadRequestCard } from './ThreadRequestCard'
import { respondToThreadRequest } from './respondToThreadRequest'
import { ThreadRequestSlot } from './ThreadRequestSlot'
import { useOpenRequest } from '../Approvals/openRequest'
import { ThreadSubagentActivity } from './ThreadSubagentActivity'
import { ThreadTurnTiming } from './ThreadTurnTiming'
import { ThreadTurnFoldRow } from './ThreadTurnFold'
import { threadFileLabel, threadFileScope, threadWorkingRoot, type ThreadChangeEntry } from './threadChanges'
import type { ThreadTimelineItem } from './threadTimelineModel'
import { PathScopeContext, type PathScope } from '../PathMenu/PathLink'
import { inlinePathExists, inlinePathRoots, resolveInlinePath, turnWorkingDirectory } from './threadInlinePath'

/** Opens an inline code path from the first place that has it (T70), or names the places looked in. */
async function openInlinePath(thread: Pick<ThreadSnapshot['thread'], 'workspaceId' | 'id' | 'rootPath' | 'observedLocation'>, cwd: string | undefined, line: number | undefined, text: string): Promise<void> {
  const { workspaceId } = thread
  const result = await resolveInlinePath(text, { cwd, thread }, place => inlinePathExists(workspaceId, place))
  if ('looked' in result) {
    toast({ title: i18n.t('thread:inlinePath.notFound', { path: text.trim() }), description: i18n.t('thread:inlinePath.looked', { places: result.looked.join('; ') }), intent: 'warning' })
    return
  }
  void useEditorStore.getState().openFile({ workspaceId, rootPath: result.found.root, relativePath: result.found.relativePath, line })
  useThreadWorkbenchStore.getState().setView(thread.id, { panel: 'files' })
}

/**
 * Restores the files of one turn from its checkpoint. The orchestrator refuses
 * when files changed afterwards, so this never overwrites later work — older
 * turns therefore fail with a conflict once newer turns touched the same files.
 */
async function undoTurnChanges(threadId: string, turnId: string): Promise<void> {
  const commands = window.oxe.thread
  if (!commands?.command) throw Error(i18n.t('thread:timeline.restartUndo'))
  const listing = await commands.command(threadId, '/checkpoint')
  const target = listing.rows?.find(row => row.turnId === turnId && row.id?.startsWith('/checkpoint restore '))
  if (!target?.id) throw Error(i18n.t('thread:timeline.noCheckpoint'))
  await commands.command(threadId, target.id)
  await useThreadStore.getState().refresh(threadId)
}

/**
 * Run plan on this turn: planExecution says the action exists, the window has thread.executePlan, and the plan is
 * this turn's (a plan event, or prose when the conversation never recorded one). A later turn does not offer it.
 */
function showRunPlan(snapshot: ThreadSnapshot | null, turnId: string, turnEvents: ThreadEvent[]): boolean {
  if (!snapshot || typeof window.oxe?.thread?.executePlan !== 'function') return false
  if (!planExecution(snapshot, turnId).available) return false
  if (turnEvents.some(event => event.type === 'plan' && event.steps.length > 0)) return true
  return !snapshot.events.some(event => event.type === 'plan' && event.steps.length > 0)
}

/** One Run plan. Disabled while the call to main is in flight, so a second click does not send it again. */
function RunPlanButton({ threadId, turnId }: { threadId: string; turnId: string }) {
  const { t } = useTranslation('thread')
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const run = (): void => {
    const execute = window.oxe?.thread?.executePlan
    if (pending.current || !execute) return
    pending.current = true
    setBusy(true)
    void execute(threadId, turnId).finally(() => { pending.current = false; setBusy(false) })
  }
  return <div className="thread-plan-run"><Button size="sm" variant="primary" disabled={busy} onClick={run}>{t('plan.run')}</Button></div>
}

/**
 * A turn the person stopped: one status line (OXE-532), not "Interrupted" over "Stopped · 1 action". On the latest one,
 * Continue sends "continue" in the same session and Edit prompt puts the turn's prompt back in the composer.
 */
function ThreadStoppedLine({ text, onContinue, onEdit, disabled }: { text: string; onContinue?: () => void; onEdit?: () => void; disabled: boolean }) {
  const { t } = useTranslation('thread')
  return <p className="thread-turn-status" data-ui="turn-stopped"><AlertCircle size={14} aria-hidden="true" /><span>{text}</span>
    {(onContinue || onEdit) && <span className="thread-turn-stopped-actions">
      {onContinue && <Button size="sm" variant="secondary" disabled={disabled} title={t('timeline.continueTitle')} onClick={onContinue}>{t('timeline.continue')}</Button>}
      {onEdit && <Button size="sm" variant="ghost" disabled={disabled} onClick={onEdit}>{t('message.editPrompt')}</Button>}
    </span>}
  </p>
}

/** One virtual row of the conversation, plus the turn's changes and timing after its last row. */
const EMPTY_QUICK_REPLIES: { label: string; value: string }[] = []

export const ThreadTimelineEntry = memo(function ThreadTimelineEntry({ row, snapshot, effectiveTurn, viewMode, running, pending, pendingRequests, lastResult, lastMessageId, quickReplies, copiedMessageId, action, runCommand, onCopy, onQuickReply, onQuote, onDraft, onPermissions, onReconnect, onResend, onToggleFold }: {
  row: ThreadTimelineItem
  snapshot: ThreadSnapshot | null
  effectiveTurn?: ThreadTurn
  viewMode: ThreadViewMode
  running: boolean
  pending: boolean
  pendingRequests: ThreadRequest[]
  lastResult?: ThreadEvent
  lastMessageId?: string
  quickReplies: { label: string; value: string }[]
  copiedMessageId: string | null
  action: (run: () => Promise<unknown>) => Promise<void>
  runCommand: (text: string) => Promise<void>
  onCopy: (id: string, text: string) => void
  onQuickReply: (value: string) => void
  onQuote: (text: string) => void
  /** Appends text to the composer, e.g. a review comment for the agent. */
  onDraft: (text: string) => void
  onPermissions: () => void
  /** Opens the agent accounts (a failed sign-in's Reconnect). */
  onReconnect?: () => void
  /** Sends the last prompt again after a failed sign-in, offered once the account is connected. */
  onResend?: () => void
  /** Opens or closes a fold: a finished turn's (its id is the turn's) or a run of work inside a turn (lane Q). */
  onToggleFold?: (foldId: string) => void
}) {
  const { t } = useTranslation('thread')
  const { event, key, turnId, turnEvents, firstInTurn, lastInTurn } = row
  const api = window.oxe?.thread
  const openFile = (entry: ThreadChangeEntry) => {
    if (!snapshot) return
    // A file the agent edited in the worktree it moved into opens from that worktree.
    const root = [threadWorkingRoot(snapshot.thread), snapshot.thread.rootPath].find(candidate => threadFileScope(entry.file.path, candidate) === 'Project')
    if (!root) return
    void useEditorStore.getState().openFile({ workspaceId: snapshot.thread.workspaceId, rootPath: root, relativePath: threadFileLabel(entry.file.path, root) })
    useThreadWorkbenchStore.getState().setView(snapshot.thread.id, { panel: 'files' })
  }
  // F33: inline code paths in the agent's text open where the agent worked (T70: the turn's folder, the worktree it
  // moved into, then the project root), and say where they looked when none has the file.
  // A fresh context would invalidate Markdown consumers in every completed
  // answer. Pin only the path resolution inputs and keep callbacks up to date.
  const threadId = snapshot?.thread.id
  const workspaceId = snapshot?.thread.workspaceId
  const rootPath = snapshot?.thread.rootPath
  const checkoutRoot = snapshot?.thread.observedLocation?.checkoutRoot
  const sameRepository = snapshot?.thread.observedLocation?.sameRepository
  const location = snapshot?.thread.observedLocation?.cwd
  const cwd = useMemo(() => event.type === 'message' ? turnWorkingDirectory(turnEvents) : undefined, [event.type, turnEvents])
  const pathScope = useMemo<PathScope | null>(() => {
    if (threadId === undefined || workspaceId === undefined || rootPath === undefined) return null
    const observedLocation = sameRepository === undefined ? undefined : { cwd: location ?? '', sameRepository, checkoutRoot: checkoutRoot ?? null }
    const thread = { id: threadId, workspaceId, rootPath, observedLocation }
    return { workspaceId, rootPath, roots: inlinePathRoots(thread),
      openInOxespace: (path, text) => void openInlinePath(thread, cwd, path.line, text) }
  }, [threadId, workspaceId, rootPath, checkoutRoot, sameRepository, location, cwd])
  const fork = useCallback(() => { void action(() => runCommand('/fork')) }, [action, runCommand])
  const compaction = (item: Extract<ThreadEvent, { type: 'tool' }>, id: string) => {
    const state = item.state === 'failed' || item.exitCode ? 'failed'
      : item.state === 'cancelled' ? 'cancelled' : item.interrupted ? 'unknown' : item.state
    // The live line owns the current step. Preserve the divider for replay and terminal outcomes.
    if (state === 'running' && running && snapshot?.thread.status === 'running' && snapshot.turns?.at(-1)?.id === turnId &&
      !pendingRequests.length && !['degraded', 'reconnecting'].includes(snapshot.thread.connection?.state ?? '') &&
      [...turnEvents].reverse().find(e => e.type === 'tool' && e.state === 'running') === item) return null
    const label = state === 'completed' ? t('timeline.contextCompacted')
      : [t('sessionPanel.tools.names.contextCompaction'), state === 'cancelled' ? t('presentation.cancelled') : t(`activity.state.${state}`)].join(' · ')
    return <div key={id} className="thread-compaction-divider" data-ui="compaction-divider" role="separator" aria-label={label}>{label}</div>
  }
  const body = (() => {
    if (event.type === 'turn-fold') return <ThreadTurnFoldRow key={key} fold={event} turn={snapshot?.turns?.find(value => value.id === turnId)} events={turnEvents} onToggle={() => onToggleFold?.(event.id)} />
    if (event.type === 'activity-group') {
      if (!event.events.some(item => item.name === 'contextCompaction')) {
        return <ThreadActivityGroup turnId={turnId} turnEvents={turnEvents} key={key} events={event.events} mode={viewMode} rootPath={snapshot?.thread.rootPath ?? ''} threadId={snapshot?.thread.id} onResolveInterrupted={command => void action(() => runCommand(command))} onDraft={onDraft} />
      }
      const parts: Array<{ kind: 'compaction'; item: typeof event.events[number] } | { kind: 'tools'; id: string; events: typeof event.events }> = []
      for (const item of event.events) {
        if (item.name === 'contextCompaction') parts.push({ kind: 'compaction', item })
        else {
          const last = parts.at(-1)
          if (last?.kind === 'tools') last.events.push(item)
          else parts.push({ kind: 'tools', id: item.id, events: [item] })
        }
      }
      return <>{parts.map(part => part.kind === 'compaction'
        ? compaction(part.item, part.item.id)
        : <ThreadActivityGroup turnId={turnId} turnEvents={turnEvents} key={part.id} events={part.events} mode={viewMode} rootPath={snapshot?.thread.rootPath ?? ''} threadId={snapshot?.thread.id} onResolveInterrupted={command => void action(() => runCommand(command))} onDraft={onDraft} />)}</>
    }
    if (event.type === 'plan') return <ThreadPlan key={key} event={event} />
    if (event.type === 'reasoning') return event.text.trim() ? <ThreadReasoning key={key} event={event} running={running && snapshot?.turns?.at(-1)?.id === turnId} /> : null
    if (event.type === 'subagent') return <ThreadSubagentActivity key={key} event={event} roster={snapshot ? indexAgents(snapshot.events) : undefined} compact stopping={pending}
      awaitingYou={event.state === 'running' && Boolean(snapshot?.events.some(value => value.type === 'request' && value.request.state === 'pending' && value.request.taskId !== undefined && event.receiverThreadIds.includes(value.request.taskId)))} stopThreadId={snapshot?.thread.capabilities?.features.subagentLifecycle?.enabled && api?.stopTask ? snapshot.thread.id : undefined} />
    if (event.type === 'tool' && event.files?.length) return <ThreadFileActivity key={key} event={event} root={snapshot?.thread.rootPath ?? ''} roots={[snapshot?.thread.observedLocation?.checkoutRoot]} threadId={snapshot!.thread.id} workspaceId={snapshot?.thread.workspaceId} onOpen={openFile} />
    if (event.type === 'message') return <PathScopeContext.Provider value={pathScope}><ThreadMessageRow preview={row.preview} event={event} turnEvents={turnEvents} snapshot={snapshot} running={running} pending={pending} copied={copiedMessageId === event.id} action={action} onCopy={onCopy} turnId={turnId}
      quickReplies={event.id === lastMessageId ? quickReplies : EMPTY_QUICK_REPLIES} onQuickReply={onQuickReply} onQuote={onQuote} onFork={snapshot && !running ? fork : undefined} /></PathScopeContext.Provider>
    if (event.type === 'tool' && event.name === 'contextCompaction') return compaction(event, key)
    if (event.type === 'tool') return <details key={key} className="thread-tool"><summary><ChevronDown size={12} />{event.state === 'running' ? <Spinner size="sm" decorative /> : event.state === 'failed' ? <AlertCircle size={12} /> : <Check size={12} />}{event.name}<small>{t(`activity.state.${event.state === 'running' || event.state === 'failed' || event.state === 'unknown' ? event.state : 'completed'}`)}</small></summary>{event.detail && <pre>{event.detail}</pre>}</details>
    if (event.type === 'request') {
      const root = snapshot!.thread.rootPath
      const place = snapshot!.thread.ownedWorktree?.branch ?? root.split(/[/\\]/).filter(Boolean).at(-1)
      return <ThreadRequestSlot key={JSON.stringify([key, event.request.generation])} snapshot={snapshot!} request={event.request}><ThreadRequestCard conversationId={snapshot!.thread.id} agent={threadAgentName(snapshot!.thread.provider)} place={place} request={event.request} turnResult={turnEvents.find((value): value is Extract<ThreadEvent, { type: 'completed' }> => value.type === 'completed')?.status} disabled={pending} onSeeImpact={() => useOpenRequest.getState().open(event.request.id, snapshot!.thread.id, 'impact')} onRespond={response => action(() => respondToThreadRequest(snapshot!.thread.id, event.request, response))} /></ThreadRequestSlot>
    }
    if (event.type === 'approval') {
      if (snapshot?.events.some(value => value.type === 'request' && value.id === event.id)) return null
      const unresolved = snapshot?.thread.status === 'approval' && !snapshot.events.some(e => e.type === 'approval-resolved' && e.id === event.id)
      return <details key={key} className="thread-approval" open={Boolean(unresolved)}><summary><AlertCircle size={14} />{event.title}</summary><ThreadApprovalDetails command={event.detail} /* A legacy saved approval carries no structure: read as a command, never from its title (FE-M-11). */ />{unresolved && <div className="thread-approval-actions"><Button size="sm" variant="primary" disabled={pending} onClick={() => void action(() => api!.approve(snapshot!.thread.id, event.id, 'accept'))}>{t('timeline.approve')}</Button><Button size="sm" variant="secondary" disabled={pending} onClick={() => void action(() => api!.approve(snapshot!.thread.id, event.id, 'decline'))}>{t('timeline.decline')}</Button></div>}</details>
    }
    if (event.type === 'completed') return event.status === 'failed' ? <ThreadFailureCard key={key} event={event} latest={event === lastResult} current={event === lastResult && !running} threadId={snapshot?.thread.id} provider={snapshot?.thread.provider} accountId={threadAccountId(snapshot?.thread)} disabled={pending} onCompact={() => void action(() => runCommand('/compact'))} onPermissions={onPermissions} onReconnect={onReconnect} onResend={event === lastResult ? onResend : undefined} onRetry={(() => {
      const prompt = turnEvents.find(value => value.type === 'message' && value.role === 'user')
      if (prompt?.type !== 'message') return undefined
      // The orchestrator can undo the failed turn's files first; older builds only resend.
      return (restoreFiles: boolean) => void action(() => api!.retryTurn
        ? api!.retryTurn(snapshot!.thread.id, turnId, { restoreFiles })
        : api!.send(snapshot!.thread.id, prompt.text, prompt.attachments?.map(attachment => attachment.id) ?? []))
    })()} hasChanges={turnEvents.some(value => (value.type === 'turn-diff' || value.type === 'tool') && Boolean(value.files?.length))} refreshUsage={snapshot?.thread.capabilities?.features.usageRefresh?.enabled && api?.command ? async () => {
      const result = await api.command!(snapshot.thread.id, '/usage')
      if (!result.usage) throw Error(t('timeline.usageUnavailable'))
      return result.usage
    } : undefined} /> : event.status === 'interrupted' ? <ThreadStoppedLine key={key} text={event.error || t('timeline.stoppedByYou')} /* OXE-532: the latest stopped turn offers its way back; nothing is sent unless the person asks. */
      onContinue={event === lastResult && !running && snapshot && api ? () => void action(() => api!.send(snapshot!.thread.id, 'continue', [])) : undefined}
      onEdit={event === lastResult && !running ? (() => {
        const prompt = turnEvents.find(value => value.type === 'message' && value.role === 'user')
        return prompt?.type === 'message' ? () => onQuickReply(prompt.text) : undefined
      })() : undefined} disabled={pending} /> : null
    return null
  })()
  const now = useLiveNow(false)
  // A paginated snapshot may omit the shell's original event. Only the most
  // recent terminal row can inherit the session summary.
  const latestResult = lastInTurn && !!lastResult && turnEvents.includes(lastResult)
  const session = latestResult && snapshot ? threadActivity(snapshot.thread, now, pendingRequests.length) : undefined
  const hasRunningBackground = lastInTurn && (session === 'background' || turnEvents.some(value => activeBackgroundTask(value, now)))
  const uncertainBackground = session === 'unconfirmed' || (lastInTurn && !hasRunningBackground &&
    turnEvents.some(value => value.type === 'subagent' && value.state === 'running'))
  useLiveNow(hasRunningBackground)
  const finished = lastInTurn && !row.active && session !== 'attention' && !hasRunningBackground && turnEvents.some(value => value.type === 'completed')
  const resolvedTurn = effectiveTurn ?? snapshot?.turns?.find(value => value.id === turnId)
  const index = firstInTurn && snapshot?.thread.projectId?.startsWith('oxeagent:') ? snapshot.turns?.findIndex(item => item.id === turnId) ?? -1 : -1
  const choiceAt = (position: number) => (snapshot?.turns?.[position] as { runtimeChoice?: import('../../../shared/types/agent-runtime').AgentRuntimeChoice } | undefined)?.runtimeChoice
  const previous = index > 0 && choiceAt(index - 1)
  const current = index > 0 && choiceAt(index)
  const workReveal = event.type === 'activity-group' || event.type === 'tool' || event.type === 'reasoning' || event.type === 'subagent'
  return <section className={`thread-turn thread-virtual-turn${firstInTurn ? ' is-turn-start' : ''}${lastInTurn ? ' is-turn-end' : ''}`} data-ui="turn" data-turn-id={turnId} data-turn-start={firstInTurn ? '' : undefined} data-work-reveal={workReveal ? 'true' : undefined}>
    {previous && current && previous.provider !== current.provider && <div className="agent-runtime-marker">
      {threadAgentName(previous.provider)} → {threadAgentName(current.provider)}
    </div>}
    {body}
    {finished && <div className="thread-turn-footer" data-ui="turn-footer">
      <ThreadTurnChanges openFirst={false} events={turnEvents} workspaceId={snapshot?.thread.workspaceId} root={snapshot?.thread.rootPath ?? ''} roots={[snapshot?.thread.observedLocation?.checkoutRoot]} onOpen={openFile} onViewChanges={() => { if (snapshot) useThreadWorkbenchStore.getState().setView(snapshot.thread.id, { panel: 'changes', turnId }) }} onUndo={snapshot && !running && turnId ? () => undoTurnChanges(snapshot.thread.id, turnId) : undefined} loadFileStates={snapshot && turnId && api?.turnFiles ? () => api.turnFiles!(snapshot.thread.id, turnId) : undefined} onUndoFile={snapshot && !running && turnId && api?.undoTurnFile ? async path => { await api.undoTurnFile!(snapshot.thread.id, turnId, path); await useThreadStore.getState().refresh(snapshot.thread.id) } : undefined}
        loadHunks={snapshot && turnId && api?.turnFileHunks ? path => api.turnFileHunks!(snapshot.thread.id, turnId, path) : undefined}
        onUndoHunk={snapshot && !running && turnId && api?.undoTurnHunk ? async (path, hunkId) => { await api.undoTurnHunk!(snapshot.thread.id, turnId, path, hunkId); await useThreadStore.getState().refresh(snapshot.thread.id) } : undefined}
        onComment={onDraft} />
      <ThreadTurnTiming threadId={snapshot?.thread.id} turn={resolvedTurn} events={turnEvents} uncertainBackground={uncertainBackground} summarizedActions={row.summarizedActions} />
    </div>}
    {finished && !running && planOnlyTurn(snapshot, turnId) && <ThreadPlanOnlyHint agent={threadAgentName(snapshot!.thread.provider)} onChangeAccess={onPermissions} />}
    {lastInTurn && snapshot && showRunPlan(snapshot, turnId, turnEvents) && <RunPlanButton threadId={snapshot.thread.id} turnId={turnId} />}
  </section>
}, (prev, next) => {
  if (prev.row !== next.row) {
    // Even if flattenThreadTimeline rebuilt wrapper objects, skip settled rows whose event & turn metadata are identical.
    if (
      prev.row.key !== next.row.key ||
      prev.row.turnId !== next.row.turnId ||
      prev.row.firstInTurn !== next.row.firstInTurn ||
      prev.row.lastInTurn !== next.row.lastInTurn ||
      prev.row.summarizedActions !== next.row.summarizedActions ||
      prev.row.active !== next.row.active ||
      prev.row.event !== next.row.event ||
      prev.row.turnEvents !== next.row.turnEvents
    ) return false
  }
  if (prev.effectiveTurn !== next.effectiveTurn) return false
  if (prev.viewMode !== next.viewMode || prev.running !== next.running || prev.pending !== next.pending) return false
  if (prev.pendingRequests !== next.pendingRequests || prev.lastResult !== next.lastResult || prev.lastMessageId !== next.lastMessageId) return false
  const evId = next.row.event.type === 'message' ? next.row.event.id : undefined
  if (prev.copiedMessageId !== next.copiedMessageId && (prev.copiedMessageId === evId || next.copiedMessageId === evId)) return false
  if (evId && prev.snapshot?.deliveries?.[evId] !== next.snapshot?.deliveries?.[evId]) return false
  if (evId && evId === next.lastMessageId && prev.quickReplies !== next.quickReplies) return false
  if (prev.snapshot?.thread !== next.snapshot?.thread) return false
  // Rows that inspect snapshot.events directly (subagent pending request check, legacy approval, or lastInTurn plan button) re-render on snapshot change.
  const needsFullSnap = next.row.event.type === 'subagent' || next.row.event.type === 'approval' || (next.row.lastInTurn && next.running)
  if (needsFullSnap && prev.snapshot !== next.snapshot) return false
  return prev.onResend === next.onResend && prev.onToggleFold === next.onToggleFold
})
