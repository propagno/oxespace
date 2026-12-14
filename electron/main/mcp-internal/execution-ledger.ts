import { createHash, randomUUID } from 'node:crypto'
import type { AppDatabase } from '../db'
import type { BackgroundManager } from '../services/background.service'
import type { BackgroundJob } from '../../../shared/types/background'
import { admissionMetrics, mcpOperationChanged, summarizeOperations } from './operation-observer'

type Terminal = 'succeeded' | 'failed' | 'denied' | 'rejected' | 'cancelled' | 'timed_out' | 'unknown'
type Progress = 'running' | 'waiting_approval' | 'cancel_requested'
export interface OperationScope {
  workspaceId: string | null
  executionId?: string
  clientNonce?: string
}
export interface BeginOperation extends OperationScope {
  requestId: string
  tool: string
  action?: string
  owner?: { kind: 'thread' | 'pane'; id: string }
  generation?: number
  controller?: AbortController
  rootExecutionId?: string
  parentExecutionId?: string
  toolCallId?: string
  turnId?: string
  inputBytes?: number
  write?: boolean
}

interface Outcome {
  state: Terminal
  cached?: boolean
  code?: string
  bytes?: number
  jobId?: string
  resultRef?: string
}

export interface OperationSnapshot extends Omit<BeginOperation, 'controller' | 'clientNonce' | 'owner'>, Omit<Outcome, 'state'> {
  operationId: string
  eventId: string
  sequence: number
  actor: string
  threadId?: string
  startedAt: number
  updatedAt: number
  state: 'received' | Progress | Terminal
  approvalId?: string
  terminal: boolean
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const principal = ({ workspaceId, executionId, clientNonce }: OperationScope) =>
  executionId || clientNonce ? digest(JSON.stringify([workspaceId, executionId ? 'execution' : 'external', executionId || clientNonce])) : undefined
const identifier = (value?: string) => value && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value) ? value : undefined
const MAX_MEMORY_ROWS = 1024
const RETENTION_MS = 90 * 86400_000
type Stored = { principal_hash: string; snapshot: string }

/** One ledger per main process. Admission failures propagate before work begins.
 * Completion storage failures leave a recoverable unknown operation, never a second execution.
 */
export class ExecutionLedger {
  private readonly db?: AppDatabase
  private readonly memory = new Map<string, Stored>()
  private readonly active = new Map<string, { controller: AbortController; requestCancel: () => void }>()
  private readonly jobs = new Map<string, (state: Terminal) => void>()
  private readonly unsubscribe?: () => void
  private readonly counters: ReturnType<typeof admissionMetrics>
  private nextPrune = 0

  constructor(db?: AppDatabase, private readonly background?: BackgroundManager) {
    this.counters = admissionMetrics(db)
    // A test double without a DB may run the same protocol in bounded memory.
    if (db && typeof db.prepare === 'function' && typeof db.transaction === 'function') {
      const ready = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mcp_operations'").get()
      if (ready) {
        this.db = db
        this.recover()
      }
    }
    this.unsubscribe = background?.onJobUpdate?.(job => this.observeJob(job))
  }

  private recover() {
    const rows = this.db!.prepare('SELECT principal_hash, snapshot FROM mcp_operations WHERE terminal = 0').all() as Stored[]
    for (const row of rows) {
      const op: OperationSnapshot = JSON.parse(row.snapshot)
      const job = op.jobId && this.db!.prepare('SELECT status FROM background_jobs WHERE id = ? AND workspace_id = ?')
        .get(op.jobId, op.workspaceId) as { status: BackgroundJob['status'] } | undefined
      const state = job && jobState(job.status)
      this.persist({ ...op, sequence: op.sequence + 1, eventId: randomUUID(), updatedAt: Date.now(),
        state: state || 'unknown', terminal: true, code: state ? undefined : 'restart-unconfirmed' }, row.principal_hash)
    }
  }

  private persist(op: OperationSnapshot, hash: string) {
    const snapshot = JSON.stringify(op)
    if (this.db) {
      const db = this.db
      db.transaction(() => {
        const updated = db.prepare(`INSERT INTO mcp_operations
          (operation_id,principal_hash,workspace_id,actor,request_id,tool,ts,updated_at,terminal,snapshot)
          VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(operation_id) DO UPDATE SET updated_at=excluded.updated_at,terminal=excluded.terminal,snapshot=excluded.snapshot
          WHERE mcp_operations.terminal=0`).run(op.operationId,hash,op.workspaceId,op.actor,op.requestId,op.tool,op.startedAt,
          op.updatedAt,Number(op.terminal),snapshot)
        if (updated.changes === 0) return
        db.prepare('INSERT INTO mcp_operation_events(operation_id,sequence,event_id,recorded_at,state) VALUES (?,?,?,?,?)')
          .run(op.operationId,op.sequence,op.eventId,op.updatedAt,op.state)
        if (op.updatedAt >= this.nextPrune) {
          db.prepare('DELETE FROM mcp_operations WHERE terminal=1 AND ts<?').run(op.updatedAt - RETENTION_MS)
          this.nextPrune = op.updatedAt + 86400_000
        }
      })()
      mcpOperationChanged(db)
    } else {
      this.memory.set(op.operationId, { principal_hash: hash, snapshot })
      if (this.memory.size > MAX_MEMORY_ROWS) this.memory.delete(this.memory.keys().next().value!)
    }
  }

  private observeJob(job: BackgroundJob) {
    const state = jobState(job.status)
    if (!state) return
    const complete = this.jobs.get(job.id)
    if (!complete) return
    this.jobs.delete(job.id)
    complete(state)
  }

  begin(input: BeginOperation) {
    const hash = principal(input) ?? digest(randomUUID())
    const operationId = randomUUID()
    const startedAt = Date.now()
    // Deliberate allowlist: never persist arguments, arbitrary headers, authorization credentials or result bodies.
    let op: OperationSnapshot = {
      operationId, requestId: identifier(input.requestId) ?? randomUUID(),
      tool: identifier(input.tool) ?? 'unknown', action: identifier(input.action),
      generation: input.generation, threadId: input.owner?.kind === 'thread' ? input.owner.id : undefined,
      workspaceId: input.workspaceId, executionId: identifier(input.executionId),
      rootExecutionId: identifier(input.rootExecutionId ?? input.executionId), parentExecutionId: identifier(input.parentExecutionId),
      turnId: identifier(input.turnId), toolCallId: identifier(input.toolCallId),
      actor: input.owner ? input.owner.kind + ':' + input.owner.id : 'external:' + hash.slice(0, 12),
      inputBytes: input.inputBytes, write: input.write, eventId: randomUUID(), sequence: 1, startedAt, updatedAt: startedAt,
      state: 'received', terminal: false
    }
    this.persist(op, hash)
    const advance = (change: Partial<OperationSnapshot>) => {
      if (op.terminal) return
      op = { ...op, ...change, eventId: randomUUID(), sequence: op.sequence + 1, updatedAt: Date.now() }
      try { this.persist(op, hash) } catch { this.counters.persistenceFailures++ }
    }
    const requestCancel = () => {
      if (!op.terminal && op.state !== 'cancel_requested') advance({ state: 'cancel_requested' })
    }
    if (input.controller) {
      this.active.set(operationId, { controller: input.controller, requestCancel })
      input.controller.signal.addEventListener('abort', requestCancel, { once: true })
      if (input.controller.signal.aborted) requestCancel()
    }
    return {
      operationId,
      progress: (update: { state: Progress; approvalId?: string }) => {
        if (op.terminal || op.state === 'cancel_requested' || op.jobId) return
        advance({ state: update.state, approvalId: identifier(update.approvalId) ?? op.approvalId })
      },
      finish: (outcome: Outcome) => {
        if (op.terminal || op.jobId) return
        input.controller?.signal.removeEventListener('abort', requestCancel)
        this.active.delete(operationId)
        const jobId = identifier(outcome.jobId)
        const jobRunning = outcome.state === 'succeeded' && jobId && this.background
        advance({ code: identifier(outcome.code), resultRef: identifier(outcome.resultRef), bytes: outcome.bytes, cached: outcome.cached,
          state: jobRunning ? 'running' : outcome.state, terminal: !jobRunning, jobId })
        if (jobRunning && jobId && op.workspaceId) {
          this.jobs.set(jobId, state => advance({ state, terminal: true }))
          // A very short-lived process can finish before the RPC returns its receipt.
          try {
            const job = this.background?.list(op.workspaceId).find(job => job.id === jobId)
            if (job) this.observeJob(job)
          } catch { /* the manager's transition notification will reconcile the job */ }
        }
      }
    }
  }

  status(id: string, scope: OperationScope): OperationSnapshot | null {
    const hash = principal(scope)
    if (!hash) return null
    const row = this.db
      ? this.db.prepare('SELECT snapshot,principal_hash FROM mcp_operations WHERE operation_id=? AND principal_hash=?').get(id, hash) as Stored | undefined
      : this.memory.get(id)
    return row?.principal_hash === hash ? JSON.parse(row.snapshot) as OperationSnapshot : null
  }

  list(scope: OperationScope): OperationSnapshot[] {
    const hash = principal(scope)
    if (!hash) return []
    const rows = this.db
      ? this.db.prepare('SELECT snapshot FROM mcp_operations WHERE principal_hash=? ORDER BY ts DESC,id DESC LIMIT 20').all(hash) as Stored[]
      : [...this.memory.values()].filter(row => row.principal_hash === hash).reverse().slice(0, 20)
    return rows.map(row => JSON.parse(row.snapshot) as OperationSnapshot)
  }

  cancel(id: string, scope: OperationScope): boolean {
    const active = this.active.get(id)
    if (!active || !this.status(id, scope)) return false
    active.controller.abort()
    return true
  }

  recordAdmission(kind: 'attempts' | 'malformed' | 'unknownTool' | 'busy' | 'beforeStart') {
    this.counters[kind]++
  }

  listed(count: number) {
    this.counters.listRequests++
    this.counters.announced += count
  }

  metrics() {
    return { ...summarizeOperations(this.db, this.memory.values()), ...this.counters, admission: { ...this.counters } }
  }

  dispose() {
    this.unsubscribe?.()
    this.jobs.clear()
    for (const { controller } of this.active.values()) controller.abort()
    this.active.clear()
  }
}

function jobState(status: BackgroundJob['status']): Terminal | undefined {
  if (status === 'exited') return 'succeeded'
  if (status === 'killed') return 'cancelled'
  if (status === 'failed') return 'failed'
}
