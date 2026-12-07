import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db'
import type { AgentConversationAdapter, ConversationThread, ThreadAgentInput, ThreadCommandCatalog, ThreadEvent, ThreadSnapshot, ThreadRequest, ThreadRequestResponse, ThreadQueuedInput, ThreadContextReport, ThreadAuditEntry, ThreadFileHunk, ThreadPermissionRule, ThreadUsageSummary, ThreadDebugPage, ThreadModelCatalog, ThreadConfiguration, ThreadCommandResult } from '../../../../shared/types/thread'
import type { ThreadNativeCli } from './thread-cli'
import { backgroundSummary } from '../../../../shared/threadBackground'
import type { ThreadModelService } from './thread-models'
import { hasDesktopCommand } from '../../../../shared/threadDesktopCommands'
import { blocksThreadInput, PARTIAL_NATIVE_HISTORY_NOTICE } from '../../../../shared/threadHistoryNotice'
import { formatNativeUserText, taskNotification } from '../../../../shared/native-session-text'
import { assertThreadMessage, THREAD_PROMPT_MAX_CHARS } from '../../../../shared/threadLimits'
import { assertThreadSend, type ThreadSendOrigin } from './thread-send-origin'
import { idleSuspendMinutes, setIdleSuspendMinutes, suspendIdle, type IdleHost } from './thread-idle'
import { newConversationAccess, setNewConversationAccess } from './thread-defaults'
import type { ThreadAccess } from '../../../../shared/threadAccess'
import { ThreadAgentError, threadFailure } from './thread-failure'
import { ThreadHistory, type ThreadHistoryWriteOptions } from './thread-history'
import { ThreadSnapshotCache } from './thread-snapshot-cache'
import { ThreadDeltaStream } from './thread-delta-stream'
import type { ThreadStreamChunk } from '../../../../shared/types/thread'
import { editPrompt, retryTurn, settleLegacyRewinds, type RetryHost } from './thread-retry'
import { executePlan, type PlanExecuteHost } from './thread-plan-execute'
import { mainLanguage } from '../../i18n'
import { deleteQueued, drainQueue, reorderQueued, resumeQueue, sendQueuedNow, steerQueued, updateQueued, type QueueHost } from './thread-queue'
import { addTurnCost } from './thread-cost'
import { updateThreadPromptCacheOnConfig, updateThreadPromptCacheOnCost } from './thread-prompt-cache'
import { repairLegacyCost } from '../../../../shared/threadCostRepair'
import { deriveThreadTitle, isUnnamedThreadTitle } from './thread-title'
import { resolveMentionContext } from './thread-context-resolver'
import { buildModeAndAgentPromptBlock, effectiveAdapterConfiguration } from './custom-agents.service'
import { briefBlock, previewNoteFor, projectBrief } from './project-brief'
import { reduceThreadEvent, type KernelEffect } from './kernel/event-reducer'
import { mergeTurnConfiguration, turnConfiguration } from './kernel/turn-configuration'
import { runThreadCommand, type CommandHost } from './kernel/command-router'
import { assertSessionAllowed, attachPolicy, ThreadRequestRefusalError, ThreadRequestRegistry } from './thread-request-registry'
import type { ThreadAttachmentStore } from './thread-attachments'
import { threadCapabilityManifest } from './thread-capabilities'
import { settleVolatileThreadSnapshot } from './thread-recovery.service'
import { ThreadSessionSupervisor } from './thread-session-supervisor'
import { pruneThreadData } from './thread-retention'
import { ThreadExportService } from './thread-export.service'
import { ThreadPortableService } from './thread-portable'
import { ThreadCheckpointService } from './thread-checkpoints'
import { ThreadTurnTracker } from './thread-turns'
import { ThreadPermissionStore } from './thread-permissions'
import { requestSubject, ThreadPolicy } from './thread-policy'
import { ThreadUsageLedger, turnSteps } from './thread-usage'
import { recordRuntime } from '../runtime-diagnostics'
import { hasUnconfirmedTurnTools, recoverPublicTurn } from './thread-result-recovery'
import type { NativeStateResult } from './codex-state-reader'
import { ThreadPlaceStore } from './thread-places'
import { ThreadPlaceObserver } from './thread-place-observer'
import { ThreadPlaceActions } from './thread-place-actions'
import { projectDiffAt } from './thread-place-heads'
import type { ThreadCollision, ThreadPane, ThreadPaneSource, ThreadPathResolution, ThreadPlace, ThreadPlaceActionResult, ThreadPlaceDiff, ThreadPlaceDriftAnswer, ThreadPlaceReadResult, ThreadPlaces, ThreadPlaceUndoInput, ThreadPlaceUndoResult } from '../../../../shared/types/thread-places'
import type { MainMessage } from '../../../../shared/messages'
import { explainMissingFolder, ThreadFolderMissingError } from './thread-worktree'
import { assertNativeSessionFree, briefOnPrompt, LaunchStops, preflightFailure, settledError, settleCompletedHistoryTools } from './thread-launch'
import { sessionChatIds, type SessionHost } from './thread-sessions'
/** The checkout a conversation works in: a worktree of its repository the provider moved into, else its root. */
const workingRootOf = (thread: ConversationThread): string =>
  thread.observedLocation?.sameRepository && thread.observedLocation.checkoutRoot ? thread.observedLocation.checkoutRoot : thread.rootPath
/** Conversations a restart may have left mid-operation: live status, an open connection, or a task still marked running. */
const THREADS_NEEDING_RECOVERY = `SELECT id FROM conversation_threads t WHERE
  json_extract(data_json, '$.status') IN ('running', 'approval')
  OR json_extract(data_json, '$.cliActive') = 1
  OR coalesce(json_extract(data_json, '$.connection.state'), 'closed') != 'closed'
  OR json_extract(data_json, '$.connection.suspendedAt') IS NOT NULL
  OR EXISTS (SELECT 1 FROM conversation_events e WHERE e.thread_id = t.id
    AND json_extract(e.data_json, '$.type') = 'subagent' AND json_extract(e.data_json, '$.state') = 'running')`
/** How often idle conversations are checked for suspension. */
const IDLE_SWEEP_MS = 60_000
export class ThreadOrchestrator {
  private readonly changeListeners = new Map<string, Set<(id: string) => void>>()
  /** `id` '*' hears every conversation (the remote gateway's lists); thread ids are UUIDs, so it names none. */
  subscribe(id: string, listener: (id: string) => void): () => void { const listeners = this.changeListeners.get(id) ?? new Set<(id: string) => void>()
    listeners.add(listener); this.changeListeners.set(id, listeners)
    return () => { listeners.delete(listener); if (!listeners.size) this.changeListeners.delete(id) }
  }
  private changed(id: string, thread?: ConversationThread): void {
    this.notifyChanged(id, thread)
    for (const listener of [...this.changeListeners.get(id) ?? [], ...this.changeListeners.get('*') ?? []]) listener(id)
  }
  private readonly threadExistsStmt: ReturnType<AppDatabase['prepare']>; private readonly history: ThreadHistory
  /** Full snapshots are retained only for active main-process work. Renderer reads stay paginated. */
  private readonly snapshots: ThreadSnapshotCache = new ThreadSnapshotCache(id => this.busy.has(id) || this.starting.has(id) || this.finalizing.has(id) || this.configuring.has(id) || this.observations.has(id) || this.nativePageLoads.has(id) || this.deltas.has(id))
  /** Deltas batched for the history and sent to the window every frame (thread-delta-stream.ts, OXE-520). */
  private readonly deltas: ThreadDeltaStream = new ThreadDeltaStream((id, event, generation) => this.applyEvent(id, event, generation), (id, messageId, generation): number => {
    const held: ThreadSnapshot | undefined = this.snapshots.get(id)
    if (!held || generation !== undefined && generation !== (held.thread.generation ?? 1)) return -1
    for (let index = held.events.length - 1; index >= 0; index--) { const event: ThreadEvent = held.events[index]; if (event.type === 'message' && event.id === messageId) return event.text.length }
    return 0
  })
  private readonly adapters = new Map<string, AgentConversationAdapter>()
  private readonly observations = new Map<string, Promise<import('../../../../shared/types/thread').ThreadProviderObservation>>()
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
  private readonly finalizationTasks = new Set<Promise<void>>()
  private stopping = false
  private readonly configuring = new Set<string>()
  /** Last provider event, message or connection per live adapter; drives idle suspension. */
  private readonly lastActivity = new Map<string, number>()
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
  private readonly connecting = new Map<string, Promise<AgentConversationAdapter>>()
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
    private readonly stateReader?: { observe(thread: ConversationThread, nativeTurnId?: string): Promise<import('../../../../shared/types/thread').ThreadProviderObservation>; recover?(thread: ConversationThread, nativeTurnId?: string): Promise<NativeStateResult>; stop(): Promise<void> },
    private readonly memoryEvent?: (snapshot: ThreadSnapshot, event: ThreadEvent) => void) {
    this.threadExistsStmt = db.prepare('SELECT 1 FROM conversation_threads WHERE id = ?'); this.history = new ThreadHistory(db)
    this.exports = new ThreadExportService((threadId, artifactId) => this.history.artifact(threadId, artifactId))
    this.checkpoints = new ThreadCheckpointService(db)
    this.turns = new ThreadTurnTracker(this.checkpoints, id => this.read(id), (id, event) => this.event(id, event))
    this.placeStore = new ThreadPlaceStore(db, this.checkpoints, (threadId, turnId, root) => this.turns.begin(threadId, turnId, root, 'Another checkout'), threadId => this.placeObserver.placesChanged(threadId))
    this.placeObserver = new ThreadPlaceObserver({ db, placeStore: this.placeStore, readThread: id => this.readThread(id), read: id => this.read(id), save: (snapshot, options) => this.save(snapshot, options),
      paneSources: () => this.paneSources(), isBusy: id => this.busy.has(id), isStarting: id => this.starting.has(id), beginCheckpoint: (id, turnId, root, label) => this.turns.begin(id, turnId, root, label) })
    this.permissions = new ThreadPermissionStore(db)
    this.policy = new ThreadPolicy(this.permissions, id => this.readThread(id).rootPath, (id, requestId, generation, response) => this.requests.resolve(id, requestId, generation, response))
    this.usage = new ThreadUsageLedger(db)
    try { this.permissions.prune() } catch { /* Audit retention is best effort. */ }
    try { pruneThreadData(db) } catch { /* Retention is best effort; nothing is lost by skipping it once. */ }
    // A persisted running state is not proof that its process survived a restart.
    // Only conversations whose saved state says something was still live are read in full; the rest stay on disk.
    this.checkpoints.failAllOpen('OXESpace restarted before this checkpoint could be finalized.')
    settleLegacyRewinds({
      ids: () => (db.prepare("SELECT id FROM conversation_threads WHERE json_extract(data_json, '$.rewind') IS NOT NULL").all() as { id: string }[]).map(row => row.id),
      read: id => this.history.read(id),
      save: snapshot => this.history.write(snapshot, { eventsFrom: snapshot.events.length }),
      deleteCheckpoint: (id, checkpointId) => this.checkpoints.delete(id, checkpointId)
    })
    for (const row of db.prepare(THREADS_NEEDING_RECOVERY).all() as { id: string }[]) {
      const snapshot = this.history.read(row.id)
      let recovered = false
      let eventsFrom = snapshot.events.length
      if (snapshot.thread.status === 'running' || snapshot.thread.status === 'approval' || snapshot.thread.cliActive || snapshot.events.some(event => event.type === 'subagent' && event.state === 'running')) {
        settleVolatileThreadSnapshot(snapshot, 'restart')
        this.history.settleOpenOperations(snapshot.thread.id, 'unknown', 'OXESpace restarted before the provider result was confirmed.')
        recovered = true; eventsFrom = 0
      }
      if (snapshot.thread.connection && (snapshot.thread.connection.state !== 'closed' || snapshot.thread.connection.suspendedAt)) { snapshot.thread.connection = this.sessions.close(row.id); recovered = true }
      if (recovered) this.save(snapshot, { eventsFrom })
      this.snapshots.delete(row.id)
    }
    this.idleSweep = setInterval(() => { void this.suspendIdle().catch(() => {}) }, IDLE_SWEEP_MS)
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
  suspendIdle(now = Date.now()): Promise<string[]> {
    return suspendIdle(this.idleHost(), now)
  }
  private idleHost(): IdleHost {
    return {
      db: this.db,
      isStopping: () => this.stopping,
      adapters: () => [...this.adapters],
      hasAdapter: id => this.adapters.has(id),
      lastActivity: id => this.lastActivity.get(id),
      touch: (id, at) => { this.lastActivity.set(id, at) },
      detach: id => { this.adapters.delete(id); this.lastActivity.delete(id) },
      trackClosing: (id, closing) => { this.suspending.set(id, closing) },
      untrackClosing: (id, closing) => { if (this.suspending.get(id) === closing) this.suspending.delete(id) },
      isHeld: id => this.busy.has(id) || this.finalizing.has(id) || this.configuring.has(id) || this.observations.has(id) || this.sessionGrants.has(id),
      openRequests: (id, generation) => this.requests.list(id, generation).length,
      closeSession: (id, at) => this.sessions.close(id, at),
      read: id => this.read(id),
      save: (snapshot, options) => this.save(snapshot, options)
    }
  }
  list(): ConversationThread[] {
    return this.history.listThreads()
  }
  create(context: Pick<ConversationThread, 'workspaceId' | 'projectId' | 'rootPath' | 'provider' | 'agentProfileId' | 'ownedWorktree' | 'access' | 'parentThreadId' | 'childOrder'>): ThreadSnapshot {
    const now = Date.now()
    const snapshot: ThreadSnapshot = { thread: { ...context, id: randomUUID(), nativeSessionId: null,
      title: '', pinned: false, status: 'idle', createdAt: now, updatedAt: now, generation: 1, queue: [], capabilities: threadCapabilityManifest(context.provider), connection: { state: 'closed', attempt: 0, changedAt: now } }, events: [] }
    this.db.transaction(() => {
      // Legacy/delegated callers enter here with a validated directory but no
      // renderer project-registration step. Keep their conversation durable.
      this.db.prepare(`INSERT OR IGNORE INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)`).run(context.projectId, context.rootPath, context.rootPath,
        context.rootPath.split(/[\\/]/).filter(Boolean).at(-1) ?? context.rootPath, now, now)
      this.db.prepare('INSERT OR IGNORE INTO thread_project_contexts (project_id, root_path) VALUES (?, ?)').run(context.projectId, context.rootPath)
      this.db.prepare('INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json) VALUES (?, ?, ?, ?, ?)')
        .run(snapshot.thread.id, context.workspaceId, context.projectId, JSON.stringify(snapshot.thread), '[]')
    })()
    this.snapshots.set(snapshot.thread.id, snapshot)
    this.trimSnapshots()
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
    this.trimSnapshots()
    return snapshot
  }

  private trimSnapshots(): void { this.snapshots.trim() }

  /** The thread without its events, for callers that only need its metadata or that it exists. */
  readThread(id: string): ConversationThread {
    this.deltas.flush(id)
    if (this.snapshots.has(id)) return this.read(id).thread
    return this.history.readThread(id) ?? this.read(id).thread
  }

  /** Tool names and thread metadata without caching full history in memory. */
  readToolSummary(id: string): { thread: ConversationThread; tools: Array<{ id: string; name: string }> } {
    if (!this.snapshots.has(id)) return { thread: this.readThread(id), tools: this.history.readToolNames(id) }
    const snap = this.read(id)
    return { thread: snap.thread, tools: snap.events.filter((e): e is Extract<ThreadEvent, { type: 'tool' }> => e.type === 'tool' && e.name !== 'Tool result').map(e => ({ id: e.id, name: e.name })) }
  }
  readBackgroundSource(id: string): { thread: ConversationThread; events: ThreadEvent[] } {
    return this.snapshots.has(id) ? { thread: this.read(id).thread, events: this.read(id).events } : { thread: this.readThread(id), events: this.history.readBackgroundEvents(id) }
  }
  /** In-memory state of a conversation that no longer exists. */
  private forget(id: string): void {
    this.snapshots.delete(id)
    this.lastActivity.delete(id)
    this.sessionGrants.delete(id)
    this.turns.forget(id)
    this.placeObserver.forget(id)
    this.placeActions.dropThread(id)
    this.deltas.discard(id)
    this.requests.invalidate(id)
  }

  readForRenderer(id: string): ThreadSnapshot {
    this.deltas.flush(id)
    const window = this.history.readWindow(id)
    settleCompletedHistoryTools(window.events)
    if (!window.thread.lastTurnStatus) window.thread.lastTurnStatus = window.turns?.at(-1)?.status
    if (window.thread.nativeSessionId && (/^Recovered (?:codex|claude) session$/i.test(window.thread.title) || window.thread.title.startsWith('<environment_context>') || window.thread.title.startsWith('<task-notification>'))) {
      const full = this.read(id)
      const firstPrompt = full.events.find(event => event.type === 'message' && event.role === 'user' && !taskNotification(event.text) && formatNativeUserText(event.text))
      // Earlier builds named a recovered conversation after a background-task notice; that title is replaced too.
      if (firstPrompt?.type === 'message' || window.thread.title.startsWith('<environment_context>') || window.thread.title.startsWith('<task-notification>')) {
        const title = firstPrompt?.type === 'message'
          ? formatNativeUserText(firstPrompt.text).replace(/\s+/g, ' ').slice(0, 80)
          : `Recovered ${window.thread.provider} session`
        full.thread.title = title
        window.thread.title = title
        this.history.updateThreadMetadata(full.thread)
        this.changed(id)
      }
    }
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


  async historyPage(id: string, before?: number, limit?: number): Promise<import('../../../../shared/types/thread').ThreadHistoryPage> {
    this.deltas.flush(id)
    if (before !== undefined && before <= 0 && !this.history.hasImportedBefore(id, before)) {
      let pending = this.nativePageLoads.get(id)
      if (!pending) {
        pending = this.loadNativePage(id)
        this.nativePageLoads.set(id, pending)
      }
      try { await pending } finally { if (this.nativePageLoads.get(id) === pending) this.nativePageLoads.delete(id) }
    }
    return this.history.page(id, before, limit)
  }

  private async loadNativePage(id: string): Promise<void> {
    // Cross a bounded number of metadata-only pages per click. Each committed
    // cursor survives a restart; a long tool result never forces a full scan.
    for (let attempt = 0; attempt < 4 && !this.stopping; attempt++) {
      const thread = this.read(id).thread
      const nativeSessionId = thread.nativeSessionId, generation = thread.generation
      const cursor = thread.nativeHistoryCursor
      if (!cursor || !nativeSessionId || !this.nativeCli) return
      const history = await this.nativeCli.read(thread, nativeSessionId, cursor)
      const current = this.read(id)
      if (current.thread.nativeSessionId !== nativeSessionId || current.thread.nativeHistoryCursor !== cursor || current.thread.generation !== generation) return
      if (history.cursor && history.cursor.before >= cursor.before) throw Error('Native history did not advance. Retry after checking the provider history file.')
      this.db.transaction(() => {
        this.history.prependNative(id, history.events)
        current.thread.nativeHistoryCursor = history.cursor
        if (!history.cursor) current.thread.cliNotice = undefined
        this.history.updateThreadMetadata(current.thread)
      })()
      if (history.events.length || !history.cursor) return
    }
  }

  exportPortable(id: string): string {
    return this.portable.serialize(this.history.readImported(id), this.history.artifacts(id))
  }

  async observe(id: string): Promise<import('../../../../shared/types/thread').ThreadProviderObservation> {
    if (this.stopping) throw Error('Thread service is shutting down')
    const pending = this.observations.get(id)
    if (pending) return pending
    const snapshot = this.read(id), adapter = this.adapters.get(id)
    const generation = snapshot.thread.generation, nativeSessionId = snapshot.thread.nativeSessionId, rootPath = snapshot.thread.rootPath
    const nativeTurnId = snapshot.turns?.at(-1)?.nativeId, localTurnId = snapshot.turns?.at(-1)?.id
    const operation = (async () => {
      const connected = Boolean(adapter?.observe && snapshot.thread.connection?.state !== 'closed')
      const liveRecovery = Boolean(connected && adapter?.commitRecoveredTurn && this.busy.has(id) && snapshot.thread.status === 'running' && !this.requests.list(id, generation ?? 1).length)
      const canRecover = liveRecovery || !this.busy.has(id) && (snapshot.turns?.at(-1)?.status !== 'completed' || hasUnconfirmedTurnTools(snapshot))
      let result: NativeStateResult = connected
        ? await adapter!.observe!(nativeTurnId)
        : canRecover && this.stateReader?.recover ? await this.stateReader.recover({ ...snapshot.thread }, nativeTurnId)
        : this.stateReader ? await this.stateReader.observe({ ...snapshot.thread }, nativeTurnId)
        : { state: 'unknown', observedAt: Date.now(), source: 'unavailable', detail: 'No connected provider supports a state query for this conversation. The execution outcome remains unconfirmed.', messageCode: { code: 'thread.observe.unsupported', params: {} } }
      if (connected && canRecover && this.stateReader?.recover && ['completed', 'failed'].includes(result.state)) {
        const recovered = await this.stateReader.recover({ ...snapshot.thread }, nativeTurnId)
        const confirmed = await adapter!.observe!(nativeTurnId)
        // An intervening execution or conflicting provider result must not be
        // overwritten by a passive journal snapshot.
        if (confirmed.state === recovered.state && confirmed.nativeTurnId === nativeTurnId) result = recovered
        else result = { ...confirmed, state: 'unknown', detail: 'Provider state changed during recovery. The local conversation was preserved; check again.', messageCode: { code: 'thread.observe.changed', params: {} } }
      }
      if (this.stopping) throw Error('Thread service is shutting down')
      const current = this.read(id)
      if (current.thread.generation !== generation || current.thread.nativeSessionId !== nativeSessionId || current.thread.rootPath !== rootPath || current.turns?.at(-1)?.nativeId !== nativeTurnId || current.turns?.at(-1)?.id !== localTurnId) throw Error('The conversation changed during this check. Check its current state again.')
      const { recoveredMessages: _messages, recoveredItems: _items, ...observation } = result
      const recoverLive = liveRecovery && this.busy.has(id) && current.thread.status === 'running' && !this.requests.list(id, generation ?? 1).length
      const recovered = canRecover && (!this.busy.has(id) || recoverLive) && (!connected || this.adapters.get(id) === adapter && current.thread.connection?.state !== 'closed') ? recoverPublicTurn(current, result, recoverLive) : undefined
      if (recovered) {
        observation.detail = 'The public response and available tool evidence were recovered without resending input. Tool results without individual evidence remain unknown; queued messages were not sent.'
        recovered.thread.providerObservation = observation
        const persist = () => this.db.transaction(() => {
          const turn = recovered.turns!.at(-1)!
          if (turn.operationId) this.history.reconcileOperation(id, turn.operationId, nativeTurnId!, turn.status as 'completed' | 'failed', recoverLive)
          this.history.persistFrom(recovered, 0)
        })()
        if (recoverLive) {
          if (!adapter!.commitRecoveredTurn!(nativeTurnId!, result.state as 'completed' | 'failed', persist)) {
            observation.state = 'unknown'
            observation.detail = 'The live provider changed before recovery could be committed. No input was resent.'
            current.thread.providerObservation = observation
            this.save(current, { eventsFrom: current.events.length })
            return observation
          }
          this.busy.delete(id)
        } else persist()
        this.snapshots.set(id, recovered)
        if (recoverLive) {
          const turn = recovered.turns!.at(-1)!
          const captureDiff = this.turns.hasBaseline(id)
          if (captureDiff || this.turns.hasCheckpoints(turn.id)) {
            this.finalizing.add(id)
            const task = this.finalizeTurnThenDrain(id, turn.status as 'completed' | 'failed', turn.id, captureDiff, false)
            this.finalizationTasks.add(task)
            void task.finally(() => this.finalizationTasks.delete(task)).catch(() => {})
          }
          if (turn.status === 'completed' && turn.attachmentIds?.length) void this.releaseAttachments(id, turn.attachmentIds)
        }
        this.changed(id)
      } else {
        current.thread.providerObservation = observation
        this.save(current, { eventsFrom: current.events.length })
      }
      return observation
    })()
    this.observations.set(id, operation)
    try { return await operation } finally { if (this.observations.get(id) === operation) this.observations.delete(id) }
  }

  importPortable(targetId: string, input: string): ThreadSnapshot {
    const target = this.read(targetId)
    if (this.busy.has(targetId) || this.configuring.has(targetId)) throw Error('Finish the active operation before importing a conversation')
    const imported = this.portable.parse(input)
    if (imported.conversation.provider !== target.thread.provider) throw Error('Import the conversation into a project using the same provider')
    // An empty target (no events, no turns, no native session) takes the import itself; otherwise a new conversation does.
    const empty = !target.events.length && !(target.turns?.length) && !target.thread.nativeSessionId
    const snapshot = empty ? target : this.create({ workspaceId: target.thread.workspaceId, projectId: target.thread.projectId, rootPath: target.thread.rootPath, provider: target.thread.provider })
    snapshot.thread.title = imported.conversation.title || 'Imported conversation'
    Object.assign(snapshot.thread, imported.conversation.configuration, { status: 'idle', nativeSessionId: null, generation: 1, queue: [], cliActive: false })
    snapshot.events = imported.conversation.events
    snapshot.turns = imported.conversation.turns.map(turn => ({ ...turn, status: turn.status === 'running' ? 'interrupted' : turn.status, ...(turn.status === 'running' ? { completedAt: Date.now() } : {}) }))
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
    this.readThread(id)
    if (!this.attachmentStore) throw Error('Attachments are unavailable')
    await this.attachmentStore.remove(id, attachmentId)
  }

  async projectDiff(id: string): Promise<import('../../../../shared/types/git').GitDiff> { return projectDiffAt(this.readThread(id), () => { this.readThread(id) }) }

  /** `accept` (the window's send, OXE-515): answers once the prompt is saved; a launch failure after it ends the turn in the conversation. */
  async send(id: string, text: string, attachmentIds: string[] = [], origin?: ThreadSendOrigin, accept = false): Promise<void> {
    if (this.stopping) throw new Error('Application is shutting down')
    assertThreadSend(this.readThread(id).provider, text, origin)
    if (this.configuring.has(id)) throw new Error('Configuration is already being updated')
    if (this.readThread(id).cliActive) throw Error('The native CLI already owns this conversation')
    // Decide queue or new turn before the first await; wait briefly for idle post-turn finalization instead of falsely queuing.
    const queue = this.busy.has(id) || this.starting.has(id)
    if (!queue) this.starting.add(id)
    let done = false, accepted: (() => void) | undefined
    const acceptance = accept && !queue ? new Promise<void>(resolve => { accepted = resolve }) : undefined
    const run = (async () => { try {
      if (!queue && this.finalizing.has(id)) await this.turns.waitForFinalization(id)
      await this.sendReserved(id, text, attachmentIds, queue, origin, accepted)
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

  private async sendReserved(id: string, text: string, attachmentIds: string[], queue: boolean, origin?: ThreadSendOrigin, accepted?: () => void): Promise<void> {
    const attachments = attachmentIds.length ? await this.resolveAttachments(id, attachmentIds) : []
    recordRuntime('turn-submit', { thread: id, kind: 'thread' })
    if (queue) {
      const snapshot = this.read(id), adapter = this.adapters.get(id)
      const operation = this.history.beginOperation({ threadId: id, generation: snapshot.thread.generation ?? 1, kind: 'queue' })
      const item: ThreadQueuedInput = { id: randomUUID(), operationId: operation.id, text, attachmentIds,
        ...(attachments.length ? { attachments: attachments.map(({ path: _path, ...attachment }) => attachment) } : {}),
        configuration: turnConfiguration(snapshot.thread),
        createdAt: Date.now(), state: 'queued', ...(origin === 'window' ? { origin } : {}) }
      try {
        if (this.busy.has(id) && adapter?.enqueue) {
          item.nativeId = await adapter.enqueue(item, attachments)
          if (item.nativeId) this.history.transitionOperation(id, operation.id, 'acknowledged')
        }
      } catch (error) {
        this.history.transitionOperation(id, operation.id, 'failed', error instanceof Error ? error.message : 'Could not queue input')
        throw error
      }
      snapshot.thread.queue ??= []
      snapshot.thread.queue.push(item)
      this.save(snapshot, { eventsFrom: snapshot.events.length })
      return
    }
    const slash = text.trim().match(/^\/([\w:-]+)(?:\s+([\s\S]*))?$/)
    if (slash && hasDesktopCommand(this.read(id).thread.provider, slash[1]) && !['compact', 'review'].includes(slash[1])) {
      await this.command(id, text)
      return
    }
    const deferred = this.read(id).thread.pendingConfiguration
    if (deferred) await this.configure(id, deferred, this.read(id).thread.configurationRevision ?? 0)
    let snapshot = this.read(id)
    this.assertNativeSessionAvailable(id, snapshot.thread.provider, snapshot.thread.nativeSessionId)
    this.busy.add(id) // reserve before any asynchronous launch
    this.launches.begin(id)
    let input: ThreadAgentInput = { text }
    let mentioned: Awaited<ReturnType<typeof resolveMentionContext>> = { block: '', files: [] }
    let brief = '', checking: Promise<unknown> | undefined, briefing: Promise<string> | undefined
    try {
      input = await this.commandService?.prepare(snapshot.thread, text) ?? input
      if (input.nativeCli) {
        throw Error('This command does not have an integrated OxeChat handler yet.')
      }
      if (snapshot.thread.cliNotice && blocksThreadInput(snapshot.thread)) throw Error(snapshot.thread.cliNotice)
      assertThreadMessage(input.text, THREAD_PROMPT_MAX_CHARS)
      // OXE-577: the window's send does not wait for the account check (a cold one is a ~1.7 s CLI); the agent waits for it.
      checking = accepted ? settledError(this.preflight?.(snapshot.thread)) : undefined
      if (!accepted) await this.preflight?.(snapshot.thread)
      // `@file` and `@changes`/`@terminal`/`@folder`/`@thread` mentions become attached content; the stored message keeps the text as typed.
      if (origin !== 'execute-plan' && !text.trim().startsWith('/')) { // Run plan (OXE-167) sends exactly the card's text: nothing is appended
        mentioned = await resolveMentionContext(workingRootOf(snapshot.thread), text, this.contextOptions(id)).catch(() => mentioned)
        input = { ...input, text: input.text + (mentioned.block || '') + previewNoteFor(id) + buildModeAndAgentPromptBlock(snapshot.thread).block } // + Auto-verify note + Ask/custom agent instructions
        // The first message of a conversation carries a short orientation to the project.
        if (!snapshot.turns?.length && !snapshot.thread.nativeSessionId && !snapshot.thread.forkFromNativeSessionId) {
          briefing = projectBrief(snapshot.thread.rootPath, snapshot.thread.provider).catch(() => '')
          if (!accepted) brief = await briefing
          if (brief) input = { ...input, text: input.text + briefBlock(brief) }
        }
      }
      if (!snapshot.thread.nativeSessionId && snapshot.thread.pendingForkContext && !text.trim().startsWith('/')) input = { ...input, text: `${snapshot.thread.pendingForkContext}\n\n${input.text}` }
      snapshot = this.read(id)
      if (this.stopping) throw new Error('Application is shutting down')
    } catch (error) { this.busy.delete(id); this.launches.end(id); throw error }
    snapshot.thread.status = 'running'
    delete snapshot.thread.providerObservation
    delete snapshot.thread.queuePause; if (!snapshot.thread.nativeSessionId && !text.trim().startsWith('/')) delete snapshot.thread.pendingForkContext
    if (isUnnamedThreadTitle(snapshot.thread.title) && !text.trim().startsWith('/')) snapshot.thread.title = deriveThreadTitle(text)
    const turnId = randomUUID()
    const operation = this.history.beginOperation({ threadId: id, turnId, generation: snapshot.thread.generation ?? 1, kind: 'turn' })
    const eventsFrom = snapshot.events.length
    snapshot.events.push({ type: 'message', id: turnId, role: 'user', text, ...(attachments.length ? { attachments: attachments.map(({ path: _path, ...attachment }) => attachment) } : {}), ...(mentioned.files.length ? { context: mentioned.files } : {}), ...(brief ? { brief } : {}), ...(origin === 'execute-plan' ? { origin } : {}) })
    snapshot.turns ??= []
    snapshot.turns.push({ id: turnId, operationId: operation.id, sequence: snapshot.turns.length + 1, startedAt: Date.now(), status: 'running', configuration: turnConfiguration(snapshot.thread), ...(attachmentIds.length ? { attachmentIds: [...attachmentIds] } : {}) })
    snapshot.events.push({ type: 'activity', id: `activity:${turnId}:preparing`, phase: 'preparing', at: Date.now() })
    this.save(snapshot, { eventsFrom, operationId: operation.id })
    accepted?.()
    try {
      // A14: restore tokens end at the conversation's next turn.
      this.placeActions.dropThread(id)
      // A15 read point: the turn's begin.
      this.placeObserver.queuePlaceRead(id)
      // Overlap repository baseline/checkpoint with adapter connection once preflight settles.
      const connecting = checking
        ? checking.then(err => err ? undefined : this.connectAdapter(id, snapshot.thread, false))
        : this.connectAdapter(id, snapshot.thread, false)
      connecting.catch(() => undefined)
      const [refused, lateBrief] = await Promise.all([checking, briefing, this.turns.begin(id, turnId, workingRootOf(snapshot.thread), text.trim().slice(0, 80))])
      if (refused) throw preflightFailure(refused) // after the window's answer: the turn fails, on authentication when that was it
      if (accepted && lateBrief) { input = { ...input, text: input.text + briefBlock(lateBrief) }; const held = this.read(id), at = briefOnPrompt(held.events, turnId, lateBrief); if (at >= 0) this.save(held, { eventsFrom: at }) }
      this.launches.check(id)
      this.event(id, { type: 'activity', id: `activity:${turnId}:connecting`, phase: 'connecting', at: Date.now() })
      const adapter = (await connecting) ?? await this.connectAdapter(id, snapshot.thread, false)
      this.launches.check(id)
      this.history.transitionOperation(id, operation.id, 'sent')
      if (attachments.length) await adapter.send(input.text, input.skill, attachments)
      else await adapter.send(input.text, input.skill)
      this.history.transitionOperation(id, operation.id, 'acknowledged')
      // A Stop the adapter could not act on while its process was starting: the turn is with the agent now.
      if (this.launches.end(id) && this.busy.has(id)) await adapter.interrupt().catch(() => undefined)
    } catch (error) {
      // The person stopped the turn while it was starting. That is a stopped turn, not a failure to run the agent.
      const stopped = this.launches.end(id)
      const failure = error instanceof ThreadAgentError ? error.failure : threadFailure({ message: error instanceof Error ? error.message : '' })
      failure.usageUnavailable = true
      if (this.busy.has(id)) this.event(id, stopped ? { type: 'completed', status: 'interrupted' } : { type: 'completed', status: 'failed', error: failure.message, errorCode: failure.code, failure })
      const adapter = this.adapters.get(id)
      this.adapters.delete(id)
      await adapter?.dispose().catch(() => {})
      if (stopped) { this.history.transitionOperation(id, operation.id, 'cancelled', 'Stopped before the agent started'); return }
      this.history.transitionOperation(id, operation.id, 'failed', failure.message)
      // A folder that no longer exists is not a settings problem; name it.
      if (error instanceof ThreadFolderMissingError) throw new Error(error.message, { cause: error })
      throw new Error(failure.code === 'session-busy' ? failure.message : 'Could not run thread agent; check Agent Settings', { cause: error })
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

  /** Undoes one file of a finished turn. Refused while a turn or configuration owns the conversation. */
  async undoTurnFile(id: string, turnId: string, path: string): Promise<void> {
    this.readThread(id)
    if (this.busy.has(id) || this.configuring.has(id) || this.finalizing.has(id)) throw Error('Finish the active operation before undoing changes')
    const checkpoint = this.checkpoints.forTurn(id, turnId)
    if (!checkpoint) throw Error('No checkpoint exists for this turn')
    await this.checkpoints.restoreFile(id, checkpoint.id, path)
    this.audit(id, { action: 'undo-file', actor: 'user', summary: `Undid ${path}` })
    this.changed(id)
  }

  /** The change blocks one turn made to a file, for keep/undo review. */
  async turnFileHunks(id: string, turnId: string, path: string): Promise<ThreadFileHunk[]> {
    this.readThread(id)
    const checkpoint = this.checkpoints.forTurn(id, turnId)
    return checkpoint ? this.checkpoints.fileHunks(id, checkpoint.id, path) : []
  }

  /** Undoes one change block of a finished turn. Refused while a turn or configuration owns the conversation. */
  async undoTurnHunk(id: string, turnId: string, path: string, hunkId: string): Promise<void> {
    this.readThread(id)
    if (this.busy.has(id) || this.configuring.has(id) || this.finalizing.has(id)) throw Error('Finish the active operation before undoing changes')
    const checkpoint = this.checkpoints.forTurn(id, turnId)
    if (!checkpoint) throw Error('No checkpoint exists for this turn')
    await this.checkpoints.restoreHunk(id, checkpoint.id, path, hunkId)
    this.audit(id, { action: 'undo-file', actor: 'user', summary: `Undid one change in ${path}` })
    this.changed(id)
  }

  /** Stops one running background task of the conversation's provider session. */
  async stopTask(id: string, taskId: string): Promise<void> {
    const adapter = this.adapters.get(id)
    const task = this.read(id).events.find((event): event is Extract<ThreadEvent, { type: 'subagent' }> => event.type === 'subagent' && event.state === 'running' && event.receiverThreadIds.includes(taskId))
    if (!task) throw Error('That background task is no longer running')
    if (adapter && !adapter.stopTask) throw Error('This provider cannot stop background tasks from OxeChat')
    if (!adapter?.stopTask) {
      // No provider session is left to ask: the task cannot be running, so it stops being listed as running.
      this.applyEvent(id, { ...task, state: 'unknown', completedAt: Date.now(), agents: task.agents.map(agent => ({ ...agent, status: 'unknown' as const })) })
      return
    }
    await adapter.stopTask(taskId)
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
    if (adapter.respondRequest) await this.requests.resolve(id, requestId, generation, response)
    else await adapter.approve(requestId, response.decision === 'accept' || response.decision === 'acceptForSession' ? 'accept' : 'decline')
    this.lastActivity.set(id, Date.now()); grantSession?.()
    if (response.decision === 'acceptForSession') this.sessionGrants.add(id)
    if (request && (request.kind === 'approval' || request.kind === 'permissions')) {
      const editedCommand = typeof response.updatedInput?.command === 'string' ? response.updatedInput.command : undefined
      const verb = grantSession || response.decision === 'acceptForSession' ? 'Allowed for the session' : response.decision === 'accept' || response.permissions ? 'Allowed' : 'Declined'
      const subject = editedCommand ? `command (edited): ${editedCommand.slice(0, 500)}` : requestSubject(request)
      this.audit(id, { action: 'approval', actor: 'user', summary: `${verb} ${subject}` })
    }
    return request
  }

  async steer(id: string, text: string, attachmentIds: string[] = [], origin?: ThreadSendOrigin): Promise<void> {
    assertThreadSend(this.readThread(id).provider, text, origin)
    const snapshot = this.read(id), adapter = this.adapters.get(id)
    if (!this.busy.has(id) || !adapter?.steer) throw Error('This provider cannot steer the current turn')
    const attachments = await this.resolveAttachments(id, attachmentIds)
    const mentioned = text.trim().startsWith('/') ? { block: '', files: [] } : await resolveMentionContext(workingRootOf(snapshot.thread), text, this.contextOptions(id)).catch(() => ({ block: '', files: [] }))
    await adapter.steer(text + (mentioned.block || ''), attachments)
    const turn = snapshot.turns?.at(-1)
    if (turn && attachmentIds.length) turn.attachmentIds = [...new Set([...(turn.attachmentIds ?? []), ...attachmentIds])]
    const eventsFrom = snapshot.events.length
    snapshot.events.push({ type: 'message', id: randomUUID(), role: 'user', text, ...(attachments.length ? { attachments: attachments.map(({ path: _path, ...attachment }) => attachment) } : {}), ...(mentioned.files.length ? { context: mentioned.files } : {}) })
    this.save(snapshot, { eventsFrom, ...(turn?.operationId ? { operationId: turn.operationId } : {}) })
  }

  updateQueued(id: string, itemId: string, text: string): Promise<void> {
    return updateQueued(this.queueHost(), id, itemId, text)
  }

  deleteQueued(id: string, itemId: string, preserveAttachments = false): Promise<void> {
    return deleteQueued(this.queueHost(), id, itemId, preserveAttachments)
  }

  /** Sends a finished turn's prompt again, optionally after undoing its file changes (see thread-retry). */
  retryTurn(id: string, turnId: string, options: { restoreFiles?: boolean } = {}): Promise<{ restoredFiles: number }> {
    return retryTurn(this.retryHost(), id, turnId, options)
  }

  /** Edits the latest prompt: the text goes as the next turn and the edited turn is marked (OXE-167, see thread-retry). */
  editPrompt(id: string, turnId: string, text: string, options: { restoreFiles?: boolean } = {}): Promise<{ restoredFiles: number }> { return editPrompt(this.retryHost(), id, turnId, text, options) }

  private contextOptions(id: string) {
    return { threadId: id, db: this.db, terminal: this.terminalHost, listThreadPanes: () => this.panes(id).catch(() => []), isAllowedPane: (paneId: string) => Boolean(this.db.prepare('SELECT 1 FROM panes WHERE id = ?').get(paneId)) }
  }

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
  executePlan(id: string, turnId: string): Promise<void> {
    return executePlan(this.planHost(), id, turnId)
  }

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
  resumeQueue(id: string): Promise<void> {
    return resumeQueue(this.queueHost(), id)
  }

  /** Moves one waiting item to the front and sends it, stopping a running turn first. */
  sendQueuedNow(id: string, itemId: string): Promise<void> {
    return sendQueuedNow(this.queueHost(), id, itemId)
  }

  steerQueued(id: string, itemId: string): Promise<void> { return steerQueued(this.queueHost(), id, itemId) }

  reorderQueued(id: string, itemIds: string[]): Promise<void> {
    return reorderQueued(this.queueHost(), id, itemIds)
  }

  pin(id: string, pinned: boolean): void { this.patch(id, thread => { thread.pinned = pinned }) }
  /** T40: kept through the close of PR `prNumber` (data_json, no column); each once, the latest 20. */
  keepAfterPr(id: string, prNumber: number): void { this.patch(id, thread => { thread.keptAfterPr = [...new Set([...(thread.keptAfterPr ?? []), prNumber])].slice(-20) }) }
  private patch(id: string, change: (thread: ThreadSnapshot['thread']) => void): void { const snapshot = this.read(id); change(snapshot.thread); this.save(snapshot, { eventsFrom: snapshot.events.length }) }

  commands(id: string, forceRefresh = false): Promise<ThreadCommandCatalog> {
    return this.commandService?.list(this.readThread(id), forceRefresh) ?? Promise.resolve({ commands: [] })
  }

  models(id: string, refresh = false): Promise<ThreadModelCatalog> {
    if (!this.modelService) return Promise.reject(Error('Model discovery is unavailable. Restart the updated application.'))
    return this.modelService.list(this.readThread(id), refresh)
  }

  async configure(id: string, input: ThreadConfiguration, revision: number): Promise<ThreadSnapshot> {
    if (this.stopping || this.configuring.has(id)) throw Error('Configuration is already being updated')
    this.configuring.add(id)
    try {
      let snapshot = this.read(id)
      if (blocksThreadInput(snapshot.thread)) throw Error('Recover this conversation before changing its configuration')
      if ((snapshot.thread.configurationRevision ?? 0) !== revision) throw Error('Configuration changed. Refresh this conversation and try again.')
      const previous = snapshot.thread.pendingConfiguration ?? snapshot.thread
      const before = turnConfiguration(previous)
      const configuration: ThreadConfiguration = mergeTurnConfiguration(previous, input)
      if (configuration.access === 'read-only') configuration.hooksEnabled = false
      // Auto-accepting edits is a permission mode of Claude and Antigravity that only means something when edits are allowed.
      if (configuration.mode === 'acceptEdits' && snapshot.thread.provider === 'codex') throw Error('Auto-accepting edits is available for Claude and Antigravity conversations')
      if (configuration.mode === 'acceptEdits' && configuration.access !== 'workspace-write') configuration.mode = 'default'
      if (input.model || input.reasoningEffort !== undefined) {
        const catalog = await this.models(id)
        configuration.model ??= catalog.defaultModel
        const model = catalog.models.find(model => model.id === configuration.model)
        if (!model) {
          // The provider still picks the model, so only the effort can be checked.
          if (configuration.model || catalog.defaultKnown !== false) throw Error('Select an available model')
          if (input.reasoningEffort && !catalog.models.some(value => value.efforts.includes(input.reasoningEffort!))) throw Error('This reasoning effort is not supported by any available model')
        } else {
          if (input.reasoningEffort && !model.efforts.includes(input.reasoningEffort)) throw Error('This reasoning effort is not supported by the selected model')
          if (!configuration.reasoningEffort || !model.efforts.includes(configuration.reasoningEffort)) configuration.reasoningEffort = model.defaultEffort
        }
      }
      snapshot = this.read(id)
      if (this.stopping) throw Error('Application is shutting down')
      if (this.busy.has(id)) snapshot.thread.pendingConfiguration = configuration
      else {
        const adapter = this.adapters.get(id)
        const mcpChanged = JSON.stringify(before.disabledMcpTools ?? []) !== JSON.stringify(configuration.disabledMcpTools ?? [])
        if (adapter && (!adapter.configure || mcpChanged)) { this.adapters.delete(id); await adapter.dispose().catch(() => {}) }
        else if (adapter?.configure) { await adapter.configure(effectiveAdapterConfiguration(snapshot.thread, configuration)).catch(async (error: unknown) => { if (!/Finish the active turn before applying configuration|not connected|disposed/i.test(error instanceof Error ? error.message : '')) throw error; this.adapters.delete(id); await adapter.dispose().catch(() => {}) }) }
        snapshot = this.read(id)
        updateThreadPromptCacheOnConfig(snapshot.thread, before, configuration, Date.now())
        Object.assign(snapshot.thread, configuration)
        if (!configuration.disabledMcpTools) delete snapshot.thread.disabledMcpTools; delete snapshot.thread.pendingConfiguration
      }
      snapshot.thread.configurationRevision = revision + 1
      this.save(snapshot, { eventsFrom: snapshot.events.length })
      const changed = (['access', 'mode', 'customAgentId', 'approvalPolicy', 'networkAccess', 'hooksEnabled'] as const).filter(key => before[key] !== configuration[key])
      if (changed.length) this.audit(id, { action: 'configuration', actor: 'user', summary: `Changed ${changed.map(key => `${key} to ${String(configuration[key] ?? 'default')}`).join(', ')}${this.busy.has(id) ? ' (from the next turn)' : ''}` })
      return snapshot
    } finally { this.configuring.delete(id) }
  }

  async recover(id: string): Promise<void> {
    if (this.busy.has(id) || this.configuring.has(id)) throw Error('Finish the active operation before recovery')
    this.configuring.add(id)
    try {
      const snapshot = this.read(id)
      if (snapshot.thread.nativeSessionId && this.nativeCli) {
        const history = await this.nativeCli.read(snapshot.thread, snapshot.thread.nativeSessionId)
        snapshot.events = history.events
        snapshot.thread.nativeHistoryCursor = history.cursor
        this.history.clearNativePages(id)
        if (history.title) snapshot.thread.title = history.title
        snapshot.thread.cliNotice = history.truncated ? PARTIAL_NATIVE_HISTORY_NOTICE : undefined
      }
      snapshot.thread.cliActive = false
      snapshot.thread.status = 'idle'
      this.save(snapshot)
    } finally { this.configuring.delete(id) }
  }

  async command(id: string, text: string): Promise<ThreadCommandResult> {
    return runThreadCommand(this.commandHost(), id, text)
  }

  private commandHost(): CommandHost {
    return {
      db: this.db, history: this.history, exports: this.exports, checkpoints: this.checkpoints, nativeCli: this.nativeCli,
      read: id => this.read(id),
      save: (snapshot, options) => this.save(snapshot, options),
      create: context => this.create(context),
      configure: (id, input, revision) => this.configure(id, input, revision),
      interrupt: id => this.interrupt(id),
      send: (id, text) => this.send(id, text),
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
    const observations = Promise.allSettled([...this.observations.values()])
    await this.stateReader?.stop()
    await this.nativeCli?.closeHistoryReader?.()
    await Promise.allSettled([...this.nativePageLoads.values()])
    await Promise.resolve() // let already scheduled turn finalizers register before closing the database
    await Promise.allSettled([...this.finalizationTasks])
    await this.commandService?.stop?.()
    await this.modelService?.stop()
    for (const id of this.busy) {
      try {
        const snapshot = this.read(id)
        if (snapshot.thread.status === 'running' || snapshot.thread.status === 'approval') {
          settleVolatileThreadSnapshot(snapshot, 'shutdown')
          this.history.settleOpenOperations(snapshot.thread.id, 'unknown', 'OXESpace closed before the provider result was confirmed.')
          this.save(snapshot)
        }
      } catch { /* Workspace removed during auth preflight. */ }
    }
    this.busy.clear()
    this.finalizing.clear()
    this.turns.clear()
    for (const id of this.adapters.keys()) {
      try { const snapshot = this.read(id); snapshot.thread.connection = this.sessions.close(id); this.save(snapshot, { eventsFrom: snapshot.events.length }) } catch { /* deleted */ }
    }
    await Promise.allSettled([...this.adapters.values()].map(adapter => adapter.dispose()))
    await observations
    this.adapters.clear()
    for (const row of this.db.prepare('SELECT id FROM conversation_threads').all() as { id: string }[]) this.requests.invalidate(row.id)
  }

  private event(id: string, event: ThreadEvent, generation?: number): void {
    if (this.stopping) return
    this.lastActivity.set(id, Date.now())
    if (event.type === 'delta') {
      if (!this.deltas.has(id) && !this.threadExistsStmt.get(id)) { this.applyEvent(id, event); return }
      this.deltas.push(id, event, generation)
      return
    }
    this.deltas.flush(id)
    this.applyEvent(id, event, generation)
  }

  private storeContext(id: string, report: ThreadContextReport): void {
    try {
      const snapshot = this.read(id)
      snapshot.thread.contextReport = report
      this.save(snapshot, { eventsFrom: snapshot.events.length })
    } catch { /* Thread may have been deleted while the provider was reporting. */ }
  }

  private storeCost(id: string, turn: Extract<ThreadEvent, { type: 'turn-cost' }>): void {
    try {
      const snapshot = this.read(id), { type: _type, ...cost } = turn, now = Date.now()
      snapshot.thread.costReport = addTurnCost(repairLegacyCost(snapshot.thread.costReport), cost, now, snapshot.thread.provider === 'codex' ? 'codex-token-usage' : snapshot.thread.provider === 'antigravity' ? 'antigravity-usage' : 'claude-result-step')
      updateThreadPromptCacheOnCost(snapshot.thread, cost, now)
      this.save(snapshot, { eventsFrom: snapshot.events.length })
      const model = snapshot.thread.model ?? snapshot.thread.contextReport?.model
      try { this.usage.record({ ...cost, ...turnSteps(snapshot), threadId: id, projectRoot: snapshot.thread.rootPath, provider: snapshot.thread.provider, ...(model ? { model } : {}), at: now }) } catch { /* The ledger is best effort; the conversation keeps its own total. */ }
    } catch { /* Thread may have been deleted while the provider was reporting. */ }
  }

  /** Reads the provider's context report; only while idle, and a failure keeps the previous report. */
  async contextUsage(id: string): Promise<ThreadContextReport | null> {
    const adapter = this.adapters.get(id)
    const previous = this.readThread(id).contextReport ?? null
    if (!adapter?.contextUsage || this.busy.has(id) || this.finalizing.has(id)) return previous
    const report = await adapter.contextUsage().catch(() => null)
    if (!report) return previous
    this.storeContext(id, report)
    return report
  }

  /** OXE-520: the window's live feed of streamed text (thread:stream). */
  configureStream(listener: (threadId: string, chunks: ThreadStreamChunk[]) => void): void { this.deltas.setLive(listener) }

  private applyEvent(id: string, event: ThreadEvent, generation?: number): void {
    if (this.stopping) return
    if (event.type === 'context-usage') { this.storeContext(id, event.report); return }
    if (event.type === 'turn-cost') { this.storeCost(id, event); return }
    if (event.type === 'location') { this.placeObserver.storeLocation(id, event.cwd); return }
    let snapshot: ThreadSnapshot
    try { snapshot = this.read(id) } catch {
      this.busy.delete(id)
      const adapter = this.adapters.get(id)
      this.adapters.delete(id)
      void adapter?.dispose().catch(() => {})
      return
    }
    if (generation !== undefined && generation !== (snapshot.thread.generation ?? 1)) return
    this.placeObserver.collectPlaceEvidence(id, snapshot, event)
    this.placeObserver.trackPlaceHeads(id, event)
    const diagnostic = { thread: id, turn: snapshot.turns?.at(-1)?.id, generation }
    switch (event.type) {
      case 'tool': case 'subagent':
        recordRuntime(event.type, { ...diagnostic, task: event.id, state: event.state }); break
      case 'approval': case 'request':
        recordRuntime(event.type, { ...diagnostic, task: event.id, state: 'pending' }); break
      case 'approval-resolved': case 'request-resolved':
        recordRuntime(event.type, { ...diagnostic, task: event.id }); break
      case 'completed':
        recordRuntime('completed', { ...diagnostic, state: event.status, durationMs: this.deltas.sinceText(id) }); break // OXE-577: ms since the last text
      case 'turn-accepted': case 'continuation-started': case 'connection-closed':
        recordRuntime(event.type, diagnostic); break
    }
    if (event.type === 'connection-closed') {
      snapshot.thread.connection = this.sessions.close(id, event.at)
      this.save(snapshot, { eventsFrom: snapshot.events.length })
      return
    }
    if (event.type === 'native-signal') {
      snapshot.thread.connection = this.sessions.nativeSignal(id, event.at)
      this.save(snapshot, { eventsFrom: snapshot.events.length })
      return
    }
    // Side effects the reducer depends on run first, in the original order.
    if (event.type === 'request') {
      const adapter = this.adapters.get(id)
      event.request.generation = snapshot.thread.generation ?? 1
      const policy = this.policy.evaluate(snapshot.thread.rootPath, event.request, effectiveAdapterConfiguration(snapshot.thread, { access: snapshot.thread.access, mode: snapshot.thread.mode, customAgentId: snapshot.thread.customAgentId }).access, id)
      if (policy) attachPolicy(event.request, policy)
      if (adapter?.respondRequest) this.requests.register(id, event.request, response => adapter.respondRequest!(event.id, response), expired => {
        try { this.event(id, { type: 'request-resolved', id: expired.id, state: 'expired', resolution: 'unknown', resolvedAt: expired.resolvedAt }, expired.generation) }
        catch { /* The conversation may have been deleted while the timer was pending. */ }
      })
    } else if (event.type === 'request-resolved' && event.state !== 'pending') {
      this.requests.settle(id, event.id, event.state)
    }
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
    if (event.type === 'subagent') {
      const background = backgroundSummary(snapshot.events)
      if (JSON.stringify(background) !== JSON.stringify(snapshot.thread.background)) {
        if (background) snapshot.thread.background = background
        else delete snapshot.thread.background
        save ??= { eventsFrom: snapshot.events.length }
      }
    }
    this.runEffects(id, snapshot, event, result.before)
    if (save) this.save(snapshot, save)
    this.runEffects(id, snapshot, event, result.after)
    if (event.type === 'request' && event.request.policy && event.request.policy.decision !== 'ask' && this.adapters.get(id)?.respondRequest) {
      // After the adapter has finished announcing the request (Claude emits `approval` right after it).
      const request = event.request
      queueMicrotask(() => { void this.applyPolicy(id, request) })
    }
  }

  private applyPolicy(id: string, request: ThreadRequest): Promise<void> { return this.policy.apply(id, request) }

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
  debugEvents(id: string, options: { filter?: string; before?: number; limit?: number } = {}): ThreadDebugPage {
    this.readThread(id)
    return this.history.debugEvents(id, options)
  }

  autoApproveReads(): boolean { return this.policy.autoApproveReads() }

  setAutoApproveReads(enabled: boolean): boolean { return this.policy.setAutoApproveReads(enabled) }

  auditLog(id: string, options: { scope?: 'thread' | 'project'; before?: number; limit?: number } = {}): ThreadAuditEntry[] {
    return this.policy.auditLog(id, options)
  }

  /** Executes reducer effects; the only place event handling touches ownership, history and timers. */
  private runEffects(id: string, snapshot: ThreadSnapshot, event: ThreadEvent, effects: KernelEffect[]): void {
    for (const effect of effects) {
      switch (effect.kind) {
        case 'busy-add': this.busy.add(id); break
        case 'busy-delete': this.busy.delete(id); break
        case 'finalizing-add': this.finalizing.add(id); break
        case 'operation': this.history.transitionOperation(id, effect.operationId, effect.state, effect.error); break
        case 'release-attachments': void this.releaseAttachments(id, effect.attachmentIds); break
        case 'refresh-capabilities': {
          const adapter = this.adapters.get(id)
          if (adapter) snapshot.thread.capabilities = threadCapabilityManifest(snapshot.thread.provider, adapter.capabilities, snapshot.thread.connection?.state === 'connected', adapter.evidence, snapshot.thread)
          break
        }
        case 'finalize': queueMicrotask(() => {
          const task = this.finalizeTurnThenDrain(id, effect.status, effect.turnId, effect.captureDiff)
          this.finalizationTasks.add(task)
          void task.finally(() => this.finalizationTasks.delete(task)).catch(() => {})
        }); break
        case 'drain': queueMicrotask(() => void this.drainQueue(id)); break
        case 'refresh-context': queueMicrotask(() => void this.contextUsage(id)); break
        case 'memory-event': this.memoryEvent?.(snapshot, event); break
      }
    }
  }

  private save(snapshot: ThreadSnapshot, options?: ThreadHistoryWriteOptions): void {
    snapshot.thread.updatedAt = Date.now()
    if (!options) this.history.rewriteHistory(snapshot)
    else if (options.eventsFrom === snapshot.events.length && !options.operationId) this.history.updateThreadMetadata(snapshot.thread)
    else this.history.persistFrom(snapshot, options.eventsFrom ?? 0, options.operationId)
    this.snapshots.delete(snapshot.thread.id); this.snapshots.set(snapshot.thread.id, snapshot)
    this.trimSnapshots()
    this.changed(snapshot.thread.id, snapshot.thread)
  }

  private resolveAttachments(id: string, attachmentIds: string[]): Promise<import('../../../../shared/types/thread').ThreadAttachment[]> {
    if (!attachmentIds.length) return Promise.resolve([])
    if (!this.attachmentStore) return Promise.reject(Error('Attachments are unavailable'))
    return this.attachmentStore.resolve(id, attachmentIds)
  }

  private async releaseAttachments(id: string, attachmentIds: string[]): Promise<void> {
    if (this.attachmentStore && attachmentIds.length) await Promise.allSettled(attachmentIds.map(attachmentId => this.attachmentStore!.remove(id, attachmentId)))
  }

  private async finalizeTurnThenDrain(id: string, status: 'completed' | 'interrupted' | 'failed', turnId: string | undefined, captureDiff: boolean, drain = true): Promise<void> {
    try { await this.turns.finalize(id, status, turnId, captureDiff, () => { this.finalizing.delete(id) }) }
    finally { this.finalizing.delete(id); if (drain) await this.drainQueue(id) }
  }

  /** One provider process per conversation: callers that arrive while it is opening share that connection. */
  private connectAdapter(id: string, thread: ConversationThread, runPreflight = true): Promise<AgentConversationAdapter> {
    const pending = this.connecting.get(id)
    if (pending) return pending
    const opening = this.openAdapter(id, thread, runPreflight)
    this.connecting.set(id, opening)
    const release = (): void => { if (this.connecting.get(id) === opening) this.connecting.delete(id) }
    opening.then(release, release)
    return opening
  }

  private async openAdapter(id: string, thread: ConversationThread, runPreflight: boolean): Promise<AgentConversationAdapter> {
    // An idle suspension still closing this conversation's process finishes first.
    await this.suspending.get(id)
    const existing = this.adapters.get(id)
    if (existing && !existing.closed) { this.lastActivity.set(id, Date.now()); return existing }
    if (existing?.closed) this.adapters.delete(id)
    this.assertNativeSessionAvailable(id, thread.provider, thread.nativeSessionId)
    if (runPreflight) await this.preflight?.(thread)
    if (!this.sessions.get(id) && thread.connection) this.sessions.restore(id, thread.connection)
    if (!this.sessions.canAttempt(id)) throw Error(`Provider connection is cooling down until ${new Date(this.sessions.get(id)!.nextRetryAt!).toLocaleTimeString()}.`)
    const connecting = this.read(id)
    connecting.thread.connection = this.sessions.begin(id)
    this.save(connecting, { eventsFrom: connecting.events.length })
    const proxyGrant = this.hostsProxy?.grant({ conversationId: id })
    let adapter: AgentConversationAdapter | undefined
    try {
      adapter = await this.factory(thread, proxyGrant?.env)
      if (proxyGrant && adapter) { const orig = adapter.dispose.bind(adapter); adapter.dispose = async () => { try { await orig() } finally { proxyGrant.revoke() } } }
      if (this.stopping) { await adapter.dispose(); throw Error('Application is shutting down') }
      this.adapters.set(id, adapter)
      this.lastActivity.set(id, Date.now())
      this.sessionGrants.delete(id)
      const latest = this.read(id)
      latest.thread.capabilities = threadCapabilityManifest(latest.thread.provider, adapter.capabilities, false, adapter.evidence, latest.thread)
      this.save(latest, { eventsFrom: latest.events.length })
      const owned = adapter, generation = latest.thread.generation ?? 1
      await adapter.start({ rootPath: latest.thread.rootPath, nativeSessionId: latest.thread.nativeSessionId ?? latest.thread.forkFromNativeSessionId ?? null, ...effectiveAdapterConfiguration(latest.thread, { model: latest.thread.model, reasoningEffort: latest.thread.reasoningEffort, access: latest.thread.access, networkAccess: latest.thread.networkAccess ?? false, approvalPolicy: latest.thread.approvalPolicy ?? 'on-request', mode: latest.thread.mode, hooksEnabled: latest.thread.hooksEnabled ?? false }) }, event => { if (this.adapters.get(id) === owned) this.event(id, event, generation) })
      const connected = this.read(id)
      connected.thread.capabilities = threadCapabilityManifest(connected.thread.provider, adapter.capabilities, true, adapter.evidence, connected.thread)
      connected.thread.connection = this.sessions.connected(id)
      this.save(connected, { eventsFrom: connected.events.length })
      return adapter
    } catch (cause) {
      if (adapter && this.adapters.get(id) === adapter) this.adapters.delete(id); proxyGrant?.revoke()
      await adapter?.dispose().catch(() => {})
      // A removed worktree makes the provider fail to start with a spawn error; say what actually happened.
      const error = explainMissingFolder(cause, thread.rootPath)
      try {
        const degraded = this.read(id)
        degraded.thread.connection = this.sessions.failed(id, error instanceof Error ? error.message : 'Provider connection failed')
        this.save(degraded, { eventsFrom: degraded.events.length })
      } catch { /* Thread may have been deleted while the provider was starting. */ }
      throw error
    }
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
      send: (id, t, a, origin) => this.send(id, t, a, origin), interrupt: id => this.interrupt(id),
      beginTurn: (id, turnId, thread, label, baseline) => this.turns.begin(id, turnId, workingRootOf(thread), label, baseline)
    }
  }

  private assertNativeSessionAvailable(id: string, provider: ConversationThread['provider'], nativeSessionId: string | null): void {
    assertNativeSessionFree(this.adapters.keys(), otherId => this.read(otherId).thread, id, provider, nativeSessionId)
  }
}
