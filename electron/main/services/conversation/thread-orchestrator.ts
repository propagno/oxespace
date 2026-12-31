import { recordReviewAck, assertReviewRecipient, type ReviewReservation } from './thread-review'
import { acceptsCompletion, compatibleEvent, validThreadEvent } from '../../../../shared/threadExecution'
import { randomUUID } from 'node:crypto'
import { observeLaunch, traceAccount, traceConnection } from './chat-timing'
import type { AppDatabase } from '../../db'
import type { AgentConversationAdapter, ThreadStreamChunk, ConversationThread, ThreadCommandCatalog, ThreadEvent, ThreadSnapshot, ThreadRequest, ThreadRequestResponse, ThreadContextReport, ThreadAuditEntry, ThreadFailure, ThreadFileHunk, ThreadPermissionRule, ThreadUsageSummary, ThreadDebugPage, ThreadModelCatalog, ThreadConfiguration, ThreadCommandResult, ThreadAgentInput } from '../../../../shared/types/thread'
import type { ThreadNativeCli } from './thread-cli'
import type { ThreadModelService } from './thread-models'
import { assertThreadSend, originAuthor, type ThreadSendOrigin } from './thread-send-origin'
import { wrapTeammateText } from './teammate-envelope'
import { idleSuspendMinutes, setIdleSuspendMinutes, suspendIdle, startIdleSweep, idleDiagnostics, providerActivity, type IdleActivity, type IdleHost } from './thread-idle'
import { newConversationAccess, setNewConversationAccess } from './thread-defaults'
import type { ThreadAccess } from '../../../../shared/threadAccess'
import { failoverMove, returnMove, setBackupModels } from './provider-failover'
import { ThreadHistory, type ThreadHistoryWriteOptions } from './thread-history'
import { ThreadSnapshotCache } from './thread-snapshot-cache'
import { ThreadDeltaStream, streamOwner, streamPosition } from './thread-delta-stream'
import { editPrompt, retryTurn, type RetryHost } from './thread-retry'
import { executePlan, type PlanExecuteHost } from './thread-plan-execute'
import { mainLanguage } from '../../i18n'
import { deleteQueued, drainQueue, reorderQueued, resumeQueue, sendQueuedNow, steerQueued, updateQueued, type QueueHost } from './thread-queue'
import { ContextReads, persistContext } from './thread-context'
import { resolveMentionContext } from './thread-context-resolver'
import { threadGitBaseline } from './thread-git-status'
import { briefBlock } from './project-brief'
import { reconcileToolResult } from './kernel/tool-call-machine'
import { reduceThreadEvent, type KernelEffect } from './kernel/event-reducer'
import { runThreadCommand, type CommandHost } from './kernel/command-router'
import { assertSessionAllowed, ThreadRequestRefusalError, ThreadRequestRegistry } from './thread-request-registry'
import { attachmentInUse, type ThreadAttachmentStore } from './thread-attachments'
import { threadCapabilityManifest } from './thread-capabilities'
import { ThreadSessionSupervisor } from './thread-session-supervisor'
import { pruneThreadData } from './thread-retention'
import { ThreadExportService } from './thread-export.service'
import { ThreadPortableService } from './thread-portable'
import { ThreadCheckpointService } from './thread-checkpoints'
import { markUndoIncomplete, ThreadTurnTracker } from './thread-turns'
import { ThreadPermissionStore } from './thread-permissions'
import { ThreadPolicy } from './thread-policy'
import { ThreadUsageLedger } from './thread-usage'
import { recordRuntime } from '../runtime-diagnostics'
import { ThreadObservations, type ObserveHost, type ThreadStateReader } from './thread-observe'
import { ThreadPlaceStore } from './thread-places'
import { ThreadPlaceObserver } from './thread-place-observer'
import { ThreadPlaceActions } from './thread-place-actions'
import { projectDiffAt } from './thread-place-heads'
import type { ThreadCollision, ThreadPane, ThreadPaneSource, ThreadPathResolution, ThreadPlace, ThreadPlaceActionResult, ThreadPlaceDiff, ThreadPlaceDriftAnswer, ThreadPlaceReadResult, ThreadPlaces, ThreadPlaceUndoInput, ThreadPlaceUndoResult } from '../../../../shared/types/thread-places'
import type { MainMessage } from '../../../../shared/messages'
import { nativeSessionGuard, briefOnPrompt, LaunchStops, preflightFailure, settleCompletedHistoryTools } from './thread-launch'
import { sessionChatIds, type SessionHost } from './thread-sessions'
import {
  ThreadChangeListeners, applyConfiguredAdapter, applyNativeRecovery, applyPortableImport, applyTurnCostAndUsage, approvalAuditSummary,
  configurationAuditSummary, createInitialThreadSnapshot, enqueueThreadInput, extractToolSummary,
  trackFinalization, stopRunningTask, IDLE_SWEEP_MS, insertInitialThread, isImmediateDesktopSlashCommand,
  type Briefing, loadNativeHistoryPages, normalizeLaunchFailure, connectAdapterOnce, persistSnapshot, prepareRequestEvent, prepareTurnPrompt,
  recordEventDiagnostic, recordTurnStart, repairRecoveredThreadTitle, resolveNextConfiguration, runStartupRecovery,
  settleBusyThreadsOnShutdown, stripAttachmentPaths, syncBackgroundSummary, workingRootOf, wrapLaunchError,
  type ThreadCreateContext
} from './thread-orchestrator-helpers'
export class ThreadOrchestrator {
  private readonly changeListeners = new ThreadChangeListeners()
  subscribe(id: string, listener: (id: string) => void): () => void { return this.changeListeners.subscribe(id, listener) }
  private changed(id: string, thread?: ConversationThread): void {
    this.notifyChanged(id, thread)
    this.changeListeners.emit(id)
  }
  private readonly threadExistsStmt: ReturnType<AppDatabase['prepare']>; private readonly history: ThreadHistory
  /** Full snapshots are retained only for active main-process work. Renderer reads stay paginated. */
  private readonly snapshots: ThreadSnapshotCache = new ThreadSnapshotCache(id => this.busy.has(id) || this.starting.has(id) || this.finalizing.has(id) || this.configuring.has(id) || this.observations.has(id) || this.nativePageLoads.has(id) || this.deltas.has(id))
  /** Deltas batched for the history and sent to the window every frame (thread-delta-stream.ts, OXE-520). */
  private readonly deltas: ThreadDeltaStream = new ThreadDeltaStream((id, event, generation) => this.applyEvent(id, event, generation),
    (id, messageId, generation): number => streamPosition(this.snapshots.get(id), messageId, generation),
    id => streamOwner(this.snapshots.get(id)))
  private readonly adapters = new Map<string, AgentConversationAdapter>()
  private readonly observations = new ThreadObservations()
  private readonly requests = new ThreadRequestRegistry()
  private readonly sessions = new ThreadSessionSupervisor()
  private readonly exports: ThreadExportService
  private readonly portable = new ThreadPortableService()
  private readonly checkpoints: ThreadCheckpointService
  private readonly permissions: ThreadPermissionStore
  private readonly policy: ThreadPolicy
  private readonly usage: ThreadUsageLedger
  /** Checkpoints and working-tree baselines of running turns. */
  private readonly turns: ThreadTurnTracker
  /** F4 places per conversation, from evidence (migration 095). */
  private readonly placeStore: ThreadPlaceStore
  /** F4 places, drift, place diff and read, cwd, panes and collisions (thread-place-observer.ts). */
  protected readonly placeObserver: ThreadPlaceObserver
  private readonly placeActions = new ThreadPlaceActions(() => this.db, id => this.places(id))
  private paneSource: () => ThreadPaneSource[] = () => []
  private terminalHost?: import('./side-chat-context').ThreadSideTerminalHost
  private hostsProxy?: { grant(origin: { conversationId: string }): { env: Record<string, string>; revoke(): void } }
  private readonly busy = new Set<string>()
  private readonly nativePageLoads = new Map<string, Promise<void>>()
  private readonly finalizing = new Set<string>()
  private readonly contextReads = new ContextReads()
  private readonly finalizationTasks = new Set<Promise<void>>()
  private stopping = false
  private readonly configuring = new Set<string>()
  /** Last provider event, message or connection per live adapter; drives idle suspension. */
  private readonly lastActivity = new Map<string, IdleActivity>()
  /** Live sessions holding "allow for the session" grants, which a restarted process would forget. */
  private readonly sessionGrants = new Set<string>()
  private readonly suspending = new Map<string, Promise<void>>()
  /** A send that is starting a turn and has not reserved the conversation as busy yet. */
  private readonly starting = new Set<string>()
  /** Stops sent while a turn is still starting, kept until the turn can be stopped (CHAT-2). */
  private readonly launches = new LaunchStops()
  /** Conversations whose running turn the user stopped to send a queued message: that stop does not pause the queue. */
  private readonly sendNowAfterStop = new Set<string>()
  /** Provider connections being opened, so two callers share one process instead of orphaning one. */
  private readonly connecting = new Map<string, { owner: string; promise: Promise<AgentConversationAdapter> }>()
  private readonly idleSweep: ReturnType<typeof setInterval>
  /** Daily retention pass for an app left open for days. */
  private readonly retentionSweep: ReturnType<typeof setInterval>
  constructor(private readonly db: AppDatabase,
    private readonly factory: (thread: ConversationThread, extraEnv?: Record<string, string>) => Promise<AgentConversationAdapter>,
    private readonly notifyChanged: (threadId: string, thread?: ConversationThread) => void,
    private readonly preflight?: (thread: ConversationThread) => Promise<void>,
    private readonly commandService?: {
      list(thread: ConversationThread, forceRefresh?: boolean): Promise<ThreadCommandCatalog>
      prepare(thread: ConversationThread, text: string): Promise<ThreadAgentInput>
      stop?(): Promise<void>
    }, private readonly nativeCli?: Pick<ThreadNativeCli, 'read'> & Partial<Pick<ThreadNativeCli, 'closeHistoryReader'>>,
    private readonly modelService?: Pick<ThreadModelService, 'list' | 'stop'>,
    private readonly attachmentStore?: ThreadAttachmentStore,
    private readonly stateReader?: ThreadStateReader,
    private readonly memoryEvent?: (snapshot: ThreadSnapshot, event: ThreadEvent) => void) {
    this.threadExistsStmt = db.prepare('SELECT 1 FROM conversation_threads WHERE id = ?'); this.history = new ThreadHistory(db)
    this.exports = new ThreadExportService((threadId, artifactId) => this.history.artifact(threadId, artifactId))
    this.checkpoints = new ThreadCheckpointService(db)
    this.turns = new ThreadTurnTracker(this.checkpoints, id => this.read(id), (id, event) => this.event(id, event),
      (id, turnId) => markUndoIncomplete(this.history, this.snapshots.get(id), turnId, this.notifyChanged))
    this.placeStore = new ThreadPlaceStore(db, this.checkpoints, (threadId, turnId, root) => this.turns.begin(threadId, turnId, root, 'Another checkout'), threadId => this.placeObserver.placesChanged(threadId))
    this.placeObserver = new ThreadPlaceObserver({ db, placeStore: this.placeStore, readThread: id => this.readThread(id), read: id => this.read(id), save: (snapshot, options) => this.save(snapshot, options),
      paneSources: () => this.paneSources(), isBusy: id => this.busy.has(id), isStarting: id => this.starting.has(id), beginCheckpoint: (id, turnId, root, label) => this.turns.begin(id, turnId, root, label) })
    this.permissions = new ThreadPermissionStore(db)
    this.policy = new ThreadPolicy(this.permissions, id => this.readThread(id).rootPath, (id, requestId, generation, response, beforeSend) => this.requests.resolve(id, requestId, generation, response, beforeSend))
    this.usage = new ThreadUsageLedger(db)
    try { this.permissions.prune() } catch { /* Audit retention is best effort. */ }
    try { pruneThreadData(db) } catch { /* Retention is best effort; nothing is lost by skipping it once. */ }
    runStartupRecovery({
      db, history: this.history, sessions: this.sessions, checkpoints: this.checkpoints,
      save: (snapshot, options, preserveUpdatedAt) => this.save(snapshot, options, preserveUpdatedAt),
      clearCached: id => this.snapshots.delete(id)
    })
    this.idleSweep = startIdleSweep(() => this.idleHost(), IDLE_SWEEP_MS)
    this.idleSweep.unref?.()
    this.retentionSweep = setInterval(() => { try { pruneThreadData(this.db) } catch { /* best effort */ } }, 24 * 60 * 60 * 1000)
    this.retentionSweep.unref?.()
  }
  /** Where this conversation worked: its root, then each worktree, checkout and outside folder the evidence named. */
  places(id: string): Promise<ThreadPlaces> { return this.placeObserver.places(id) }
  /** A15 (thread:place-drift-answer): Switch back (guarded, audited), Follow or Dismiss; see ThreadPlaceObserver. */
  answerPlaceDrift(id: string, placeId: string, answer: ThreadPlaceDriftAnswer): Promise<{ ok: true; place: ThreadPlace } | { ok: false; refusal: MainMessage }> { return this.placeObserver.answerPlaceDrift(id, placeId, answer) }
  /** A17 (thread:place-read, forbidden to MCP): one file of a place from tool evidence, read only and audited. */
  readPlaceFile(id: string, placeId: string, relativePath: string): Promise<ThreadPlaceReadResult> { return this.placeObserver.readPlaceFile(id, placeId, relativePath) }
  /** A14: one place's changes against its own base; an outside folder lists what was written. */
  placeDiff(id: string, placeId: string): Promise<ThreadPlaceDiff> { return this.placeActions.withMtimes(this.placeObserver.placeDiff(id, placeId)) }
  /** A14 Undo / Restore / Discard (person-only, never MCP): thread-place-actions.ts, audited per attempt. */
  placeUndo(id: string, placeId: string, input: ThreadPlaceUndoInput): Promise<ThreadPlaceUndoResult> { return this.placeActions.undo(id, placeId, input) }
  placeRestore(id: string, token: string): Promise<ThreadPlaceActionResult> { return this.placeActions.restore(id, token) }
  placeDiscard(id: string, placeId: string, input: { confirmed?: boolean }): Promise<ThreadPlaceActionResult> { return this.placeActions.discard(id, placeId, input) }
  /** A16: where a path the conversation named opens; `turnId` picks that turn's cwd, the default is the newest turn. */
  resolvePath(id: string, raw: string, at: { turnId?: string } = {}): Promise<ThreadPathResolution> { return this.placeObserver.resolvePath(id, raw, at) }
  /** The app's panes, for the places a pane works in; set once the pane registry is up. */
  configurePanes(source: () => ThreadPaneSource[]): void { this.paneSource = source }
  configureTerminal(host: import('./side-chat-context').ThreadSideTerminalHost): void { this.terminalHost = host }
  configureHostsProxy(proxy: { grant(origin: { conversationId: string }): { env: Record<string, string>; revoke(): void } }): void { this.hostsProxy = proxy }
  paneSources(): ThreadPaneSource[] { try { return this.paneSource() } catch { return [] } }
  /** A18 · the task's Terminal tab: panes whose newest known cwd is in one of its places; computed, never stored. */
  panes(id: string): Promise<ThreadPane[]> { return this.placeObserver.panes(id) }
  /** A54: files this conversation and another non-archived one both wrote and left dirty in the same checkout. */
  collisions(id: string): Promise<ThreadCollision[]> { return this.placeObserver.collisions(id) }
  /** Place classification options; `homeDir` stands in for the home folder. */
  configurePlaces(options: { homeDir?: string }): void { this.placeStore.configure(options) }
  /** Minutes without activity before an idle conversation's agent process is closed; 0 keeps it open. */
  idleSuspendMinutes(): number { return idleSuspendMinutes(this.db) }
  newConversationAccess(): ThreadAccess { return newConversationAccess(this.db) }
  setNewConversationAccess(access: unknown): ThreadAccess { return setNewConversationAccess(this.db, access) }
  setIdleSuspendMinutes(minutes: number): number { return setIdleSuspendMinutes(this.db, minutes) }
  /** Closes the agent process of conversations idle longer than the setting (see thread-idle). */
  suspendIdle(now = Date.now()): Promise<string[]> { return suspendIdle(this.idleHost(), now) }
  idleDiagnostics(now = Date.now()) { return idleDiagnostics(this.idleHost(), now) }
  private idleHost(): IdleHost {
    return {
      cached: id => this.snapshots.get(id),
      db: this.db,
      isStopping: () => this.stopping,
      adapters: this.adapters, activity: this.lastActivity, closing: this.suspending,
      holds: {
        running: this.busy, starting: { has: id => this.starting.has(id) || this.connecting.has(id) }, finalizing: this.finalizing, configuring: this.configuring,
        observing: this.observations, grant: this.sessionGrants
      },
      openRequests: (id, generation) => this.requests.list(id, generation).length,
      closeSession: (id, at) => this.sessions.close(id, at),
      read: id => this.read(id),
      save: (snapshot, options) => this.save(snapshot, options, true)
    }
  }
  list(filter?: string | string[]): ConversationThread[] { return this.history.listThreads(filter) }
  runningForClose() { return this.history.runningForClose() }
  create(context: ThreadCreateContext): ThreadSnapshot {
    const now = Date.now()
    const snapshot = createInitialThreadSnapshot(context, now)
    insertInitialThread(this.db, snapshot, now)
    this.snapshots.set(snapshot.thread.id, snapshot)
    this.snapshots.trim()
    this.changed(snapshot.thread.id, snapshot.thread)
    return snapshot
  }

  read(id: string): ThreadSnapshot {
    this.deltas.flush(id)
    const cached = this.snapshots.get(id)
    if (cached) {
      if (this.threadExistsStmt.get(id)) {
        this.snapshots.touch(id)
        return cached
      }
      // Deleted meanwhile: the history read below refuses it with thread.notFound.
      this.snapshots.delete(id)
    }
    const snapshot = this.history.read(id)
    const firstRepairedEvent = settleCompletedHistoryTools(snapshot.events)
    if (firstRepairedEvent < snapshot.events.length) this.history.persistFrom(snapshot, firstRepairedEvent)
    this.snapshots.set(id, snapshot)
    this.snapshots.touch(id)
    this.snapshots.trim()
    return snapshot
  }

  /** The thread without its events, for callers that only need its metadata or that it exists. */
  readThread(id: string): ConversationThread {
    // Explicit reads flush pending deltas. Stream routing must never call this path.
    this.deltas.flush(id)
    if (this.snapshots.has(id)) return this.read(id).thread
    return this.history.readThread(id) ?? this.read(id).thread
  }

  streamWorkspace(id: string): string {
    const thread = this.snapshots.get(id)?.thread ?? this.history.readThread(id)
    if (!thread) throw Error('Thread unavailable')
    return thread.workspaceId
  }

  /** Tool names and thread metadata without caching full history in memory. */
  readToolSummary(id: string): { thread: ConversationThread; tools: Array<{ id: string; name: string }> } {
    if (!this.snapshots.has(id)) return { thread: this.readThread(id), tools: this.history.readToolNames(id) }
    const snap = this.read(id)
    return { thread: snap.thread, tools: extractToolSummary(snap.events) }
  }
  readBackgroundSource(id: string): { thread: ConversationThread; events: ThreadEvent[] } {
    return this.snapshots.has(id) ? { thread: this.read(id).thread, events: this.read(id).events } : { thread: this.readThread(id), events: this.history.readBackgroundEvents(id) }
  }
  /** In-memory state of a conversation that no longer exists. */
  private forget(id: string): void {
    this.snapshots.delete(id)
    this.lastActivity.delete(id)
    this.sessionGrants.delete(id)
    this.sessions.forget(id)
    this.turns.forget(id)
    this.placeObserver.forget(id)
    this.placeActions.dropThread(id)
    this.deltas.discard(id)
    this.requests.invalidate(id)
  }

  readForRenderer(id: string, turnWindow?: 1): ThreadSnapshot {
    this.deltas.flush(id)
    const window = this.history.readWindow(id, undefined, turnWindow)
    settleCompletedHistoryTools(window.events)
    if (!window.thread.lastTurnStatus) window.thread.lastTurnStatus = window.turns?.at(-1)?.status
    repairRecoveredThreadTitle(window, () => this.read(id), thread => this.history.updateThreadMetadata(thread), () => this.changed(id))
    return window
  }

  /** Incremental counterpart of readForRenderer; a reset tells the caller to reread the window. */
  readSinceForRenderer(id: string, cursor: import('../../../../shared/types/thread').ThreadSyncCursor): import('../../../../shared/types/thread').ThreadDelta {
    const delta = this.history.readSince(id, cursor)
    if (delta.ok && !delta.thread.lastTurnStatus) delta.thread.lastTurnStatus = delta.turns.at(-1)?.status
    return delta
  }

  artifact(id: string, artifactId: string): import('../../../../shared/types/thread').ThreadArtifact {
    this.readThread(id)
    return this.history.artifact(id, artifactId)
  }

  async historyPage(id: string, before?: number, limit?: number, turnWindow?: 1): Promise<import('../../../../shared/types/thread').ThreadHistoryPage> {
    this.deltas.flush(id)
    if (before !== undefined && before <= 0 && !this.history.hasImportedBefore(id, before)) {
      let pending = this.nativePageLoads.get(id)
      if (!pending) {
        pending = this.loadNativePage(id)
        this.nativePageLoads.set(id, pending)
      }
      try { await pending } finally { if (this.nativePageLoads.get(id) === pending) this.nativePageLoads.delete(id) }
    }
    return this.history.page(id, before, limit, turnWindow)
  }

  private loadNativePage(id: string): Promise<void> { return loadNativeHistoryPages({ id, isStopping: () => this.stopping, read: tid => this.read(tid), nativeCli: this.nativeCli, db: this.db, history: this.history }) }
  exportPortable(id: string): string { return this.portable.serialize(this.history.readImported(id), this.history.artifacts(id)) }

  async observe(id: string, interruptedReference?: string): Promise<import('../../../../shared/types/thread').ThreadProviderObservation> {
    if (this.stopping) throw Error('Thread service is shutting down')
    return this.observations.observe(this.observeHost(), id, interruptedReference)
  }
  private observeHost(): ObserveHost {
    return { isStopping: () => this.stopping, read: id => this.read(id), adapter: id => this.adapters.get(id), stateReader: this.stateReader,
      isBusy: id => this.busy.has(id), release: id => { this.busy.delete(id) }, openRequests: (id, generation) => this.requests.list(id, generation).length,
      transaction: write => this.db.transaction(write)(), history: this.history, save: (snapshot, options) => this.save(snapshot, options),
      cache: (id, snapshot) => { this.snapshots.set(id, snapshot) }, changed: id => this.changed(id),
      finalizeRecovered: (id, turn) => {
        const capture = this.turns.hasBaseline(id)
        if (!capture && !this.turns.hasCheckpoints(turn.id)) return
        this.finalizing.add(id)
        trackFinalization(this.finalizationTasks, this.finalizeTurnThenDrain(id, turn.status as 'completed' | 'failed', turn.id, capture, false))
      } }
  }

  importPortable(targetId: string, input: string): ThreadSnapshot {
    const target = this.read(targetId)
    if (this.busy.has(targetId) || this.configuring.has(targetId)) throw Error('Finish the active operation before importing a conversation')
    const imported = this.portable.parse(input)
    if (imported.conversation.provider !== target.thread.provider) throw Error('Import the conversation into a project using the same provider')
    // An empty target (no events, no turns, no native session) takes the import itself; otherwise a new conversation does.
    const empty = !target.events.length && !(target.turns?.length) && !target.thread.nativeSessionId
    const snapshot = empty ? target : this.create({ workspaceId: target.thread.workspaceId, projectId: target.thread.projectId, rootPath: target.thread.rootPath, provider: target.thread.provider })
    applyPortableImport(snapshot, imported, Date.now())
    this.save(snapshot)
    this.history.importArtifacts(snapshot.thread.id, imported.artifacts)
    return snapshot
  }

  async attach(id: string, input: { name: string; mimeType: import('../../../../shared/types/thread').ThreadAttachment['mimeType']; data: ArrayBuffer | Uint8Array }): Promise<import('../../../../shared/types/thread').ThreadAttachment> {
    this.readThread(id)
    if (!this.attachmentStore) throw Error('Attachments are unavailable')
    return this.attachmentStore.add(id, input)
  }

  async removeAttachment(id: string, attachmentId: string): Promise<void> {
    if (!this.attachmentStore) throw Error('Attachments are unavailable')
    if (!attachmentInUse(this.read(id), attachmentId)) await this.attachmentStore.remove(id, attachmentId)
  }

  async projectDiff(id: string): Promise<import('../../../../shared/types/git').GitDiff> { return projectDiffAt(this.readThread(id), () => { this.readThread(id) }) }

  /** `accept` (the window's send, OXE-515): answers once the prompt is saved; a launch failure after it ends the turn in the conversation. */
  send(id: string, text: string, attachmentIds: string[] = [], origin?: ThreadSendOrigin, accept = false, review?: ReviewReservation): Promise<void> {
    return this.submit(id, text, attachmentIds, origin, accept, undefined, undefined, review)
  }

  private async submit(id: string, text: string, attachmentIds: string[], origin: ThreadSendOrigin | undefined, accept: boolean, continuedToolIds?: ReadonlySet<string>, queuedInputId?: string, review?: ReviewReservation): Promise<void> {
    if (this.stopping) throw new Error('Application is shutting down')
    assertThreadSend(this.readThread(id).provider, text, origin)
    if (this.configuring.has(id)) throw new Error('Configuration is already being updated')
    if (this.readThread(id).cliActive) throw Error('The native CLI already owns this conversation')
    // Decide queue or new turn before the first await; wait briefly for idle post-turn finalization instead of falsely queuing.
    const queue = this.busy.has(id) || this.starting.has(id)
    if (queue && (queuedInputId || review)) throw Error('Conversation is busy')
    if (!queue) this.starting.add(id)
    let done = false, accepted: (() => void) | undefined
    const acceptance = accept && !queue ? new Promise<void>(resolve => { accepted = resolve }) : undefined
    const run = (async () => { try {
      if (!queue && this.finalizing.has(id)) await this.turns.waitForFinalization(id)
      await this.sendReserved(id, text, attachmentIds, queue, origin, accepted, continuedToolIds, queuedInputId, review)
      done = true
    } finally {
      if (!queue) {
        this.starting.delete(id)
        // Input queued behind a slash command that ran without a turn still has to run. After a failure
        // the queue waits, as it always has, instead of failing every queued message in turn.
        if (done && !this.busy.has(id)) queueMicrotask(() => void this.drainQueue(id).catch(() => {}))
      }
    } })()
    return acceptance ? Promise.race([acceptance, run]) : run
  }

  private async sendReserved(id: string, text: string, attachmentIds: string[], queue: boolean, origin?: ThreadSendOrigin, accepted?: () => void, continuedToolIds?: ReadonlySet<string>, queuedInputId?: string, review?: ReviewReservation): Promise<void> {
    const attachments = attachmentIds.length ? await this.resolveAttachments(id, attachmentIds) : []
    recordRuntime('turn-submit', { thread: id, kind: 'thread' })
    const author = originAuthor(origin)
    if (queue) {
      const snapshot = this.read(id), adapter = this.adapters.get(id)
      await enqueueThreadInput({ id, text, attachmentIds, attachments, author, origin, snapshot, adapter, isBusy: this.busy.has(id), history: this.history,
        isCurrent: () => !this.stopping && this.read(id) === snapshot, isConnected: () => this.adapters.get(id) === adapter,
        save: (snap, options) => this.save(snap, continuedToolIds && options?.queueReservation ? { ...options, continuedToolIds } : options) })
      if (!this.busy.has(id) && !this.starting.has(id)) await this.drainQueue(id)
      return
    }
    if (isImmediateDesktopSlashCommand(this.read(id).thread.provider, text)) { await this.command(id, text); return }
    if (review) assertReviewRecipient(this.readThread(id), review)
    else this.failOver(id, undefined, true)
    const deferred = this.read(id).thread.pendingConfiguration
    if (deferred) await this.configure(id, deferred, this.read(id).thread.configurationRevision ?? 0)
    let snapshot = this.read(id)
    this.assertNativeSessionAvailable(id, snapshot.thread.provider, snapshot.thread.nativeSessionId)
    const measure = observeLaunch(snapshot.thread.provider)
    this.contextReads.invalidate(this.adapters.get(id))
    this.busy.add(id) // reserve before any asynchronous launch
    this.launches.begin(id)
    let input: ThreadAgentInput, mentioned: Awaited<ReturnType<typeof resolveMentionContext>>, brief: string
    let checking: Promise<unknown> | undefined, makeBrief: Briefing | undefined
    try {
      const preflight = this.preflight
      const prepared = await prepareTurnPrompt({
        id, snapshot, text, author, origin, accepted, review: !!review, commandService: this.commandService,
        preflight: preflight && (thread => traceAccount(measure, () => preflight(thread))),
        contextOptions: this.contextOptions(id)
      })
      ;({ input, mentioned, brief, checking, briefing: makeBrief } = prepared)
      snapshot = this.read(id)
      if (this.stopping) throw new Error('Application is shutting down')
    } catch (error) { this.busy.delete(id); this.launches.end(id); measure('failed'); throw error }
    measure('prepared')
    let turnId: string, operationId: string
    try {
      assertReviewRecipient(snapshot.thread, review)
      const start = recordTurnStart({
        snapshot, text, attachmentIds, attachments, mentionedFiles: mentioned.files, brief, origin, author, review
      })
      ;({ turnId, operationId } = start)
      this.save(snapshot, { eventsFrom: start.eventsFrom, operationId, startTurnId: turnId, queuedInputId, ...(continuedToolIds ? { continuedToolIds } : {}) })
    } catch (error) {
      // The cached snapshot was mutated in place. Retry from the committed history.
      this.snapshots.delete(id)
      this.busy.delete(id)
      this.launches.end(id)
      measure('failed')
      throw error
    }
    measure('persisted')
    accepted?.()
    try {
      // A14: restore tokens end at the conversation's next turn.
      this.placeActions.dropThread(id)
      // A15 read point: the turn's begin.
      this.placeObserver.queuePlaceRead(id)
      // Overlap repository baseline/checkpoint with adapter connection once preflight settles.
      void checking?.then(() => measure('checked'))
      const connect = () => traceConnection(measure, () => this.connectAdapter(id, snapshot.thread, false))
      const connecting = checking ? checking.then(err => err ? undefined : connect()) : connect()
      connecting.catch(() => undefined)
      const root = workingRootOf(snapshot.thread)
      const shared = accepted && makeBrief && root === snapshot.thread.rootPath ? threadGitBaseline(root) : undefined
      const baseline = this.turns.begin(id, turnId, root, text.trim().slice(0, 80), shared)
      const briefing = accepted ? makeBrief?.(shared) : undefined
      void briefing?.then(() => measure('briefed'))
      const [refused, lateBrief] = await Promise.all([checking, briefing, baseline.then(() => measure('baseline'))])
      measure('ready')
      if (refused) throw preflightFailure(refused) // after the window's answer: the turn fails, on authentication when that was it
      if (accepted && lateBrief) { input = { ...input, text: input.text + briefBlock(lateBrief) }; const held = this.read(id), at = briefOnPrompt(held.events, turnId, lateBrief); if (at >= 0) this.save(held, { eventsFrom: at }) }
      this.launches.check(id)
      this.event(id, { type: 'activity', id: `activity:${turnId}:connecting`, phase: 'connecting', at: Date.now() })
      const adapter = (await connecting) ?? await connect()
      measure('connected', adapter)
      this.launches.check(id)
      this.history.transitionOperation(id, operationId, 'sent')
      await traceConnection(measure, () => attachments.length
        ? adapter.send(input.text, input.skill, attachments) : adapter.send(input.text, input.skill))
      this.history.transitionOperation(id, operationId, 'acknowledged')
      if (review && this.read(id) === snapshot) recordReviewAck(snapshot, operationId, () => this.save(snapshot, { eventsFrom: snapshot.events.length, operationId }))
      measure('acknowledged')
      // A Stop the adapter could not act on while its process was starting: the turn is with the agent now.
      if (this.launches.end(id) && this.busy.has(id)) await adapter.interrupt().catch(() => undefined)
    } catch (error) {
      // The person stopped the turn while it was starting. That is a stopped turn, not a failure to run the agent.
      const stopped = this.launches.end(id)
      measure(stopped ? 'cancelled' : 'failed')
      const failure = normalizeLaunchFailure(error)
      if (this.busy.has(id)) this.event(id, stopped ? { type: 'completed', status: 'interrupted' } : { type: 'completed', status: 'failed', error: failure.message, errorCode: failure.code, failure })
      const adapter = this.adapters.get(id)
      this.adapters.delete(id)
      await adapter?.dispose().catch(() => {})
      if (stopped) { this.history.transitionOperation(id, operationId, 'cancelled', 'Stopped before the agent started'); return }
      this.history.transitionOperation(id, operationId, 'failed', failure.message)
      throw wrapLaunchError(error, failure)
    }
  }

  hasRunning(provider: ConversationThread['provider']): boolean {
    return [...this.busy].some(id => { try { return this.read(id).thread.provider === provider } catch { return false } })
  }
  async refreshAccounts(provider: ConversationThread['provider']): Promise<void> {
    for (const [id, adapter] of this.adapters) {
      if (this.busy.has(id)) continue
      try { if (this.read(id).thread.provider !== provider) continue } catch { /* deleted */ }
      this.adapters.delete(id); await adapter.dispose().catch(() => {})
      try { const snapshot = this.read(id); snapshot.thread.connection = this.sessions.close(id); this.save(snapshot, { eventsFrom: snapshot.events.length }) } catch { /* deleted */ }
    }
  }

  async interrupt(id: string): Promise<void> {
    recordRuntime('turn-interrupt', { thread: id })
    this.readThread(id)
    const adapter = this.adapters.get(id)
    // A Stop for a turn that is still starting is kept, and the launch applies it; an agent already starting is told now.
    if (this.launches.request(id)) { await adapter?.interrupt().catch(() => undefined); return }
    if (!adapter) throw new Error('Thread has no live execution')
    const stopping = adapter.interrupt()
    // OXE-577: a provider that shows the turn stopped at once (Codex) answers the window now; its confirmation goes on.
    if (!this.busy.has(id)) { void stopping.catch(() => undefined); return }
    await stopping
  }

  /** Per-file standing of a turn's changes, for review (pending / reverted / modified). */
  async turnFiles(id: string, turnId: string): Promise<import('./thread-checkpoints').CheckpointFileStatus[]> {
    this.readThread(id)
    const checkpoint = this.checkpoints.forTurn(id, turnId)
    return checkpoint ? this.checkpoints.fileStates(id, checkpoint.id) : []
  }

  /** Batched per-file standing of multiple turns' changes in one SQLite query + hash pass. */
  async turnsFiles(id: string, turnIds: string[]): Promise<Record<string, import('./thread-checkpoints').CheckpointFileStatus[]>> {
    this.readThread(id)
    return this.checkpoints.turnsFileStates(id, turnIds)
  }

  /** Undoes one file of a finished turn. Refused while a turn or configuration owns the conversation. */
  undoTurnFile(id: string, turnId: string, path: string): Promise<void> { return this.undoTurnChange(id, turnId, cpId => this.checkpoints.restoreFile(id, cpId, path), `Undid ${path}`) }

  /** The change blocks one turn made to a file, for keep/undo review. */
  async turnFileHunks(id: string, turnId: string, path: string): Promise<ThreadFileHunk[]> {
    this.readThread(id)
    const checkpoint = this.checkpoints.forTurn(id, turnId)
    return checkpoint ? this.checkpoints.fileHunks(id, checkpoint.id, path) : []
  }

  /** Undoes one change block of a finished turn. Refused while a turn or configuration owns the conversation. */
  undoTurnHunk(id: string, turnId: string, path: string, hunkId: string): Promise<void> { return this.undoTurnChange(id, turnId, cpId => this.checkpoints.restoreHunk(id, cpId, path, hunkId), `Undid one change in ${path}`) }

  private async undoTurnChange(id: string, turnId: string, restore: (checkpointId: string) => Promise<unknown>, summary: string): Promise<void> {
    this.readThread(id)
    if (this.busy.has(id) || this.configuring.has(id) || this.finalizing.has(id)) throw Error('Finish the active operation before undoing changes')
    const checkpoint = this.checkpoints.forTurn(id, turnId)
    if (!checkpoint) throw Error('No checkpoint exists for this turn')
    await restore(checkpoint.id)
    this.audit(id, { action: 'undo-file', actor: 'user', summary })
    this.changed(id)
  }

  /** Stops one running background task of the conversation's provider session. */
  async stopTask(id: string, taskId: string): Promise<void> {
    await stopRunningTask(this.adapters.get(id), this.read(id).events, taskId)
  }

  async approve(id: string, requestId: string, decision: 'accept' | 'decline'): Promise<void> { await this.respond(id, requestId, { decision }) }

  async respond(id: string, requestId: string, response: ThreadRequestResponse, listedGeneration?: number): Promise<ThreadRequest | undefined> {
    const snapshot = this.read(id), generation = snapshot.thread.generation ?? 1
    if (listedGeneration !== undefined && listedGeneration !== generation) throw new ThreadRequestRefusalError('staleGeneration', 'Request belongs to an older conversation generation')
    const adapter = this.adapters.get(id)
    if (!adapter) throw new ThreadRequestRefusalError('notPending', 'Request has no live execution')
    const request = this.requests.list(id, generation).find(value => value.id === requestId); assertSessionAllowed(request, response)
    // OXE-531: "allow in this session" of an approval is OXESpace's grant for this conversation; the agent hears "accept".
    const grantSession = response.scope === 'session' && request?.kind === 'approval' ? this.policy.sessionGrant(id, request, response) : undefined
    if (grantSession) response = { decision: 'accept' }
    const accepting = response.decision === 'accept' || response.decision === 'acceptForSession'
    let confirm: (() => void) | undefined
    if (adapter.respondRequest) {
      await this.requests.resolve(id, requestId, generation, response, () => {
        if (request && (accepting || response.permissions)) {
          confirm = this.policy.reserveGrant(id, request, grantSession ? { ...response, scope: 'session' } : response,
            { action: 'approval', actor: 'user', summary: approvalAuditSummary(request, response, grantSession) })
        }
      })
    } else {
      if (accepting) {
        const approval = snapshot.events.find(event => event.type === 'approval' && event.id === requestId)
        if (approval?.type !== 'approval' || snapshot.events.some(event => event.type === 'approval-resolved' && event.id === requestId)) {
          throw new ThreadRequestRefusalError('notPending', 'Approval is no longer pending')
        }
        confirm = this.policy.reserveGrant(id, { id: requestId, generation, command: approval.detail }, response,
          { action: 'approval', actor: 'user', summary: 'Allowed ' + approval.title })
      }
      await adapter.approve(requestId, accepting ? 'accept' : 'decline')
    }
    confirm?.()
    this.lastActivity.set(id, { at: Date.now(), source: 'response' }); grantSession?.()
    if (response.decision === 'acceptForSession') this.sessionGrants.add(id)
    if (!confirm && request && (request.kind === 'approval' || request.kind === 'permissions')) {
      this.audit(id, { action: 'approval', actor: 'user', summary: approvalAuditSummary(request, response, grantSession) })
    }
    return request
  }

  async steer(id: string, text: string, attachmentIds: string[] = [], origin?: ThreadSendOrigin): Promise<void> {
    assertThreadSend(this.readThread(id).provider, text, origin)
    const snapshot = this.read(id), adapter = this.adapters.get(id)
    if (!this.busy.has(id) || !adapter?.steer) throw Error('This provider cannot steer the current turn')
    const attachments = await this.resolveAttachments(id, attachmentIds)
    const mentioned = text.trim().startsWith('/') ? { block: '', files: [] } : await resolveMentionContext(workingRootOf(snapshot.thread), text, this.contextOptions(id)).catch(() => ({ block: '', files: [] }))
    const author = originAuthor(origin)
    const turn = snapshot.turns?.at(-1)
    await adapter.steer(wrapTeammateText(author, text) + (mentioned.block || ''), attachments)
    if (turn && attachmentIds.length) turn.attachmentIds = [...new Set([...(turn.attachmentIds ?? []), ...attachmentIds])]
    const eventsFrom = snapshot.events.length
    snapshot.events.push({ type: 'message', id: randomUUID(), role: 'user', phase: 'steer', turnId: turn?.id, text, ...(attachments.length ? { attachments: stripAttachmentPaths(attachments) } : {}), ...(mentioned.files.length ? { context: mentioned.files } : {}), ...(author ? { author } : {}) })
    this.save(snapshot, { eventsFrom, ...(turn?.operationId ? { operationId: turn.operationId } : {}) })
  }

  updateQueued(id: string, itemId: string, text: string): Promise<void> { return updateQueued(this.queueHost(), id, itemId, text) }
  deleteQueued(id: string, itemId: string, preserveAttachments = false): Promise<void> { return deleteQueued(this.queueHost(), id, itemId, preserveAttachments) }
  /** Sends a finished turn's prompt again, optionally after undoing its file changes (see thread-retry). */
  retryTurn(id: string, turnId: string, options: { restoreFiles?: boolean } = {}): Promise<{ restoredFiles: number }> { return retryTurn(this.retryHost(), id, turnId, options) }
  /** Edits the latest prompt: the text goes as the next turn and the edited turn is marked (OXE-167, see thread-retry). */
  editPrompt(id: string, turnId: string, text: string, options: { restoreFiles?: boolean } = {}): Promise<{ restoredFiles: number }> { return editPrompt(this.retryHost(), id, turnId, text, options) }
  private contextOptions(id: string) { return { threadId: id, db: this.db, terminal: this.terminalHost, listThreadPanes: () => this.panes(id).catch(() => []), isAllowedPane: (paneId: string) => Boolean(this.db.prepare('SELECT 1 FROM panes WHERE id = ?').get(paneId)) } }

  private retryHost(): RetryHost {
    return {
      checkpoints: this.checkpoints,
      isStopping: () => this.stopping,
      isActive: id => this.busy.has(id) || this.starting.has(id) || this.finalizing.has(id) || this.configuring.has(id),
      isFinalizing: id => this.finalizing.has(id),
      settleFinalization: async () => { await Promise.allSettled([...this.finalizationTasks]) },
      read: id => this.read(id),
      changed: id => this.changed(id),
      audit: (id, entry) => this.audit(id, entry),
      send: (id, text, attachmentIds) => this.send(id, text, attachmentIds),
      saveTurns: (snapshot, turnsFrom) => { this.history.write(snapshot, { eventsFrom: snapshot.events.length, turnsFrom }); this.changed(snapshot.thread.id) }
    }
  }

  /** Runs the plan of the latest Plan turn: Plan → Agent, then the run text as the next turn (see thread-plan-execute). */
  executePlan(id: string, turnId: string): Promise<void> { return executePlan(this.planHost(), id, turnId) }

  private planHost(): PlanExecuteHost {
    const retry = this.retryHost()
    return {
      isStopping: retry.isStopping, isActive: retry.isActive, isFinalizing: retry.isFinalizing, settleFinalization: retry.settleFinalization,
      read: id => this.read(id),
      configure: (id, input, revision) => this.configure(id, input, revision),
      audit: (id, entry) => this.audit(id, entry),
      send: (id, text, origin) => this.send(id, text, [], origin),
      language: () => mainLanguage()
    }
  }

  /** Clears a pause and lets the queue continue from its first waiting item. */
  resumeQueue(id: string): Promise<void> { return resumeQueue(this.queueHost(), id) }
  /** Moves one waiting item to the front and sends it, stopping a running turn first. */
  sendQueuedNow(id: string, itemId: string): Promise<void> { return sendQueuedNow(this.queueHost(), id, itemId) }
  steerQueued(id: string, itemId: string): Promise<void> { return steerQueued(this.queueHost(), id, itemId) }
  reorderQueued(id: string, itemIds: string[]): Promise<void> { return reorderQueued(this.queueHost(), id, itemIds) }

  pin(id: string, pinned: boolean): void { this.patch(id, thread => { thread.pinned = pinned }) }
  /** T40: kept through the close of PR `prNumber` (data_json, no column); each once, the latest 20. */
  keepAfterPr(id: string, prNumber: number): void { this.patch(id, thread => { thread.keptAfterPr = [...new Set([...(thread.keptAfterPr ?? []), prNumber])].slice(-20) }) }
  setLinkedPrs(id: string, linkedPrs: import('../../../../shared/types/thread').ThreadLinkedPr[]): void { this.patch(id, thread => { thread.linkedPrs = linkedPrs }) }
  private patch(id: string, change: (thread: ThreadSnapshot['thread']) => void): void { const snapshot = this.read(id); change(snapshot.thread); this.save(snapshot, { eventsFrom: snapshot.events.length }) }

  commands(id: string, forceRefresh = false): Promise<ThreadCommandCatalog> { return this.commandService?.list(this.readThread(id), forceRefresh) ?? Promise.resolve({ commands: [] }) }
  models(id: string, refresh = false): Promise<ThreadModelCatalog> {
    return this.modelService ? this.modelService.list(this.readThread(id), refresh) : Promise.reject(Error('Model discovery is unavailable. Restart the updated application.'))
  }

  async configure(id: string, input: ThreadConfiguration, revision: number): Promise<ThreadSnapshot> {
    if (this.stopping || this.configuring.has(id)) throw Error('Configuration is already being updated')
    this.configuring.add(id)
    try {
      let snapshot = this.read(id)
      const { before, configuration } = await resolveNextConfiguration({ snapshot, input, revision, fetchModels: () => this.models(id) })
      snapshot = this.read(id)
      if (this.stopping) throw Error('Application is shutting down')
      if (this.busy.has(id)) snapshot.thread.pendingConfiguration = configuration
      else snapshot = await applyConfiguredAdapter({ id, input, before, configuration, snapshot, adapters: this.adapters, read: tid => this.read(tid) })
      snapshot.thread.configurationRevision = revision + 1
      this.save(snapshot, { eventsFrom: snapshot.events.length })
      const summary = configurationAuditSummary(before, configuration, this.busy.has(id))
      if (summary) this.audit(id, { action: 'configuration', actor: 'user', summary })
      return snapshot
    } finally { this.configuring.delete(id) }
  }

  async recover(id: string): Promise<void> {
    if (this.busy.has(id) || this.configuring.has(id)) throw Error('Finish the active operation before recovery')
    this.configuring.add(id)
    try {
      const snapshot = this.read(id)
      await applyNativeRecovery({ id, snapshot, nativeCli: this.nativeCli, history: this.history })
      this.save(snapshot)
    } finally { this.configuring.delete(id) }
  }

  command(id: string, text: string): Promise<ThreadCommandResult> { return runThreadCommand(this.commandHost(), id, text) }

  private commandHost(): CommandHost {
    return {
      db: this.db, history: this.history, exports: this.exports, checkpoints: this.checkpoints, nativeCli: this.nativeCli,
      read: id => this.read(id),
      save: (snapshot, options) => this.save(snapshot, options, true),
      create: context => this.create(context),
      configure: (id, input, revision) => this.configure(id, input, revision),
      interrupt: id => this.interrupt(id),
      send: (id, text) => this.send(id, text),
      sendContinuation: (id, text, ids) => this.submit(id, text, [], undefined, false, ids),
      connectAdapter: (id, thread) => this.connectAdapter(id, thread),
      assertNativeSessionAvailable: (id, provider, nativeSessionId) => this.assertNativeSessionAvailable(id, provider, nativeSessionId),
      adapterCapabilities: id => this.adapters.get(id)?.capabilities,
      sessionChats: id => sessionChatIds(this.sessionHost(), id),
      isBusy: id => this.busy.has(id),
      isConfiguring: id => this.configuring.has(id),
      withConfiguring: async (id, run) => {
        this.configuring.add(id)
        try { return await run() } finally { this.configuring.delete(id) }
      },
      disposeAdapter: async id => { const adapter = this.adapters.get(id); this.adapters.delete(id); this.policy.endSession(id); await adapter?.dispose() },
      deleteThread: async id => {
        this.db.prepare('DELETE FROM conversation_threads WHERE id = ?').run(id)
        this.forget(id)
        await this.attachmentStore?.removeThread(id)
        this.changed(id)
      }
    }
  }

  /** OXE-170: what the session model (thread-sessions.ts) reads and writes through. */
  protected sessionHost(): SessionHost { return { db: this.db, cached: id => this.snapshots.get(id), read: id => this.read(id), save: (snapshot, options) => this.save(snapshot, options), create: context => this.create(context) } }
  async stop(): Promise<void> {
    this.snapshots.close()
    this.deltas.flushAll()
    this.stopping = true
    clearInterval(this.idleSweep)
    clearInterval(this.retentionSweep)
    const observations = this.observations.stop()
    await this.stateReader?.stop()
    await this.nativeCli?.closeHistoryReader?.()
    await Promise.allSettled([...this.nativePageLoads.values()])
    await Promise.resolve() // let already scheduled turn finalizers register before closing the database
    await Promise.allSettled([...this.finalizationTasks])
    await this.commandService?.stop?.()
    await this.modelService?.stop()
    settleBusyThreadsOnShutdown({ busyIds: this.busy, read: id => this.read(id), history: this.history, save: snapshot => this.save(snapshot) })
    this.busy.clear()
    this.finalizing.clear()
    this.turns.clear()
    for (const id of this.adapters.keys()) {
      try { const snapshot = this.read(id); snapshot.thread.connection = this.sessions.close(id); this.save(snapshot, { eventsFrom: snapshot.events.length }) } catch { /* deleted */ }
    }
    await Promise.allSettled([...this.suspending.values(), ...[...this.adapters.values()].map(adapter => adapter.dispose())])
    await observations
    this.adapters.clear()
    for (const row of this.db.prepare('SELECT id FROM conversation_threads').all() as { id: string }[]) this.requests.invalidate(row.id)
  }

  private event(id: string, event: ThreadEvent, generation?: number): void {
    if (this.stopping) return
    const owner = this.snapshots.get(id)
    if (owner && generation !== undefined && generation !== (owner.thread.generation ?? 1)) return
    event = compatibleEvent(event)
    if (!validThreadEvent(event) || (event.type === 'request' && event.request.state !== 'pending')) {
      recordRuntime('event-rejected', { thread: id, kind: 'invalid-event', state: 'ignored' })
      return
    }
    if (event.type === 'tool' && event.reconcileOnly) {
      // A settled conversation may have been evicted while the adapter was alive.
      if (!owner && !this.threadExistsStmt.get(id)) return
      const snapshot = owner ?? this.read(id)
      if (snapshot.thread.provider !== 'codex' || generation !== (snapshot.thread.generation ?? 1)) return
      const slot = reconcileToolResult(snapshot, event)
      if (slot !== undefined) this.save(snapshot, { eventsFrom: slot })
      return
    }
    providerActivity(this.lastActivity, id, event.type)
    if (event.type === 'delta' && event.offset === undefined) {
      if (!this.deltas.has(id) && !this.threadExistsStmt.get(id)) { this.applyEvent(id, event); return }
      this.deltas.push(id, event, generation)
      return
    }
    this.deltas.flush(id)
    this.applyEvent(id, event, generation)
  }

  private storeContext(id: string, report: ThreadContextReport): void {
    persistContext(report, () => this.read(id), (snapshot, options) => this.save(snapshot, options))
  }

  private storeCost(id: string, turn: Extract<ThreadEvent, { type: 'turn-cost' }>): void {
    try {
      applyTurnCostAndUsage({ id, snapshot: this.read(id), turn, now: Date.now(), save: (snapshot, options) => this.save(snapshot, options), usage: this.usage })
    } catch { /* Thread may have been deleted while the provider was reporting. */ }
  }

  /** Reads the provider's context report; only while idle, and a failure keeps the previous report. */
  async contextUsage(id: string): Promise<ThreadContextReport | null> {
    const adapter = this.adapters.get(id)
    return this.contextReads.read(adapter, {
      wait: this.finalizing.has(id) ? this.turns.waitForFinalization(id) : undefined,
      current: () => !this.stopping && this.adapters.get(id) === adapter,
      busy: () => this.busy.has(id) || this.finalizing.has(id),
      previous: () => this.readThread(id).contextReport ?? null,
      store: report => this.storeContext(id, report)
    })
  }

  /** OXE-520: the window's live feed of streamed text (thread:stream). */
  configureStream(listener: (threadId: string, chunks: ThreadStreamChunk[], owner?: string) => void): void { this.deltas.setLive(listener) }

  private applyEvent(id: string, event: ThreadEvent, generation?: number): void {
    if (this.stopping) return
    let snapshot: ThreadSnapshot
    try { snapshot = this.read(id) } catch {
      this.busy.delete(id)
      const adapter = this.adapters.get(id)
      this.adapters.delete(id)
      void adapter?.dispose().catch(() => {})
      return
    }
    if (generation !== undefined && generation !== (snapshot.thread.generation ?? 1)) return
    if (event.type === 'completed' && !acceptsCompletion(snapshot, event)) return
    if (event.type === 'delta' && event.offset !== undefined) {
      const turn = snapshot.turns?.at(-1)
      const ready = this.deltas.ordered(turn ?? snapshot, event, streamPosition(snapshot, event.id))
      if (!ready) return
      event = ready
    }
    if (event.type === 'context-usage') { this.storeContext(id, event.report); return }
    if (event.type === 'turn-cost') { this.storeCost(id, event); return }
    if (event.type === 'location') { this.placeObserver.storeLocation(id, event.cwd); return }
    this.placeObserver.collectPlaceEvidence(id, snapshot, event)
    this.placeObserver.trackPlaceHeads(id, event)
    recordEventDiagnostic(id, snapshot, event, generation, tid => this.deltas.sinceText(tid))
    if (event.type === 'connection-closed') {
      this.observations.invalidate(id, snapshot.thread)
      snapshot.thread.connection = this.sessions.close(id, event.at)
      this.save(snapshot, { eventsFrom: snapshot.events.length })
      return
    }
    if (event.type === 'native-signal') {
      if (event.at <= (snapshot.thread.connection?.lastNativeSignalAt ?? -1)) return
      this.observations.invalidate(id, snapshot.thread)
      snapshot.thread.connection = this.sessions.nativeSignal(id, event.at)
      this.save(snapshot, { eventsFrom: snapshot.events.length })
      return
    }
    // Side effects the reducer depends on run first, in the original order.
    prepareRequestEvent({ id, snapshot, event, adapter: this.adapters.get(id), policy: this.policy, requests: this.requests, emitEvent: (tid, ev, gen) => this.event(tid, ev, gen) })
    const endingTurn = event.type === 'completed' ? snapshot.turns?.at(-1) : undefined
    const needsVerifiedDiff = event.type === 'completed' && this.turns.hasBaseline(id)
    const needsCheckpoint = Boolean(endingTurn && this.turns.hasCheckpoints(endingTurn.id))
    // A background agent's prompt outlives the turn: its agent still runs and waits for the person (OXE-585).
    const invalidated = event.type === 'completed' ? this.requests.invalidate(id, event.status === 'completed' ? 'expired' : 'cancelled', request => Boolean(request.taskId)) : []

    const result = reduceThreadEvent(snapshot, event, {
      now: () => Date.now(),
      pendingRequestCount: () => this.requests.list(id, snapshot.thread.generation ?? 1).length,
      invalidated,
      needsVerifiedDiff,
      needsCheckpoint
    })
    // Lists read the thread, not its events: keep there whether background work still runs.
    let save = result.save
    if (save) this.observations.invalidate(id, snapshot.thread)
    if (event.type === 'subagent' && syncBackgroundSummary(snapshot)) save ??= { eventsFrom: snapshot.events.length }
    this.runEffects(id, snapshot, event, result.before)
    if (save) this.save(snapshot, save)
    this.runEffects(id, snapshot, event, result.after)
    // Before the queue drains (a microtask the effects just scheduled): a turn the provider refused before it did
    // any work moves to a backup model and runs again first.
    if (event.type === 'completed' && event.status === 'failed' && snapshot.thread.status === 'failed') this.failOver(id, event.failure)
    if (event.type === 'request' && event.request.policy && event.request.policy.decision !== 'ask' && this.adapters.get(id)?.respondRequest) {
      // After the adapter has finished announcing the request (Claude emits `approval` right after it).
      const request = event.request
      queueMicrotask(() => { void this.applyPolicy(id, request) })
    }
  }

  private async applyPolicy(id: string, request: ThreadRequest): Promise<void> {
    await this.policy.apply(id, request)
    if (!this.requests.list(id, request.generation).some(item => item.id === request.id)) return
    const snap = this.snapshots.get(id)
    if (snap && snap.thread.status !== 'approval') { snap.thread.status = 'approval'; this.save(snap, { eventsFrom: snap.events.length }, true) }
  }

  /** Sets the ordered backup models of a conversation (at most 8). An empty list turns failover off. */
  setBackupModels(id: string, value: unknown): ThreadSnapshot {
    const snapshot = this.read(id)
    setBackupModels(snapshot.thread, value)
    this.save(snapshot, { eventsFrom: snapshot.events.length })
    return snapshot
  }

  /** Moves a conversation to a backup after a refused turn, or back to its original choice before the next turn. */
  private failOver(id: string, failure?: ThreadFailure, back = false): void {
    let snapshot: ThreadSnapshot
    try { snapshot = this.read(id) } catch { return }
    const move = back ? returnMove(snapshot) : failoverMove(snapshot, failure)
    if (!move) return
    // The next start runs on the new provider, account or model: the old process goes.
    const adapter = this.adapters.get(id)
    this.adapters.delete(id)
    void adapter?.dispose().catch(() => {})
    this.save(move.snapshot, { eventsFrom: move.eventsFrom })
    recordRuntime('model-switch', { thread: id, kind: move.kind, state: move.state })
  }

  /** Records a decision; auditing never interrupts the action it describes. */
  private audit(id: string, entry: Omit<ThreadAuditEntry, 'id' | 'at' | 'threadId' | 'projectRoot'>): void { this.policy.audit(id, entry) }

  /** Rules that answer this conversation's approvals: its project's and the global ones. */
  permissionRules(id: string): ThreadPermissionRule[] { return this.policy.rules(id) }

  addPermissionRule(id: string, input: Parameters<ThreadPolicy['addRule']>[1]): ThreadPermissionRule { return this.policy.addRule(id, input) }

  removePermissionRule(id: string, ruleId: string): void { this.policy.removeRule(id, ruleId) }
  usageSummary(id: string, options: { scope?: 'thread' | 'project' | 'all'; days?: number } = {}): ThreadUsageSummary {
    const thread = this.readThread(id)
    const scope = options.scope ?? 'project'
    return this.usage.summary({ scope, threadId: id, projectRoot: thread.rootPath, days: options.days })
  }

  /** Saved events of a conversation, newest matches read first and returned oldest first, for the debug inspector. */
  async debugEvents(id: string, options: { filter?: string; before?: number; limit?: number } = {}): Promise<ThreadDebugPage> {
    this.readThread(id)
    return this.history.searchDebugEvents(id, options)
  }

  autoApproveReads(): boolean { return this.policy.autoApproveReads() }
  setAutoApproveReads(enabled: boolean): boolean { return this.policy.setAutoApproveReads(enabled) }
  auditLog(id: string, options: { scope?: 'thread' | 'project'; before?: number; limit?: number } = {}): ThreadAuditEntry[] { return this.policy.auditLog(id, options) }

  /** Executes reducer effects; the only place event handling touches ownership, history and timers. */
  private runEffects(id: string, snapshot: ThreadSnapshot, event: ThreadEvent, effects: KernelEffect[]): void {
    for (const effect of effects) {
      switch (effect.kind) {
        case 'busy-add': this.busy.add(id); break
        case 'busy-delete': this.busy.delete(id); break
        case 'finalizing-add': this.finalizing.add(id); break
        case 'operation': this.history.transitionOperation(id, effect.operationId, effect.state, effect.error, snapshot.turns?.at(-1)); break
        case 'refresh-capabilities': {
          const adapter = this.adapters.get(id)
          if (adapter) snapshot.thread.capabilities = threadCapabilityManifest(snapshot.thread.provider, adapter.capabilities, snapshot.thread.connection?.state === 'connected', adapter.evidence, snapshot.thread)
          break
        }
        case 'finalize': queueMicrotask(() => trackFinalization(this.finalizationTasks,
          this.finalizeTurnThenDrain(id, effect.status, effect.turnId, effect.captureDiff))); break
        case 'drain': queueMicrotask(() => void this.drainQueue(id)); break
        case 'refresh-context': queueMicrotask(() => void this.contextUsage(id)); break
        case 'memory-event': this.memoryEvent?.(snapshot, event); break
      }
    }
  }

  private save(snapshot: ThreadSnapshot, options?: ThreadHistoryWriteOptions, preserveUpdatedAt = false): void {
    persistSnapshot(this.history, this.snapshots, snapshot, options, preserveUpdatedAt)
    this.changed(snapshot.thread.id, snapshot.thread)
  }

  private resolveAttachments(id: string, attachmentIds: string[]): Promise<import('../../../../shared/types/thread').ThreadAttachment[]> {
    if (!attachmentIds.length) return Promise.resolve([])
    if (!this.attachmentStore) return Promise.reject(Error('Attachments are unavailable'))
    return this.attachmentStore.resolve(id, attachmentIds)
  }

  private async releaseAttachments(id: string, attachmentIds: string[]): Promise<void> {
    const store = this.attachmentStore
    if (!store || !attachmentIds.length) return
    const snapshot = this.read(id)
    const unused = attachmentIds.filter(key => !attachmentInUse(snapshot, key))
    await Promise.allSettled(unused.map(key => store.remove(id, key)))
  }

  private async finalizeTurnThenDrain(id: string, status: 'completed' | 'interrupted' | 'failed', turnId: string | undefined, captureDiff: boolean, drain = true): Promise<void> {
    try { await this.turns.finalize(id, status, turnId, captureDiff, () => { this.finalizing.delete(id) }) }
    finally { this.finalizing.delete(id); if (drain) await this.drainQueue(id) }
  }

  private connectAdapter(id: string, thread: ConversationThread, runPreflight = true): Promise<AgentConversationAdapter> {
    return connectAdapterOnce(this.connecting, {
      id, thread, runPreflight, suspending: this.suspending, adapters: this.adapters, lastActivity: this.lastActivity,
      sessionGrants: this.sessionGrants, sessions: this.sessions, isStopping: () => this.stopping,
      assertNativeSessionAvailable: () => this.assertNativeSessionAvailable(id, thread.provider, thread.nativeSessionId),
      preflight: this.preflight, hostsProxy: this.hostsProxy, factory: this.factory, current: () => this.readThread(id),
      read: tid => this.read(tid), save: (snapshot, options) => this.save(snapshot, options),
      onEvent: (tid, event, generation) => this.event(tid, event, generation)
    })
  }

  private drainQueue(id: string): Promise<void> { return drainQueue(this.queueHost(), id) }
  private queueHost(): QueueHost {
    return {
      isStopping: () => this.stopping, isBusy: id => this.busy.has(id), adapter: id => this.adapters.get(id),
      blocksDrain: id => this.busy.has(id) || this.finalizing.has(id) || this.configuring.has(id) || this.starting.has(id),
      waitForFinalization: id => this.turns.waitForFinalization(id),
      setBusy: (id, busy) => { if (busy) this.busy.add(id); else this.busy.delete(id) },
      markSendNowAfterStop: (id, marked) => { if (marked) this.sendNowAfterStop.add(id); else this.sendNowAfterStop.delete(id) },
      takeSendNowAfterStop: id => this.sendNowAfterStop.delete(id), read: id => this.read(id), save: (s, o) => this.save(s, o),
      transitionOperation: (id, op, st, r) => { this.history.transitionOperation(id, op, st, r) },
      resolveAttachments: (id, a) => this.resolveAttachments(id, a), releaseAttachments: (id, a) => this.releaseAttachments(id, a),
      send: (id, t, a, origin, claim) => this.submit(id, t, a, origin, this.readThread(id).provider === 'codex', undefined, claim), interrupt: id => this.interrupt(id),
      beginTurn: (id, turnId, thread, label, baseline) => this.turns.begin(id, turnId, workingRootOf(thread), label, baseline)
    }
  }

  private readonly assertNativeSessionAvailable = nativeSessionGuard(this.busy, this.connecting, this.adapters, id => this.readThread(id))
}
