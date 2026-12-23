import { liveBackgroundCount } from '../../../../shared/threadBackground'
import type { AppDatabase } from '../../db'
import { mainMessage } from '../../../../shared/messages'
import { delegationAgentState, paneAgentState, seenSince, threadAgentState, workRunAgentState } from '../../../../shared/agents/agentState'
import { AGENT_SOURCES, isAgentKind, type AgentKey, type AgentRequestSummary, type AgentRow, type AgentSource, type AgentSourceStatus, type AgentsChange, type AgentsOverview } from '../../../../shared/types/agents'
import type { PaneAgentState } from '../../../../shared/types/agent-state'
import type { ConversationThread, ThreadEvent, ThreadPendingRequestSummary, ThreadRequest, ThreadTurn } from '../../../../shared/types/thread'
import type { DelegationState, DelegationTask } from '../../../../shared/types/delegation'
import type { WorkRunStatus } from '../../../../shared/types/work'
import { threadActivity } from '../agent-state/thread-activity'
import { readThreadTitle } from '../conversation/thread-title'
import { AgentSeenStore } from './agent-seen.store'

/** Newest first, per source: the overview is a glance, not a history. */
const SOURCE_LIMIT = 200

export interface AgentsReadModelDeps {
  db: AppDatabase
  /** Every pane's agent state (AgentStateService.list). */
  panes(): PaneAgentState[]
  /** Pending requests of every conversation (ThreadHistory.pendingRequestsAll). */
  threadRequests(): ThreadPendingRequestSummary[]
  /** The pane's own "seen", for the window's pane chips. */
  markPaneSeen?(paneId: string): void
  now?(): number
}

const REQUEST_TITLE = {
  approval: () => mainMessage('agents.request.approval', {}),
  question: () => mainMessage('agents.request.question', {}),
  permissions: () => mainMessage('agents.request.permissions', {}),
  elicitation: () => mainMessage('agents.request.elicitation', {}),
  tool: () => mainMessage('agents.request.tool', {})
} satisfies Record<ThreadRequest['kind'], () => AgentRequestSummary['title']>

const requestKind = (kind: ThreadRequest['kind']): AgentRequestSummary['kind'] => kind === 'question' || kind === 'elicitation' ? 'question' : 'approval'
const provider = (value: string | undefined): AgentRow['provider'] => value === 'claude' || value === 'codex' ? value : 'other'
const rowKey = (row: AgentKey) => AgentSeenStore.key(row.kind, row.id)

/**
 * A34: the risk main's policy assessed for an approval F7 impact did not, read as the conversation's card reads it
 * (threadApprovalRisk): a built-in high-risk command or a destructive one (red) is critical; otherwise unassessed.
 */
const policyRisk = (request: ThreadRequest | undefined): AgentRequestSummary['risk'] =>
  request?.policy?.risk || request?.policy?.level === 'red' ? 'critical' : null

/**
 * S7.1 · The agents read model (spec §3, CCR #513): panes, conversations, delegations and work runs in the seven
 * states, each source read on its own so one that fails never hides the others (§5.7). Reads only; the one write is
 * the person's "seen" mark.
 */
interface JournalRow { id: string; data_json: string; events_json: string; history_version: number; epoch: string | null; revision: number }

export class AgentsReadModel {
  private readonly seen: AgentSeenStore
  private readonly seq: Record<AgentSource, number> = { panes: 0, threads: 0, delegations: 0, work: 0 }
  private last = new Map<string, string>()
  /**
   * OXE-413 · Each conversation's newest events and its turns, as last read, with the journal's epoch and revision. The
   * overview is read again on every change (each 80 ms delta batch of a streaming turn), and it parsed the newest 200
   * events of every conversation each time. Now an unchanged conversation is reused and a changed one reads only its
   * rows written since (rev > revision), as the window's readSince does; a new epoch (a truncated or re-based history)
   * reads again.
   */
  private readonly journals = new Map<string, { epoch: string; revision: number; bySeq: Map<number, ThreadEvent>; events: ThreadEvent[]; turns: ThreadTurn[] }>()
  private readonly statements = new Map<string, { all(...params: unknown[]): unknown[] }>()
  private preparedWith: AgentsReadModelDeps['db']['prepare'] | null = null

  constructor(private readonly deps: AgentsReadModelDeps) {
    this.seen = new AgentSeenStore(deps.db)
  }

  private prepare(sql: string): { all(...params: unknown[]): unknown[] } {
    if (this.preparedWith !== this.deps.db.prepare) {
      this.statements.clear()
      this.preparedWith = this.deps.db.prepare
    }
    let stmt = this.statements.get(sql)
    if (!stmt) {
      stmt = this.deps.db.prepare(sql) as { all(...params: unknown[]): unknown[] }
      this.statements.set(sql, stmt)
    }
    return stmt
  }

  overview(): AgentsOverview {
    const seen = this.seen.all()
    const sources = {} as Record<AgentSource, AgentSourceStatus>
    const agents: AgentRow[] = []
    const readers: Record<AgentSource, () => AgentRow[]> = {
      panes: () => this.panes(seen),
      threads: () => this.threads(seen),
      delegations: () => this.delegations(seen),
      work: () => this.work(seen)
    }
    for (const source of AGENT_SOURCES) {
      try {
        agents.push(...readers[source]())
        sources[source] = { ok: true, seq: ++this.seq[source] }
      } catch {
        sources[source] = { ok: false, reason: mainMessage('agents.source.unavailable', { source }) }
      }
    }
    return { agents, sources }
  }

  /** The rows that changed since the last call, for the `agents:changed` push; null when nothing did. */
  changes(): AgentsChange | null {
    const { agents, sources } = this.overview()
    const next = new Map(agents.map(row => [rowKey(row), JSON.stringify(row)]))
    const upsert = agents.filter(row => this.last.get(rowKey(row)) !== next.get(rowKey(row)))
    const removed = [...this.last.keys()].filter(key => !next.has(key)).map(key => {
      const [kind, id] = key.split('\u0000')
      return { kind, id } as AgentKey
    })
    const failed = Object.values(sources).some(status => !status.ok)
    this.last = next
    return upsert.length || removed.length || failed ? { upsert, removed, sources } : null
  }

  /** The person looked at it. Refuses anything but a well-formed key. */
  markSeen(key: unknown): boolean {
    if (!key || typeof key !== 'object') return false
    const { kind, id } = key as { kind?: unknown; id?: unknown }
    if (!isAgentKind(kind) || typeof id !== 'string' || !id || id.length > 200) return false
    this.seen.mark({ kind, id }, this.now())
    if (kind === 'pane') this.deps.markPaneSeen?.(id)
    return true
  }

  private now(): number { return this.deps.now?.() ?? Date.now() }

  private panes(seen: Map<string, number>): AgentRow[] {
    return this.deps.panes().map(pane => {
      const seenAt = seen.get(AgentSeenStore.key('pane', pane.paneId)) ?? null
      const state = paneAgentState({ lifecycle: pane.state, seen: pane.seen || seenSince(seenAt, pane.since) })
      const requests: AgentRequestSummary[] = pane.state === 'blocked'
        ? [{ requestId: `pane:${pane.paneId}:${pane.stateChangeSeq}`, kind: 'approval', title: mainMessage('agents.request.pane', {}), risk: null, reversible: null, answerable: false, since: pane.since }]
        : []
      return {
        kind: 'pane', id: pane.paneId, state, provider: provider(pane.agent), mode: 'code', title: pane.agent,
        workspaceId: pane.workspaceId, since: pane.since, seenAt, session: null, worktree: null, cost: null, requests
      }
    })
  }

  private threads(seen: Map<string, number>): AgentRow[] {
    const requests = new Map<string, ThreadPendingRequestSummary[]>()
    for (const request of this.deps.threadRequests()) requests.set(request.threadId, [...requests.get(request.threadId) ?? [], request])
    const rows = this.prepare(`SELECT id, data_json, events_json, history_version, epoch, revision FROM conversation_threads
      WHERE COALESCE(json_extract(data_json, '$.archived'), 0) = 0
      ORDER BY json_extract(data_json, '$.updatedAt') DESC LIMIT ?`).all(SOURCE_LIMIT) as JournalRow[]
    const eventStmt = this.prepare('SELECT seq, data_json FROM conversation_events WHERE thread_id = ? ORDER BY seq DESC LIMIT 200')
    const sinceStmt = this.prepare('SELECT seq, data_json FROM conversation_events WHERE thread_id = ? AND rev > ? ORDER BY seq')
    const turnStmt = this.prepare("SELECT data_json FROM conversation_turns WHERE thread_id = ? ORDER BY json_extract(data_json, '$.sequence')")
    const rowIds = new Set(rows.map(row => row.id))
    for (const id of [...this.journals.keys()]) if (!rowIds.has(id)) this.journals.delete(id)
    const writeCounts = new Map<string, number>()
    try {
      for (const entry of this.prepare('SELECT thread_id, COUNT(*) AS n FROM thread_place_writes GROUP BY thread_id').all() as Array<{ thread_id: string; n: number }>) {
        writeCounts.set(entry.thread_id, entry.n)
      }
    } catch { /* optional table in minimal fixtures */ }
    const now = this.now()
    return rows.flatMap(row => {
      let thread: ConversationThread & { turns?: ThreadTurn[] }
      try { thread = JSON.parse(row.data_json) as ConversationThread & { turns?: ThreadTurn[] } } catch { return [] }
      const pending = requests.get(row.id) ?? []
      const since = thread.updatedAt ?? 0
      const seenAt = seen.get(AgentSeenStore.key('thread', row.id)) ?? null
      const state = threadAgentState({
        status: thread.status, lastTurnStatus: thread.lastTurnStatus, pendingRequests: pending.length,
        backgroundRunning: liveBackgroundCount(thread, now), observation: thread.providerObservation?.state, seen: seenSince(seenAt, since)
      })
      const { events, turns } = this.journal(row, thread.turns, eventStmt, sinceStmt, turnStmt)
      const storedRequests = events.flatMap(event => event.type === 'request' && event.request.state === 'pending' ? [event.request] : [])
      const storedById = new Map(storedRequests.map(req => [req.id, req]))
      const activityRequests: ThreadRequest[] = storedRequests.length
        ? storedRequests
        : pending.map(req => ({ id: req.requestId, nativeId: req.requestId, nativeMethod: 'request', kind: req.kind, title: '', generation: req.generation, createdAt: req.createdAt, state: 'pending' as const }))
      const changedFiles = writeCounts.get(row.id) ?? 0
      const activity = threadActivity({ thread, events, requests: activityRequests, turns, changedFiles, now })
      return [{
        kind: 'thread' as const, id: row.id, state, provider: provider(thread.provider), mode: 'thread' as const,
        title: readThreadTitle(thread.title), workspaceId: thread.workspaceId ?? null, since, seenAt,
        session: thread.nativeSessionId ?? null,
        worktree: thread.ownedWorktree ? { path: thread.ownedWorktree.path, branch: thread.ownedWorktree.branch ?? null } : null,
        cost: typeof thread.costReport?.totalUsd === 'number' ? { usd: thread.costReport.totalUsd } : null,
        requests: pending.map(request => {
          const kind = requestKind(request.kind)
          const stored = storedById.get(request.requestId)
          const impact = kind === 'approval' ? (request.impact ?? stored?.impact) : undefined
          const command = kind === 'approval' && typeof stored?.command === 'string' && stored.command ? stored.command : undefined
          return {
            requestId: request.requestId, kind, title: REQUEST_TITLE[request.kind]?.() ?? REQUEST_TITLE.approval(),
            risk: impact ? impact.risk : (kind === 'approval' ? policyRisk(stored) : null),
            reversible: impact ? impact.reversible : null,
            answerable: true, since: request.createdAt,
            ...(command ? { command: { text: command, untrusted: true as const } } : {})
          }
        }),
        activity
      }]
    })
  }

  /** The newest 200 events and the turns, from what was read before when the journal moved only forward. */
  private journal(row: JournalRow, inline: ThreadTurn[] | undefined, eventStmt: { all(id: string): unknown[] }, sinceStmt: { all(id: string, rev: number): unknown[] }, turnStmt: { all(id: string): unknown[] }): { events: ThreadEvent[]; turns: ThreadTurn[] } {
    if (!row.history_version || !row.epoch) {
      this.journals.delete(row.id)
      return { events: this.readEvents(row, eventStmt), turns: this.readTurns(row.id, inline, turnStmt) }
    }
    const known = this.journals.get(row.id)
    if (known && known.epoch === row.epoch && known.revision === row.revision) {
      this.journals.delete(row.id)
      this.journals.set(row.id, known)
      return known
    }
    const parse = (entries: { seq: number; data_json: string }[], into: Map<number, ThreadEvent>): void => {
      for (const entry of entries) { try { into.set(entry.seq, JSON.parse(entry.data_json) as ThreadEvent) } catch { into.delete(entry.seq) } }
    }
    let bySeq: Map<number, ThreadEvent>
    if (known && known.epoch === row.epoch && row.revision > known.revision) {
      bySeq = known.bySeq
      parse(sinceStmt.all(row.id, known.revision) as { seq: number; data_json: string }[], bySeq)
      if (bySeq.size > 200) for (const seq of [...bySeq.keys()].sort((a, b) => a - b).slice(0, bySeq.size - 200)) bySeq.delete(seq)
    } else {
      bySeq = new Map()
      parse(eventStmt.all(row.id) as { seq: number; data_json: string }[], bySeq)
    }
    const events = [...bySeq.keys()].sort((a, b) => a - b).map(seq => bySeq.get(seq)!)
    const entry = { epoch: row.epoch, revision: row.revision, bySeq, events, turns: this.readTurns(row.id, inline, turnStmt) }
    this.journals.delete(row.id)
    this.journals.set(row.id, entry)
    while (this.journals.size > 32) {
      const oldest = this.journals.keys().next().value
      if (oldest === undefined) break
      this.journals.delete(oldest)
    }
    return entry
  }

  private readEvents(row: { id: string; events_json: string; history_version: number }, stmt: { all(id: string): unknown[] }): ThreadEvent[] {
    if (row.history_version) {
      const journal = (stmt.all(row.id) as { data_json: string }[]).reverse()
      if (journal.length) {
        return journal.flatMap(entry => { try { return [JSON.parse(entry.data_json) as ThreadEvent] } catch { return [] } })
      }
    }
    try {
      const parsed = JSON.parse(row.events_json)
      return Array.isArray(parsed) ? parsed as ThreadEvent[] : []
    } catch { return [] }
  }

  private readTurns(id: string, inline: ThreadTurn[] | undefined, stmt: { all(id: string): unknown[] }): ThreadTurn[] {
    const rows = (stmt.all(id) as { data_json: string }[]).flatMap(entry => {
      try { return [JSON.parse(entry.data_json) as ThreadTurn] } catch { return [] }
    })
    return rows.length ? rows : (Array.isArray(inline) ? inline : [])
  }

  private delegations(seen: Map<string, number>): AgentRow[] {
    const rows = this.prepare(`SELECT d.id, d.payload, i.state, i.updated_at FROM delegations d
      LEFT JOIN delegation_task_index i ON i.task_id = d.id
      ORDER BY COALESCE(i.updated_at, 0) DESC LIMIT ?`).all(SOURCE_LIMIT) as { id: string; payload: string; state: string | null; updated_at: number | null }[]
    return rows.flatMap(row => {
      let task: DelegationTask
      try { task = JSON.parse(row.payload) as DelegationTask } catch { return [] }
      const since = row.updated_at ?? task.updatedAt ?? 0
      const seenAt = seen.get(AgentSeenStore.key('delegation', row.id)) ?? null
      // Its review is the person's: an agent asks for the work, the person accepts the result (B-series delegation flow).
      const state = delegationAgentState({ state: (row.state ?? task.state) as DelegationState, requesterIsPerson: true, seen: seenSince(seenAt, since) })
      return [{
        kind: 'delegation' as const, id: row.id, state, provider: provider(task.agentProfileId), mode: 'code' as const,
        title: task.objective ?? '', workspaceId: task.workspaceId ?? null, since, seenAt,
        session: task.nativeSession?.nativeSessionId ?? null,
        worktree: task.path ? { path: task.path, branch: task.branch || null } : null,
        cost: null, requests: [],
        ...(task.originPaneId ? { parent: { kind: 'pane' as const, id: task.originPaneId } } : {})
      }]
    })
  }

  private work(seen: Map<string, number>): AgentRow[] {
    const rows = this.prepare('SELECT id, supervisor_thread_id, workspace_id, title, status, updated_at FROM work_runs ORDER BY updated_at DESC LIMIT ?')
      .all(SOURCE_LIMIT) as { id: string; supervisor_thread_id: string; workspace_id: string; title: string; status: WorkRunStatus; updated_at: number }[]
    return rows.map(row => {
      const seenAt = seen.get(AgentSeenStore.key('work', row.id)) ?? null
      return {
        kind: 'work', id: row.id, state: workRunAgentState({ status: row.status, seen: seenSince(seenAt, row.updated_at) }),
        provider: 'other', mode: 'code', title: row.title, workspaceId: row.workspace_id, since: row.updated_at, seenAt,
        session: null, worktree: null, cost: null, requests: [], parent: { kind: 'thread', id: row.supervisor_thread_id }
      }
    })
  }
}
