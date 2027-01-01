import { ExecutionJournal, type Change } from './execution-journal'
import { evidenceCopy, toolEvidence } from './thread-evidence'
import { createHash, randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db'
import type { Statement } from 'better-sqlite3'
import type { ThreadDebugPage, ThreadDebugRow, ConversationThread, ThreadArtifact, ThreadDelivery, ThreadDelta, ThreadSyncCursor, ThreadRequest, ThreadEvent, ThreadTurn, ThreadSnapshot, ThreadHistoryPage, ThreadOperation, ThreadOperationKind, ThreadOperationState, ThreadPendingRequestSummary } from '../../../../shared/types/thread'
import { parseThreadPatch } from '../../../../shared/threadPatch'
import { compileDebugFilter, debugFilterTerms, summarizeThreadEvent } from '../../../../shared/threadDebug'
import { rustChat, rustChatEnabled } from './rust-chat'
import { selectInterruptedTools } from './thread-crash-recovery'
import { canTransitionThreadOperation, createThreadEventEnvelope, deriveThreadDelivery } from './thread-event-envelope'
import { MainRefusal } from '../main-refusal'
import { parseThreadRow, readThreadTitle } from './thread-title'

const DELIVERY_LIMIT = 250
/** A client further behind than this rereads the window instead of paging deltas. */
const DELTA_LIMIT = 500
const PATCH_LIMIT = 512 * 1024
const EARLIER_PAGE_BYTES = 512 * 1024
const ARTIFACT_LIMIT = 64 * 1024 * 1024
/** Events the debug inspector reads per request, and the size of each payload it returns. */
const DEBUG_SCAN_LIMIT = 20000
const DEBUG_PAYLOAD_LIMIT = 20000
const DEBUG_SEARCH_LIMIT = 100000
type DebugOptions = { filter?: string; before?: number; limit?: number }
type DebugRecord = { seq: number; turn_id: string | null; data_json: string; event_id: string | null; operation_id: string | null; created_at: number | null; execution_seq: number | null; execution_id: string | null }

async function historyCandidates(rows: DebugRecord[], filter: string): Promise<DebugRecord[]> {
  const { include, exclude } = debugFilterTerms(filter)
  if (include.length + exclude.length === 0 || include.length + exclude.length > 32) return rows
  let bytes = 0
  for (const row of rows) {
    bytes += Buffer.byteLength(row.data_json)
    if (bytes > 1024 * 1024) return rows
  }
  const result = await rustChat<{ version: number; candidates: number[] }>('history', { include, exclude, rows: rows.map(row => row.data_json) })
  if (result?.version !== 1 || !Array.isArray(result.candidates) || result.candidates.length > rows.length) return rows
  let previous = -1
  for (const index of result.candidates) {
    if (!Number.isInteger(index) || index <= previous || index >= rows.length) return rows
    previous = index
  }
  return result.candidates.map(index => rows[index])
}

export interface ThreadHistoryWriteOptions {
  /** Create the operation in the same transaction as its first message. */
  startTurnId?: string
  queueReservation?: string
  queueReceipt?: string
  queuedInputId?: string
  /** Only the explicit person-initiated Continue command sets these occurrence references or unambiguous legacy IDs. */
  continuedToolIds?: ReadonlySet<string>
  /** First event that may have changed. Earlier rows remain untouched. */
  eventsFrom?: number
  /** First turn that may have changed. Defaults to the current tail. */
  turnsFrom?: number
  operationId?: string
}

export interface ThreadOperationInput {
  id?: string
  threadId: string
  turnId?: string
  generation: number
  kind: ThreadOperationKind
  state?: ThreadOperationState
  createdAt?: number
}

function threadOrder(a: ConversationThread, b: ConversationThread): number {
  return Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt
}

/** Indexed events and separately fetched immutable evidence. Legacy JSON stays readable. */
export class ThreadHistory {
  private readonly journal: ExecutionJournal
  constructor(private readonly db: AppDatabase) { this.journal = new ExecutionJournal(db) }

  replayExecution(id: string) { return this.journal.replay(id) }

  /** OXE-351 (b): each SQL text is compiled once for this database and reused; a better-sqlite3 statement can run again. */
  private readonly statements = new Map<string, Statement<unknown[]>>()

  private prepare(sql: string): Statement<unknown[]> {
    let statement = this.statements.get(sql)
    if (!statement) {
      statement = this.db.prepare(sql)
      this.statements.set(sql, statement)
    }
    return statement
  }

  read(id: string): ThreadSnapshot {
    const row = this.prepare('SELECT data_json, events_json, history_version FROM conversation_threads WHERE id = ?').get(id) as { data_json: string; events_json: string; history_version: number } | undefined
    if (!row) throw new MainRefusal('thread.notFound', {})
    if (!row.history_version) this.write({ thread: JSON.parse(row.data_json), events: JSON.parse(row.events_json) })
    const thread = parseThreadRow<ConversationThread>(row.data_json)
    this.journal.reconcile(thread, true)
    return { thread,
      events: (this.prepare('SELECT data_json FROM conversation_events WHERE thread_id = ? ORDER BY seq').all(id) as { data_json: string }[]).map(value => JSON.parse(value.data_json)),
      turns: (this.prepare("SELECT data_json FROM conversation_turns WHERE thread_id = ? ORDER BY json_extract(data_json, '$.sequence')").all(id) as { data_json: string }[]).map(value => JSON.parse(value.data_json)) }
  }

  /**
   * The conversation's metadata without its events, for callers that only need the thread (its provider, root
   * path, configuration). Undefined for a pre-journal conversation, which read() migrates first.
   */
  readThread(id: string): ConversationThread | undefined {
    const row = this.prepare('SELECT data_json, history_version FROM conversation_threads WHERE id = ?').get(id) as { data_json: string; history_version: number } | undefined
    if (!row) throw new MainRefusal('thread.notFound', {})
    return row.history_version ? parseThreadRow<ConversationThread>(row.data_json) : undefined
  }

  /** Distinct tool names without loading full event payloads (keeps long-thread heap/RSS flat). */
  readToolNames(id: string): Array<{ id: string; name: string }> {
    const row = this.prepare('SELECT history_version, events_json FROM conversation_threads WHERE id = ?').get(id) as { history_version: number; events_json: string } | undefined
    if (!row) throw new MainRefusal('thread.notFound', {})
    if (!row.history_version) {
      const events = JSON.parse(row.events_json) as ThreadEvent[]
      return events.filter((e): e is Extract<ThreadEvent, { type: 'tool' }> => e.type === 'tool' && e.name !== 'Tool result').map(e => ({ id: e.id, name: e.name }))
    }
    return this.prepare("SELECT json_extract(data_json, '$.id') AS id, json_extract(data_json, '$.name') AS name FROM conversation_events WHERE thread_id = ? AND json_extract(data_json, '$.type') = 'tool' AND json_extract(data_json, '$.name') != 'Tool result' ORDER BY seq").all(id) as Array<{ id: string; name: string }>
  }

  /** Background command subagent events only, without loading message/tool rows. */
  readBackgroundEvents(id: string): ThreadEvent[] {
    const row = this.prepare('SELECT history_version, events_json FROM conversation_threads WHERE id = ?').get(id) as { history_version: number; events_json: string } | undefined
    if (!row) throw new MainRefusal('thread.notFound', {})
    if (!row.history_version) {
      const events = JSON.parse(row.events_json) as ThreadEvent[]
      return events.filter(e => e.type === 'subagent' && e.action === 'Background command')
    }
    return (this.prepare("SELECT data_json FROM conversation_events WHERE thread_id = ? AND json_extract(data_json, '$.type') = 'subagent' AND json_extract(data_json, '$.action') = 'Background command' ORDER BY seq").all(id) as { data_json: string }[]).map(v => JSON.parse(v.data_json))
  }


  /** OXE-346: the originating conversation recorded by oxespace_thread_create (mcp_thread_handoffs), if any. */
  private handoffOrigin(id: string): string | null {
    const row = this.prepare('SELECT origin_thread_id FROM mcp_thread_handoffs WHERE destination_thread_id = ? ORDER BY created_at ASC LIMIT 1').get(id) as { origin_thread_id: string } | undefined
    return row?.origin_thread_id && row.origin_thread_id !== id ? row.origin_thread_id : null
  }

  /** The close dialog only needs active titles. Avoid turn and handoff queries
   * for every idle thread, while retaining the sidebar order and title rules. */
  runningForClose(): Pick<ConversationThread, 'id' | 'title'>[] {
    // Equal pins and timestamps keep the catalog scan order across both index keys.
    const rows = this.prepare(`SELECT data_json FROM conversation_threads
      WHERE json_extract(data_json, '$.status') IN ('running', 'approval')
      ORDER BY rowid`).all() as { data_json: string }[]
    return rows.map(row => parseThreadRow<ConversationThread>(row.data_json))
      .sort(threadOrder)
      .map(({ id, title }) => ({ id, title }))
  }

  /** Every conversation with its latest turn status and delegated handoff parent from SQLite (OXE-346). */
  listThreads(selection?: string | string[]): ConversationThread[] {
    // Legacy manager calls select a workspace. Sidebar refreshes pass an array of thread IDs.
    const filter = typeof selection === 'string'
      ? " WHERE json_extract(data_json, '$.workspaceId') = ?"
      : selection ? ' WHERE id IN (SELECT value FROM json_each(?))' : ''
    const params = selection === undefined ? [] : [typeof selection === 'string' ? selection : JSON.stringify(selection)]
    return (this.prepare(`SELECT data_json,
      (SELECT json_extract(turn.data_json, '$.status') FROM conversation_turns turn
       WHERE turn.thread_id = conversation_threads.id
       ORDER BY json_extract(turn.data_json, '$.sequence') DESC LIMIT 1) AS last_turn_status,
      (SELECT handoff.origin_thread_id FROM mcp_thread_handoffs handoff
       WHERE handoff.destination_thread_id = conversation_threads.id
       ORDER BY handoff.created_at ASC LIMIT 1) AS handoff_origin_id
      FROM conversation_threads${filter}`).all(...params) as { data_json: string; last_turn_status: ConversationThread['lastTurnStatus'] | null; handoff_origin_id: string | null }[])
      .map(row => {
        const thread = parseThreadRow<ConversationThread>(row.data_json)
        if (!thread.lastTurnStatus && row.last_turn_status) thread.lastTurnStatus = row.last_turn_status
        if (!thread.parentThreadId && row.handoff_origin_id && row.handoff_origin_id !== thread.id) thread.parentThreadId = row.handoff_origin_id
        return thread
      })
      .sort(threadOrder)
  }

  /** Bounded projection for the renderer. Main-process operations keep using read(). */
  readWindow(id: string, limit = 250, turnWindow?: 1): ThreadSnapshot {
    let row = this.prepare('SELECT data_json, events_json, history_version FROM conversation_threads WHERE id = ?').get(id) as { data_json: string; events_json: string; history_version: number } | undefined
    if (!row) throw new MainRefusal('thread.notFound', {})
    if (!row.history_version) {
      this.write({ thread: JSON.parse(row.data_json), events: JSON.parse(row.events_json) })
      row = this.prepare('SELECT data_json, events_json, history_version FROM conversation_threads WHERE id = ?').get(id) as typeof row
    }
    const thread = parseThreadRow<ConversationThread>(row!.data_json)
    this.journal.reconcile(thread)
    // The delivery journal and the changes dock consume a suffix independently
    // of the current event page. One extra indexed row detects truncation.
    const recent = turnWindow ? this.recentTurns(id, DELIVERY_LIMIT + 1) : undefined
    const partial = recent && recent.length > DELIVERY_LIMIT
    const { page, live } = this.readPage(id, undefined, limit, partial ? 1 : undefined, thread)
    if (!thread.parentThreadId) {
      const origin = this.handoffOrigin(id)
      if (origin) thread.parentThreadId = origin
    }
    const turns = recent ?? this.turns(id)
    if (partial) {
      turns.shift()
      const loaded = new Set(turns.map(turn => turn.id))
      const extra = page.turns!.filter(turn => !loaded.has(turn.id))
      if (extra.length) {
        turns.push(...extra)
        turns.sort((a, b) => a.sequence - b.sequence)
      }
    }
    return {
      thread,
      events: page.events,
      deliveries: this.deliveries(id, thread, turns),
      pendingRequests: this.pendingRequests(id, thread),
      turns,
      ...(partial && { turnWindow: 1 as const }),
      sync: this.cursor(id),
      page: { ...(page.before !== undefined ? { before: page.before } : {}), hasMore: page.hasMore, total: page.total, live }
    }
  }

  /**
   * Everything that changed after `cursor`, or a reset when the cursor cannot be
   * trusted (history was truncated or re-based, or the client is far behind).
   * Only live events are incremental; imported native pages change the epoch.
   */
  readSince(id: string, cursor: ThreadSyncCursor): ThreadDelta {
    const row = this.prepare('SELECT data_json, history_version, epoch, revision FROM conversation_threads WHERE id = ?').get(id) as { data_json: string; history_version: number; epoch: string | null; revision: number } | undefined
    if (!row) throw new MainRefusal('thread.notFound', {})
    if (!row.history_version || !row.epoch) return { ok: false, reset: 'unknown' }
    if (row.epoch !== cursor.epoch) return { ok: false, reset: 'epoch' }
    if (cursor.revision > row.revision) return { ok: false, reset: 'unknown' }
    // Seek by revision first. A page that overflows is discarded in full, so
    // only a complete delta ever needs to be ordered by its timeline slots.
    // For resets, probe the covering index before materializing hundreds of
    // potentially large message bodies. Keep the guard below for concurrent writers.
    if (this.prepare('SELECT 1 FROM conversation_events WHERE thread_id = ? AND rev > ? LIMIT 1 OFFSET ?')
      .get(id, cursor.revision, DELTA_LIMIT)) return { ok: false, reset: 'limit' }
    const rows = this.prepare('SELECT seq, data_json FROM conversation_events WHERE thread_id = ? AND rev > ? ORDER BY rev LIMIT ?').all(id, cursor.revision, DELTA_LIMIT + 1) as { seq: number; data_json: string }[]
    if (rows.length > DELTA_LIMIT) return { ok: false, reset: 'limit' }
    rows.sort((a, b) => a.seq - b.seq)
    const thread: ConversationThread = JSON.parse(row.data_json)
    if (!thread.parentThreadId) {
      const origin = this.handoffOrigin(id)
      if (origin) thread.parentThreadId = origin
    }
    // Patches include edits at any depth. Delivery reconciliation needs only the
    // latest operations, even when a much older prompt has just been edited.
    const changed = cursor.turnPatches ? this.prepare('SELECT data_json FROM conversation_turns WHERE thread_id = ? AND rev > ? LIMIT ?')
      .all(id, cursor.revision, DELTA_LIMIT + 1) as { data_json: string }[] : undefined
    if (changed && changed.length > DELTA_LIMIT) return { ok: false, reset: 'limit' }
    const turns = changed ? changed.map(value => JSON.parse(value.data_json) as ThreadTurn).sort((a, b) => a.sequence - b.sequence) : this.turns(id)
    const recent = changed ? this.recentTurns(id, DELIVERY_LIMIT) : turns
    if (changed && !thread.lastTurnStatus) thread.lastTurnStatus = recent.at(-1)?.status
    const live = (this.prepare('SELECT COUNT(*) AS count FROM conversation_events WHERE thread_id = ?').get(id) as { count: number }).count
    return { ok: true, epoch: row.epoch, revision: row.revision, live, thread, turns, ...(changed && { turnsFromRevision: cursor.revision }),
      events: rows.map(value => ({ seq: value.seq, event: JSON.parse(value.data_json) as ThreadEvent })),
      deliveries: this.deliveries(id, thread, recent), pendingRequests: this.pendingRequests(id, thread) }
  }

  private cursor(id: string): ThreadSyncCursor | undefined {
    const row = this.prepare('SELECT epoch, revision FROM conversation_threads WHERE id = ?').get(id) as { epoch: string | null; revision: number } | undefined
    return row?.epoch ? { epoch: row.epoch, revision: row.revision } : undefined
  }

  private recentTurns(id: string, limit: number): ThreadTurn[] {
    return (this.prepare("SELECT data_json FROM conversation_turns WHERE thread_id = ? ORDER BY json_extract(data_json, '$.sequence') DESC LIMIT ?")
      .all(id, limit) as { data_json: string }[]).reverse().map(value => JSON.parse(value.data_json) as ThreadTurn)
  }

  private turns(id: string): ThreadTurn[] {
    return (this.prepare("SELECT data_json FROM conversation_turns WHERE thread_id = ? ORDER BY json_extract(data_json, '$.sequence')").all(id) as { data_json: string }[]).map(value => JSON.parse(value.data_json) as ThreadTurn)
  }

  /**
   * The same pending-request read as a conversation's window, across every conversation waiting for approval, each
   * request with its conversation. The one read behind the activity center's list and the remote gateway's
   * `pendingRequests` topic. CROSS JOIN keeps the waiting conversations as the outer loop, so only their events are read.
   */
  pendingRequestRows(limit = 200): Array<{ thread: ConversationThread; request: ThreadRequest }> {
    const rows = this.prepare(`SELECT t.data_json AS thread_json, e.data_json AS event_json
      FROM conversation_threads t CROSS JOIN conversation_events e ON e.thread_id = t.id
      WHERE json_extract(t.data_json, '$.status') = 'approval' AND json_extract(e.data_json, '$.type') = 'request' AND json_extract(e.data_json, '$.request.state') = 'pending'
      ORDER BY e.thread_id, e.seq LIMIT ?`).all(limit) as { thread_json: string; event_json: string }[]
    return rows.map(row => ({ thread: JSON.parse(row.thread_json) as ConversationThread, request: (JSON.parse(row.event_json) as Extract<ThreadEvent, { type: 'request' }>).request }))
  }

  /** That read as titles only: the activity center points at a request, it never answers one. */
  pendingRequestsAll(limit = 200): ThreadPendingRequestSummary[] {
    return this.pendingRequestRows(limit).map(({ thread, request }) => ({
      threadId: thread.id, workspaceId: thread.workspaceId, threadTitle: readThreadTitle(thread.title), requestId: request.id, kind: request.kind, title: request.title, createdAt: request.createdAt, generation: request.generation,
      ...(request.impact ? { impact: { risk: request.impact.risk, reversible: request.impact.reversible } } : {})
    }))
  }

  /**
   * The person's window's read (desktop IPC only, the phone's protocol does not use it): the summaries above plus the
   * command an approval would run and the permission rules' verdict. The OxeChat sidebar's mini card (OXE-166) shows the
   * real command and labels a critical one from the verdict, never from the agent's text.
   */
  pendingRequestsForWindow(limit = 200): ThreadPendingRequestSummary[] {
    return this.pendingRequestRows(limit).map(({ thread, request }) => ({
      threadId: thread.id, workspaceId: thread.workspaceId, threadTitle: readThreadTitle(thread.title), requestId: request.id, kind: request.kind, title: request.title, createdAt: request.createdAt, generation: request.generation,
      ...(request.impact ? { impact: { risk: request.impact.risk, reversible: request.impact.reversible } } : {}),
      ...(typeof request.command === 'string' && request.command ? { command: request.command } : {}),
      ...(request.policy ? { policy: { decision: request.policy.decision, ...(request.policy.risk ? { risk: request.policy.risk } : {}), ...(request.policy.level ? { level: request.policy.level } : {}), ...(request.policy.guarded ? { guarded: true as const } : {}) } } : {})
    }))
  }

  /**
   * OXE-413 · A conversation's pending requests alone, for the approval notifier that reads them on every change. It
   * read the whole window (250 events parsed, turns, deliveries) to keep only this list, which is empty unless the
   * conversation waits for approval. A pre-journal conversation still goes through readWindow, which migrates it.
   */
  pendingRequestsOf(id: string): ThreadRequest[] {
    const row = this.prepare('SELECT data_json, history_version FROM conversation_threads WHERE id = ?').get(id) as { data_json: string; history_version: number } | undefined
    if (!row) throw new MainRefusal('thread.notFound', {})
    if (!row.history_version) return this.readWindow(id).pendingRequests ?? []
    return this.pendingRequests(id, parseThreadRow<ConversationThread>(row.data_json))
  }

  private pendingRequests(id: string, thread: ConversationThread): ThreadRequest[] {
    if (thread.status !== 'approval') return []
    return (this.prepare("SELECT data_json FROM conversation_events WHERE thread_id = ? AND json_extract(data_json, '$.type') = 'request' AND json_extract(data_json, '$.request.state') = 'pending' ORDER BY seq").all(id) as { data_json: string }[])
      .map(value => (JSON.parse(value.data_json) as Extract<ThreadEvent, { type: 'request' }>).request)
  }

  /**
   * Delivery state keyed by user-message id. A user message's id is its turn id
   * (direct send) or the queued item's id (drained), and both carry the id of
   * the operation that delivered them. Bounded to the newest operations.
   */
  private deliveries(threadId: string, thread: ConversationThread, turns: ThreadTurn[]): Record<string, ThreadDelivery> {
    const byOperation = new Map<string, string>()
    const acknowledged = new Set(turns.slice(-DELIVERY_LIMIT).filter(turn => turn.inputAcknowledged).map(turn => turn.operationId))
    for (const turn of turns.slice(-DELIVERY_LIMIT)) if (turn.operationId) byOperation.set(turn.operationId, turn.id)
    for (const item of thread.queue ?? []) if (item.operationId) byOperation.set(item.operationId, item.id)
    if (!byOperation.size) return {}
    const rows = this.prepare("SELECT id, state, error, updated_at FROM conversation_operations WHERE thread_id = ? AND kind IN ('turn', 'queue') ORDER BY created_at DESC LIMIT ?")
      .all(threadId, DELIVERY_LIMIT * 2) as { id: string; state: ThreadOperationState; error: string | null; updated_at: number }[]
    const result: Record<string, ThreadDelivery> = {}
    for (const row of rows) {
      const key = byOperation.get(row.id)
      if (key) result[key] = deriveThreadDelivery({ state: row.state, inputAcknowledged: acknowledged.has(row.id), ...(row.error ? { error: row.error } : {}), updatedAt: row.updated_at })
    }
    return result
  }

  artifact(threadId: string, id: string): ThreadArtifact {
    const row = this.prepare('SELECT id, content, hash, bytes, truncated, source FROM conversation_artifacts WHERE thread_id = ? AND id = ?').get(threadId, id) as (Omit<ThreadArtifact, 'truncated'> & { truncated: number }) | undefined
    if (!row) throw Error('File evidence is not available in this conversation')
    return { ...row, truncated: Boolean(row.truncated) }
  }

  artifacts(threadId: string): ThreadArtifact[] {
    return (this.prepare('SELECT id, content, hash, bytes, truncated, source FROM conversation_artifacts WHERE thread_id = ? ORDER BY id').all(threadId) as Array<Omit<ThreadArtifact, 'truncated'> & { truncated: number }>)
      .map(row => ({ ...row, truncated: Boolean(row.truncated) }))
  }

  importArtifacts(threadId: string, artifacts: ThreadArtifact[]): void {
    this.db.transaction(() => {
      for (const artifact of artifacts) this.prepare('INSERT INTO conversation_artifacts (thread_id, id, content, hash, bytes, truncated, source) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(threadId, artifact.id, artifact.content, artifact.hash, artifact.bytes, Number(artifact.truncated), artifact.source)
    })()
  }

  /**
   * Events with their envelopes, filtered, newest matches read first and returned oldest first.
   * `before` is a sequence number: only earlier events are read, which is how older rows are paged in.
   */
  debugEvents(threadId: string, options: DebugOptions = {}): ThreadDebugPage {
    return this.debugPage(this.debugRecords(threadId, options), options)
  }

  async searchDebugEvents(threadId: string, options: DebugOptions = {}): Promise<ThreadDebugPage> {
    const rows = this.debugRecords(threadId, options)
    // One immutable SQLite read, even if the daemon goes away or the conversation changes in flight.
    const selected = options.filter && rows.length >= 256 && rustChatEnabled('history')
      ? await historyCandidates(rows, options.filter) : rows
    return this.debugPage(selected, options, rows.length)
  }

  private debugRecords(threadId: string, options: DebugOptions): DebugRecord[] {
    return this.prepare(`SELECT e.seq, e.turn_id, e.data_json, v.event_id, v.operation_id, v.created_at,
        f.seq AS execution_seq, f.event_id AS execution_id
      FROM conversation_events e LEFT JOIN conversation_event_envelopes v ON v.thread_id = e.thread_id AND v.seq = e.seq
      LEFT JOIN thread_execution_v3 f ON f.thread_id = e.thread_id AND f.seq = (
        SELECT seq FROM thread_execution_v3 WHERE thread_id = e.thread_id AND slot = e.seq ORDER BY seq DESC LIMIT 1
      )
      WHERE e.thread_id = ? AND (? IS NULL OR e.seq < ?) ORDER BY e.seq DESC LIMIT ?`)
      .all(threadId, options.before ?? null, options.before ?? null, DEBUG_SCAN_LIMIT) as DebugRecord[]
  }

  private debugPage(rows: DebugRecord[], options: DebugOptions, scanned = rows.length): ThreadDebugPage {
    const limit = Math.min(Math.max(options.limit ?? 200, 1), 500)
    const keep = compileDebugFilter(options.filter ?? '')
    const picked: ThreadDebugRow[] = []
    let matched = 0
    for (const row of rows) {
      let event: ThreadEvent
      try { event = evidenceCopy(JSON.parse(row.data_json) as ThreadEvent) } catch { continue }
      const summary = summarizeThreadEvent(event)
      const createdAt = row.created_at ?? 0
      const search = `${event.type}
${summary.label}
${summary.state ?? ''}
${summary.text}`.slice(0, DEBUG_SEARCH_LIMIT).toLowerCase()
      if (!keep({ createdAt, search })) continue
      matched += 1
      if (picked.length >= limit) continue
      const json = JSON.stringify(event, null, 2)
      const execution = row.execution_seq !== null && row.execution_id !== null
        ? { sequence: row.execution_seq, eventId: row.execution_id } : undefined
      picked.push({
        ...(execution ? { execution } : {}),
        seq: row.seq, createdAt, type: event.type, label: summary.label,
        ...(row.event_id ? { eventId: row.event_id } : {}), ...(row.operation_id ? { operationId: row.operation_id } : {}), ...(row.turn_id ? { turnId: row.turn_id } : {}),
        ...(summary.state ? { state: summary.state } : {}), ...(summary.durationMs !== undefined ? { durationMs: summary.durationMs } : {}), ...(summary.exitCode !== undefined ? { exitCode: summary.exitCode } : {}),
        payload: json.length > DEBUG_PAYLOAD_LIMIT ? json.slice(0, DEBUG_PAYLOAD_LIMIT) : json,
        ...(json.length > DEBUG_PAYLOAD_LIMIT ? { payloadTruncated: true } : {})
      })
    }
    return { rows: picked.reverse(), matched, hasMore: matched > picked.length, scanLimited: scanned >= DEBUG_SCAN_LIMIT }
  }

  // A page may start in the middle of a turn or include a tool referencing
  // another prompt. The journal owns the association even for legacy events
  // without an explicit turnId. Only read rows in this thread.
  private pageTurns(id: string, events: ThreadEvent[], first: number, end: number): ThreadTurn[] {
    const ids = new Set<string>()
    if (end > 0) {
      const owners = this.prepare('SELECT turn_id FROM conversation_events WHERE thread_id = ? AND seq >= ? AND seq < ?')
        .all(id, Math.max(0, first), end) as { turn_id: string | null }[]
      for (const row of owners) if (row.turn_id) ids.add(row.turn_id)
    }
    for (const event of events) {
      if ('turnId' in event && event.turnId) ids.add(event.turnId)
      if (event.type === 'message' && event.role === 'user' && event.phase !== 'steer') ids.add(event.id)
    }
    if (!ids.size) return []
    const rows = this.prepare('SELECT data_json FROM conversation_turns WHERE thread_id = ? AND id IN (SELECT value FROM json_each(?))')
      .all(id, JSON.stringify([...ids])) as { data_json: string }[]
    return rows.map(row => JSON.parse(row.data_json) as ThreadTurn).sort((a, b) => a.sequence - b.sequence)
  }

  page(threadId: string, before?: number, limit = 200, turnWindow?: 1): ThreadHistoryPage {
    return this.readPage(threadId, before, limit, turnWindow).page
  }

  // readWindow already decoded this thread. Share that one read and the indexed
  // count within this call, without retaining a snapshot between IPC requests.
  private readPage(threadId: string, before: number | undefined, limit: number, turnWindow?: 1, thread?: ConversationThread) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw Error('Invalid history page size')
    const row = thread ? undefined : this.prepare('SELECT data_json FROM conversation_threads WHERE id = ?').get(threadId) as { data_json: string } | undefined
    if (!thread && !row) throw new MainRefusal('thread.notFound', {})
    const liveCount = (this.prepare('SELECT COUNT(*) AS count FROM conversation_events WHERE thread_id = ?').get(threadId) as { count: number }).count
    const native = this.prepare('SELECT COUNT(*) AS count, MIN(seq) AS first FROM conversation_native_history WHERE thread_id = ?').get(threadId) as { count: number; first: number | null }
    const total = liveCount + native.count
    const upper = before === undefined ? liveCount : before
    if (!Number.isInteger(upper) || upper < (native.first ?? 0) || upper > liveCount) throw Error('Invalid history cursor')
    const statement = this.prepare('SELECT seq, data_json FROM (SELECT seq, data_json FROM conversation_events WHERE thread_id = ? UNION ALL SELECT seq, data_json FROM conversation_native_history WHERE thread_id = ?) WHERE seq < ? ORDER BY seq DESC LIMIT ?')
    // Walk newest first so a byte-limited page stays contiguous. Stop before
    // decoding the rest. A single large event must still advance the cursor.
    const events: ThreadEvent[] = []
    let bytes = 0, next = upper
    for (const row of statement.iterate(threadId, threadId, upper, limit) as Iterable<{ seq: number; data_json: string }>) {
      if (before !== undefined) {
        bytes += Buffer.byteLength(row.data_json)
        if (events.length && bytes > EARLIER_PAGE_BYTES) break
      }
      events.push(JSON.parse(row.data_json))
      next = row.seq
    }
    events.reverse()
    const hasMore = next > (native.first ?? 0) || Boolean((thread ?? JSON.parse(row!.data_json) as ConversationThread).nativeHistoryCursor)
    // Native imports can advance the epoch inside historyPage itself. A live
    // page does not, so it must still belong to the renderer’s current epoch.
    const page: ThreadHistoryPage = {
      events,
      ...(turnWindow && { turns: this.pageTurns(threadId, events, next, upper) }),
      ...(turnWindow && upper > 0 && { epoch: this.cursor(threadId)?.epoch }),
      ...(hasMore ? { before: next } : {}), hasMore, total }
    return { page, live: liveCount }
  }

  hasImportedBefore(threadId: string, before: number): boolean {
    return Boolean(this.prepare('SELECT 1 FROM conversation_native_history WHERE thread_id = ? AND seq < ? LIMIT 1').get(threadId, before))
  }

  /** Explicit export projection; never feed this back into the live event journal. */
  readImported(id: string): ThreadSnapshot {
    const snapshot = this.read(id)
    return { ...snapshot, events: this.withEarlierMessages(snapshot) }
  }

  /** Read two bounded windows for provider changes. Keep full export independent. */
  agentHistory(snapshot: ThreadSnapshot) {
    const id = snapshot.thread.id
    const earlier = new Map<number, ThreadEvent>()
    let truncated = false
    const visit = (order: 'ASC' | 'DESC', limit: number) => {
      let budget = 1024 * 1024
      const rows = this.prepare(`SELECT seq, CASE WHEN length(CAST(data_json AS BLOB)) <= 65536 THEN data_json END AS body
        FROM conversation_native_history WHERE thread_id=? ORDER BY seq ${order} LIMIT ?`).iterate(id, limit + 1)
      let count = 0
      for (const item of rows) {
        const row = item as { seq: number; body: string | null }
        if (earlier.has(row.seq)) break
        if (++count > limit) {
          if (order === 'DESC') truncated = true
          break
        }
        if (!row.body) { truncated = true; continue }
        budget -= Buffer.byteLength(row.body)
        if (budget < 0) { truncated = true; break }
        earlier.set(row.seq, JSON.parse(row.body) as ThreadEvent)
      }
    }
    visit('ASC', 512)
    visit('DESC', Math.max(0, 3584 - snapshot.events.length))
    const first = Array.from(earlier).sort(([a], [b]) => a - b).map(([, event]) => event)
    const events = first.length ? first.concat(snapshot.events) : snapshot.events
    return { events, truncated }
  }

  withEarlierMessages(snapshot: ThreadSnapshot): ThreadEvent[] {
    const id = snapshot.thread.id
    const earlier = (this.prepare('SELECT data_json FROM conversation_native_history WHERE thread_id = ? ORDER BY seq').all(id) as { data_json: string }[]).map(row => JSON.parse(row.data_json) as ThreadEvent)
    return earlier.length ? [...earlier, ...snapshot.events] : snapshot.events
  }

  clearNativePages(id: string): void {
    this.prepare('DELETE FROM conversation_native_history WHERE thread_id = ?').run(id)
    this.resetEpoch(id)
  }

  /** Invalidates every client cursor; used when history is re-based rather than appended to. */
  private resetEpoch(id: string): void {
    this.prepare('UPDATE conversation_threads SET epoch = ? WHERE id = ?').run(randomUUID(), id)
  }

  prependNative(threadId: string, events: ThreadEvent[]): void {
    this.db.transaction(() => {
      const first = (this.prepare('SELECT MIN(seq) AS value FROM conversation_native_history WHERE thread_id = ?').get(threadId) as { value: number | null }).value ?? 0
      const insert = this.prepare('INSERT OR IGNORE INTO conversation_native_history (thread_id, seq, event_id, data_json) VALUES (?, ?, ?, ?)')
      events.forEach((event, index) => {
        if (event.type === 'message') insert.run(threadId, first - events.length + index, event.id, JSON.stringify(event))
      })
      this.resetEpoch(threadId)
    })()
  }

  isQueueReservation(threadId: string, operationId: string, generation: number): boolean {
    return !!this.prepare("SELECT 1 FROM conversation_operations WHERE thread_id = ? AND id = ? AND kind = 'queue' AND generation = ? AND state = 'created'")
      .get(threadId, operationId, generation)
  }

  beginOperation(input: ThreadOperationInput): ThreadOperation {
    const now = input.createdAt ?? Date.now()
    const operation: ThreadOperation = { id: input.id ?? randomUUID(), threadId: input.threadId, ...(input.turnId ? { turnId: input.turnId } : {}), generation: input.generation, kind: input.kind, state: input.state ?? 'created', createdAt: now, updatedAt: now }
    this.prepare('INSERT INTO conversation_operations (id, thread_id, turn_id, generation, kind, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(operation.id, operation.threadId, operation.turnId ?? null, operation.generation, operation.kind, operation.state, operation.createdAt, operation.updatedAt)
    return operation
  }

  transitionOperation(threadId: string, operationId: string, state: ThreadOperationState, error?: string, owner?: ThreadTurn): ThreadOperation | undefined {
    const row = this.prepare('SELECT * FROM conversation_operations WHERE thread_id = ? AND id = ?').get(threadId, operationId) as {
      id: string; thread_id: string; turn_id: string | null; generation: number; kind: ThreadOperationKind; state: ThreadOperationState; error: string | null; created_at: number; updated_at: number
    } | undefined
    // Local preparation and connection progress are not a provider receipt.
    if (row && operationId.startsWith('review:') && state === 'running' && (row.state === 'created' || row.state === 'sent')) return this.operationFromRow(row)
    if (!row || !canTransitionThreadOperation(row.state, state)) return row ? this.operationFromRow(row) : undefined
    // Save the delivery evidence in the owning turn JSON before the terminal
    // outcome replaces the operation state. A rejected launch never reached ACK.
    if (state === 'failed' && owner?.operationId === operationId && (row.state === 'acknowledged' || row.state === 'running')) {
      owner.inputAcknowledged = true
    }
    const updatedAt = Date.now()
    this.prepare('UPDATE conversation_operations SET state = ?, error = ?, updated_at = ? WHERE thread_id = ? AND id = ?')
      .run(state, error ?? null, updatedAt, threadId, operationId)
    return { id: row.id, threadId: row.thread_id, ...(row.turn_id ? { turnId: row.turn_id } : {}), generation: row.generation, kind: row.kind, state, createdAt: row.created_at, updatedAt, ...(error ? { error } : {}) }
  }

  operations(threadId: string): ThreadOperation[] {
    return (this.prepare('SELECT * FROM conversation_operations WHERE thread_id = ? ORDER BY created_at, id').all(threadId) as Array<{
      id: string; thread_id: string; turn_id: string | null; generation: number; kind: ThreadOperationKind; state: ThreadOperationState; error: string | null; created_at: number; updated_at: number
    }>).map(row => this.operationFromRow(row))
  }

  /** Explicit evidence reconciliation, separate from monotonic live callbacks. */
  reconcileOperation(threadId: string, operationId: string, nativeTurnId: string, state: 'completed' | 'failed', confirmedLive = false): void {
    this.prepare(`UPDATE conversation_operations SET state = ?, error = NULL, updated_at = ?
      WHERE thread_id = ? AND id = ? AND (state IN ('unknown', 'failed', 'cancelled') OR (? = 1 AND state IN ('acknowledged', 'running')))
      AND EXISTS (SELECT 1 FROM conversation_turns t WHERE t.thread_id = conversation_operations.thread_id
        AND json_extract(t.data_json, '$.operationId') = conversation_operations.id
        AND json_extract(t.data_json, '$.nativeId') = ?)`).run(state, Date.now(), threadId, operationId, confirmedLive ? 1 : 0, nativeTurnId)
  }

  settleOpenOperations(threadId: string, state: Extract<ThreadOperationState, 'cancelled' | 'unknown'>, error: string): number {
    const now = Date.now()
    // A durable local queue entry is still actionable after restart. Marking
    // its operation unknown would permanently block its eventual completion.
    // Match local claims in one uncorrelated scan of the stored queue. Exclude
    // null IDs so a legacy entry cannot mask an orphan via SQL's IN semantics.
    const result = this.prepare(`UPDATE conversation_operations AS op
      SET state = ?, error = ?, updated_at = ?
      WHERE thread_id = ? AND state NOT IN ('completed', 'failed', 'cancelled', 'unknown')
      AND NOT (? = 'unknown' AND kind = 'queue' AND state = 'created' AND (op.id, op.generation) IN (
        SELECT json_extract(q.value, '$.operationId'), coalesce(json_extract(t.data_json, '$.generation'), 1)
        FROM conversation_threads t, json_each(t.data_json, '$.queue') q
        WHERE t.id = ? AND q.type = 'object' AND json_type(q.value, '$.operationId') = 'text'
          AND json_extract(q.value, '$.state') = 'queued'
          AND json_extract(q.value, '$.nativeId') IS NULL
      ))`)
      .run(state, error, now, threadId, state, threadId)
    return result.changes
  }

  updateThreadMetadata(thread: ConversationThread): void {
    const result = this.prepare("UPDATE conversation_threads SET data_json = ?, events_json = '[]', history_version = 1 WHERE id = ?")
      .run(JSON.stringify(thread), thread.id)
    if (!result.changes) throw new MainRefusal('thread.notFound', {})
  }

  persistFrom(snapshot: ThreadSnapshot, eventsFrom: number, operationId?: string): void {
    this.write(snapshot, { eventsFrom, ...(operationId ? { operationId } : {}) })
  }

  rewriteHistory(snapshot: ThreadSnapshot): void {
    this.write(snapshot, { eventsFrom: 0 })
  }

  write(snapshot: ThreadSnapshot, options: ThreadHistoryWriteOptions = {}): void {
    if (snapshot.page?.hasMore || snapshot.page?.before !== undefined || snapshot.page && snapshot.events.length !== snapshot.page.total) {
      throw Error('Cannot persist a paginated Thread projection as complete history')
    }
    const continued = options.continuedToolIds?.size
      ? selectInterruptedTools(snapshot, options.continuedToolIds)
      : undefined
    this.db.transaction(() => {
      // Resolve external edits before this write can acknowledge them with a new head.
      this.journal.reconcile(snapshot.thread)
      const queueId = options.queueReservation ?? options.queueReceipt
      if (queueId) {
        const item = snapshot.thread.queue?.find(entry => entry.operationId === queueId)
        const generation = snapshot.thread.generation ?? 1
        if (!item) throw Error('Missing queue reservation')
        if (options.queueReservation) {
          this.beginOperation({ id: queueId, threadId: snapshot.thread.id, generation, kind: 'queue' })
        } else {
          if (!this.isQueueReservation(snapshot.thread.id, queueId, generation)) throw Error('Stale queue receipt')
          if (item.state === 'unknown') this.transitionOperation(snapshot.thread.id, queueId, 'unknown', item.error)
          else if (item.nativeId) this.transitionOperation(snapshot.thread.id, queueId, 'acknowledged')
        }
      }
      if (options.startTurnId) {
        if (!options.operationId) throw Error('Missing turn operation id')
        if (options.queuedInputId) {
          const item = snapshot.thread.queue?.find(entry => entry.id === options.queuedInputId)
          if (item?.state !== 'sending' || item.nativeId) throw Error('Missing local queue claim')
          snapshot.thread.queue = snapshot.thread.queue?.filter(entry => entry.id !== item.id)
          if (item.operationId) this.transitionOperation(snapshot.thread.id, item.operationId, 'completed')
        }
        this.beginOperation({ id: options.operationId, threadId: snapshot.thread.id, turnId: options.startTurnId, generation: snapshot.thread.generation ?? 1, kind: 'turn' })
      }
      const stamp = this.prepare('SELECT epoch, revision FROM conversation_threads WHERE id = ?').get(snapshot.thread.id) as { epoch: string | null; revision: number } | undefined
      const revision = (stamp?.revision ?? 0) + 1
      const operationFrom = Math.max(0, Math.min(options.eventsFrom ?? 0, snapshot.events.length))
      const eventsFrom = continued?.length ? Math.min(operationFrom, snapshot.events.indexOf(continued[0])) : operationFrom
      const pending = snapshot.events.slice(eventsFrom)
      // Persist the decision with the prompt or queue in this same transaction.
      // Stage copies so a rollback leaves the cached tools available for retry.
      if (continued) for (const tool of continued) pending[pending.indexOf(tool)] = { ...tool, interruptedHandled: 'continued' }
      const needsArtifacts = pending.some(event => (event.type === 'tool' || event.type === 'turn-diff') && event.files?.some(file => file.patch !== undefined))
      let bytes = needsArtifacts
        ? (this.prepare('SELECT COALESCE(SUM(bytes), 0) AS bytes FROM conversation_artifacts WHERE thread_id = ?').get(snapshot.thread.id) as { bytes: number }).bytes
        : 0
      const previous = pending.length ? new Map((this.prepare('SELECT seq, data_json FROM conversation_events WHERE thread_id = ? AND seq >= ?').all(snapshot.thread.id, eventsFrom) as { seq: number; data_json: string }[]).map(row => [row.seq, row.data_json])) : new Map<number, string>()
      const envelopes = pending.length ? new Map((this.prepare('SELECT seq, event_id, operation_id, created_at FROM conversation_event_envelopes WHERE thread_id = ? AND seq >= ?').all(snapshot.thread.id, eventsFrom) as { seq: number; event_id: string; operation_id: string | null; created_at: number }[]).map(row => [row.seq, row])) : new Map<number, { seq: number; event_id: string; operation_id: string | null; created_at: number }>()
      let turnId = eventsFrom > 0 && pending.length
        ? ((this.prepare('SELECT turn_id FROM conversation_events WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT 1').get(snapshot.thread.id, eventsFrom) as { turn_id: string | null } | undefined)?.turn_id ?? null)
        : null
      // One statement per write, not one per event: preparing ~2,000 of them blocked the main process ~20 ms when /resume
      // imported a long native session (OXE-157).
      const upsertEvent = pending.length ? this.prepare('INSERT INTO conversation_events (thread_id, seq, turn_id, data_json, rev) VALUES (?, ?, ?, ?, ?) ON CONFLICT(thread_id, seq) DO UPDATE SET turn_id = excluded.turn_id, data_json = excluded.data_json, rev = excluded.rev') : null
      const upsertEnvelope = pending.length ? this.prepare(`INSERT INTO conversation_event_envelopes (thread_id, seq, event_id, operation_id, turn_id, generation, schema_version, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(thread_id, seq) DO UPDATE SET event_id = excluded.event_id, operation_id = excluded.operation_id, turn_id = excluded.turn_id, generation = excluded.generation, schema_version = excluded.schema_version, updated_at = excluded.updated_at`) : null
      const changes: Change[] = []
      pending.forEach((event, offset) => {
        const seq = eventsFrom + offset
        if (event.type === 'message' && event.role === 'user' && event.phase !== 'steer') turnId = event.id
        // The patch byte budget limits content only. Never discard the file manifest.
        if ((event.type === 'tool' || event.type === 'turn-diff') && event.files) event.files = event.files.map(file => {
          const { patch, ...metadata } = file
          if (patch === undefined) return metadata
          const input = Buffer.from(patch), truncated = input.length > PATCH_LIMIT || Boolean(file.truncated)
          const content = input.subarray(0, PATCH_LIMIT).toString('utf8')
          const hash = createHash('sha256').update(content).digest('hex'), id = `${metadata.source}:${hash}${truncated ? ':partial' : ''}`
          const exists = this.prepare('SELECT 1 FROM conversation_artifacts WHERE thread_id = ? AND id = ?').get(snapshot.thread.id, id)
          if (!exists && bytes + Buffer.byteLength(content) > ARTIFACT_LIMIT) return { ...metadata, truncated: true }
          if (!exists) {
            this.prepare('INSERT INTO conversation_artifacts (thread_id, id, content, hash, bytes, truncated, source) VALUES (?, ?, ?, ?, ?, ?, ?)').run(snapshot.thread.id, id, content, hash, Buffer.byteLength(content), Number(truncated), metadata.source)
            bytes += Buffer.byteLength(content)
          }
          const parsed = parseThreadPatch(content)
          return { ...metadata, artifactId: id, truncated, ...(metadata.source !== 'tool-input' && parsed.hunks.length && !truncated ? { additions: parsed.additions, deletions: parsed.deletions } : {}) }
        })
        const data = JSON.stringify(event.type === 'tool' ? toolEvidence(event) : event)
        const changed = previous.get(seq) !== data
        if (changed) upsertEvent!.run(snapshot.thread.id, seq, turnId, data, revision)
        const existing = envelopes.get(seq)
        const operationId = (seq >= operationFrom ? options.operationId : undefined) ?? existing?.operation_id ?? undefined
        if (changed) changes.push({ slot: seq, event, turnId: turnId ?? undefined, operationId })
        if (changed || !existing) {
          const envelope = createThreadEventEnvelope({ payload: event, threadId: snapshot.thread.id, sequence: seq, generation: snapshot.thread.generation ?? 1, eventId: existing?.event_id, operationId, turnId: turnId ?? undefined, createdAt: existing?.created_at })
          upsertEnvelope!.run(snapshot.thread.id, seq, envelope.eventId, envelope.operationId ?? null, envelope.turnId ?? null, envelope.generation, envelope.schemaVersion, envelope.createdAt, envelope.updatedAt)
        }
      })
      // Removing events (rewind, recovery) cannot be expressed as a delta.
      const truncated = this.prepare('DELETE FROM conversation_events WHERE thread_id = ? AND seq >= ?').run(snapshot.thread.id, snapshot.events.length).changes > 0
      this.journal.append(snapshot.thread, changes, snapshot.events.length, truncated, () => {
        let owner: string | undefined
        return snapshot.events.map((original, slot) => {
          // Checkpoints must include the same staged decisions as the journal facts.
          const event = slot < eventsFrom ? original : pending[slot - eventsFrom]
          if (event.type === 'message' && event.role === 'user' && event.phase !== 'steer') owner = event.id
          return { event, slot, turnId: owner }
        })
      })
      let epoch = truncated || !stamp?.epoch ? randomUUID() : stamp.epoch
      const turns = snapshot.turns ?? []
      const turnsFrom = Math.max(0, Math.min(options.turnsFrom ?? (options.eventsFrom === undefined ? 0 : Math.max(0, turns.length - 1)), turns.length))
      const upsertTurn = turns.length > turnsFrom ? this.prepare('INSERT INTO conversation_turns (thread_id, id, data_json, rev) VALUES (?, ?, ?, ?) ON CONFLICT(thread_id, id) DO UPDATE SET data_json = excluded.data_json, rev = excluded.rev WHERE conversation_turns.data_json != excluded.data_json') : null
      for (const turn of turns.slice(turnsFrom)) upsertTurn!.run(snapshot.thread.id, turn.id, JSON.stringify(turn), revision)
      // Full rewrites (rewind/import/recovery) may remove turns. Tail writes only
      // append/update and must not scan the complete event table.
      if (eventsFrom === 0 && turnsFrom === 0 && this.prepare('DELETE FROM conversation_turns WHERE thread_id = ? AND id NOT IN (SELECT turn_id FROM conversation_events WHERE thread_id = ? AND turn_id IS NOT NULL)').run(snapshot.thread.id, snapshot.thread.id).changes) epoch = randomUUID()
      this.prepare("UPDATE conversation_threads SET data_json = ?, events_json = '[]', history_version = 1, epoch = ?, revision = ? WHERE id = ?").run(JSON.stringify(snapshot.thread), epoch, revision, snapshot.thread.id)
    })()
    if (continued) for (const tool of continued) tool.interruptedHandled = 'continued'
  }

  private operationFromRow(row: { id: string; thread_id: string; turn_id: string | null; generation: number; kind: ThreadOperationKind; state: ThreadOperationState; error: string | null; created_at: number; updated_at: number }): ThreadOperation {
    return { id: row.id, threadId: row.thread_id, ...(row.turn_id ? { turnId: row.turn_id } : {}), generation: row.generation, kind: row.kind, state: row.state, createdAt: row.created_at, updatedAt: row.updated_at, ...(row.error ? { error: row.error } : {}) }
  }
}
