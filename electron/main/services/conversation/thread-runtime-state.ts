import type { AppDatabase } from '../../db'
import type { AgentConversationAdapter, ConversationThread, ThreadEvent, ThreadSnapshot, ThreadAuditEntry, ThreadPermissionRule, ThreadUsageSummary, ThreadDebugPage } from '../../../../shared/types/thread'
import { idleSuspendMinutes, setIdleSuspendMinutes, type IdleActivity } from './thread-idle'
import { newConversationAccess, setNewConversationAccess } from './thread-defaults'
import type { ThreadAccess } from '../../../../shared/threadAccess'
import { ThreadHistory, type ThreadHistoryWriteOptions } from './thread-history'
import { ThreadSnapshotCache } from './thread-snapshot-cache'
import { ThreadDeltaStream, streamOwner, streamPosition } from './thread-delta-stream'
import { ContextReads } from './thread-context'
import { ThreadRequestRegistry } from './thread-request-registry'
import { ThreadSessionSupervisor } from './thread-session-supervisor'
import { ThreadExportService } from './thread-export.service'
import { ThreadPortableService } from './thread-portable'
import { ThreadCheckpointService } from './thread-checkpoints'
import { markUndoIncomplete, ThreadTurnTracker } from './thread-turns'
import { ThreadPermissionStore } from './thread-permissions'
import { ThreadPolicy } from './thread-policy'
import { ThreadUsageLedger } from './thread-usage'
import { ThreadObservations } from './thread-observe'
import { ThreadPlaceStore } from './thread-places'
import { ThreadPlaceObserver } from './thread-place-observer'
import { ThreadPlaceActions } from './thread-place-actions'
import type { ThreadCollision, ThreadPane, ThreadPaneSource, ThreadPathResolution, ThreadPlace, ThreadPlaceActionResult, ThreadPlaceDiff, ThreadPlaceDriftAnswer, ThreadPlaceReadResult, ThreadPlaces, ThreadPlaceUndoInput, ThreadPlaceUndoResult } from '../../../../shared/types/thread-places'
import type { MainMessage } from '../../../../shared/messages'
import { LaunchStops } from './thread-launch'
import { ThreadChangeListeners } from './thread-orchestrator-helpers'

/** Per-manager stores, observers and lifetime state shared by the conversation operations. */
export abstract class ThreadRuntimeState {
  abstract read(id: string): ThreadSnapshot
  abstract readThread(id: string): ConversationThread
  protected abstract save(snapshot: ThreadSnapshot, options?: ThreadHistoryWriteOptions, preserveUpdatedAt?: boolean): void
  protected abstract event(id: string, event: ThreadEvent, generation?: number): void
  protected abstract applyEvent(id: string, event: ThreadEvent, generation?: number): void

  protected readonly changeListeners = new ThreadChangeListeners()
  subscribe(id: string, listener: (id: string) => void): () => void { return this.changeListeners.subscribe(id, listener) }
  protected changed(id: string, thread?: ConversationThread): void {
    this.notifyChanged(id, thread)
    this.changeListeners.emit(id)
  }
  protected readonly threadExistsStmt: ReturnType<AppDatabase['prepare']>; protected readonly history: ThreadHistory
  /** Full snapshots are retained only for active main-process work. Renderer reads stay paginated. */
  protected readonly snapshots: ThreadSnapshotCache = new ThreadSnapshotCache(id => this.busy.has(id) || this.starting.has(id) || this.finalizing.has(id) || this.configuring.has(id) || this.observations.has(id) || this.nativePageLoads.has(id) || this.deltas.has(id))
  /** Deltas batched for the history and sent to the window every frame (thread-delta-stream.ts, OXE-520). */
  protected readonly deltas: ThreadDeltaStream = new ThreadDeltaStream((id, event, generation) => this.applyEvent(id, event, generation),
    (id, messageId, generation): number => streamPosition(this.snapshots.get(id), messageId, generation),
    id => streamOwner(this.snapshots.get(id)))
  protected readonly adapters = new Map<string, AgentConversationAdapter>()
  protected readonly observations = new ThreadObservations()
  protected readonly requests = new ThreadRequestRegistry()
  protected readonly sessions = new ThreadSessionSupervisor()
  protected readonly exports: ThreadExportService
  protected readonly portable = new ThreadPortableService()
  protected readonly checkpoints: ThreadCheckpointService
  protected readonly permissions: ThreadPermissionStore
  protected readonly policy: ThreadPolicy
  protected readonly usage: ThreadUsageLedger
  /** Checkpoints and working-tree baselines of running turns. */
  protected readonly turns: ThreadTurnTracker
  /** F4 places per conversation, from evidence (migration 095). */
  protected readonly placeStore: ThreadPlaceStore
  /** F4 places, drift, place diff and read, cwd, panes and collisions (thread-place-observer.ts). */
  protected readonly placeObserver: ThreadPlaceObserver
  protected readonly placeActions = new ThreadPlaceActions(() => this.db, id => this.places(id))
  protected paneSource: () => ThreadPaneSource[] = () => []
  protected terminalHost?: import('./side-chat-context').ThreadSideTerminalHost
  protected hostsProxy?: { grant(origin: { conversationId: string }): { env: Record<string, string>; revoke(): void } }
  protected readonly busy = new Set<string>()
  protected readonly nativePageLoads = new Map<string, Promise<void>>()
  protected readonly finalizing = new Set<string>()
  protected readonly contextReads = new ContextReads()
  protected readonly finalizationTasks = new Set<Promise<void>>()
  protected stopping = false
  protected readonly configuring = new Set<string>()
  /** Last provider event, message or connection per live adapter; drives idle suspension. */
  protected readonly lastActivity = new Map<string, IdleActivity>()
  /** Live sessions holding "allow for the session" grants, which a restarted process would forget. */
  protected readonly sessionGrants = new Set<string>()
  protected readonly suspending = new Map<string, Promise<void>>()
  /** A send that is starting a turn and has not reserved the conversation as busy yet. */
  protected readonly starting = new Set<string>()
  /** Stops sent while a turn is still starting, kept until the turn can be stopped (CHAT-2). */
  protected readonly launches = new LaunchStops()
  /** Conversations whose running turn the user stopped to send a queued message: that stop does not pause the queue. */
  protected readonly sendNowAfterStop = new Set<string>()
  /** Provider connections being opened, so two callers share one process instead of orphaning one. */
  protected readonly connecting = new Map<string, { owner: string; promise: Promise<AgentConversationAdapter> }>()

  protected constructor(protected readonly db: AppDatabase, protected readonly notifyChanged: (id: string, thread?: ConversationThread) => void) {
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

  /** Records a decision; auditing never interrupts the action it describes. */
  protected audit(id: string, entry: Omit<ThreadAuditEntry, 'id' | 'at' | 'threadId' | 'projectRoot'>): void { this.policy.audit(id, entry) }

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
}
