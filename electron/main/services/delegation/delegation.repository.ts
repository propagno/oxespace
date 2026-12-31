import type { AppDatabase } from '../../db'
import type {
  DelegationCheckout,
  DelegationNativeSession,
  DelegationTask,
  KnowledgeTransferBundle
} from '../../../../shared/types/delegation'

export interface DelegationPage {
  tasks: DelegationTask[]
  nextCursor: string | null
}

export class DelegationRepository {
  constructor(private readonly db: AppDatabase) {}

  get(id: string): DelegationTask | undefined {
    const row = this.db.prepare('SELECT payload FROM delegations WHERE id = ?').get(id) as { payload: string } | undefined
    return row ? this.decode(row.payload) : undefined
  }

  all(): DelegationTask[] {
    return (this.db.prepare('SELECT payload FROM delegations').all() as Array<{ payload: string }>).map(row => this.decode(row.payload))
  }

  byWorkspace(workspaceId: string, limit = 100, cursor?: string): DelegationPage {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid delegation page size')
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)))
    const decoded = cursor ? decodeCursor(cursor) : null
    const rows = (decoded ? this.db.prepare(`
      SELECT d.payload, i.updated_at AS updatedAt
      FROM delegation_task_index i
      JOIN delegations d ON d.id = i.task_id
      WHERE (i.workspace_id = ? OR i.origin_workspace_id = ?)
        AND (i.updated_at < ? OR (i.updated_at = ? AND i.task_id < ?))
      ORDER BY i.updated_at DESC, i.task_id DESC
      LIMIT ?
    `).all(workspaceId, workspaceId, decoded.updatedAt, decoded.updatedAt, decoded.id, safeLimit + 1) : this.db.prepare(`
      SELECT d.payload, i.updated_at AS updatedAt
      FROM delegation_task_index i
      JOIN delegations d ON d.id = i.task_id
      WHERE (i.workspace_id = ? OR i.origin_workspace_id = ?)
      ORDER BY i.updated_at DESC, i.task_id DESC
      LIMIT ?
    `).all(workspaceId, workspaceId, safeLimit + 1)) as Array<{ payload: string; updatedAt: number }>
    const page = rows.slice(0, safeLimit)
    const tail = page.at(-1)
    return {
      tasks: page.map(row => this.decode(row.payload)),
      nextCursor: rows.length > safeLimit && tail ? encodeCursor(tail.updatedAt, JSON.parse(tail.payload).id) : null
    }
  }

  byProject(project: string, workspaceId: string, limit = 100, cursor?: string): DelegationPage {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid delegation page size')
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)))
    const decoded = cursor ? decodeCursor(cursor) : null
    const hasProject = typeof project === 'string' && project.length > 0
    const scopeClause = hasProject
      ? "(i.workspace_id = ? OR i.origin_workspace_id = ? OR i.project = ? OR json_extract(d.payload, '$.originProjectId') = ?)"
      : '(i.workspace_id = ? OR i.origin_workspace_id = ?)'
    const scopeParams: unknown[] = hasProject ? [workspaceId, workspaceId, project, project] : [workspaceId, workspaceId]
    const rows = (decoded ? this.db.prepare(`
      SELECT DISTINCT d.id, d.payload, i.updated_at AS updatedAt
      FROM delegation_task_index i
      JOIN delegations d ON d.id = i.task_id
      WHERE ${scopeClause}
        AND (i.updated_at < ? OR (i.updated_at = ? AND i.task_id < ?))
      ORDER BY i.updated_at DESC, i.task_id DESC
      LIMIT ?
    `).all(...scopeParams, decoded.updatedAt, decoded.updatedAt, decoded.id, safeLimit + 1) : this.db.prepare(`
      SELECT DISTINCT d.id, d.payload, i.updated_at AS updatedAt
      FROM delegation_task_index i
      JOIN delegations d ON d.id = i.task_id
      WHERE ${scopeClause}
      ORDER BY i.updated_at DESC, i.task_id DESC
      LIMIT ?
    `).all(...scopeParams, safeLimit + 1)) as Array<{ payload: string; updatedAt: number }>
    const page = rows.slice(0, safeLimit)
    const tail = page.at(-1)
    return {
      tasks: page.map(row => this.decode(row.payload)),
      nextCursor: rows.length > safeLimit && tail ? encodeCursor(tail.updatedAt, JSON.parse(tail.payload).id) : null
    }
  }

  /** Active delegations, plus running channel tasks (Channels beta): the 12 / project's 4 limits hold for both together. */
  activeCount(project?: string): number {
    const states = "'preparing','starting','accepted','blocked'"
    const sql = `SELECT COUNT(*) AS count FROM delegation_task_index i
      JOIN delegations d ON d.id=i.task_id WHERE i.state IN (${states})
      AND (i.state <> 'preparing' OR json_extract(d.payload, '$.admission.phase') IS NULL)`
    const row = project ? this.db.prepare(sql + ' AND i.project = ?').get(project) : this.db.prepare(sql).get()
    return (row as { count: number }).count + this.channelRunning(project)
  }

  private channelRunning(project?: string): number {
    try {
      const row = project
        ? this.db.prepare("SELECT COUNT(*) AS count FROM channel_tasks t JOIN channels c ON c.id = t.channel_id WHERE t.state = 'running' AND c.delegation_project = ?").get(project)
        : this.db.prepare("SELECT COUNT(*) AS count FROM channel_tasks WHERE state = 'running'").get()
      return (row as { count: number }).count
    } catch { return 0 } // a database from before the channels migration
  }

  forExecution(executionId: string): DelegationTask[] {
    return (this.db.prepare(`
      SELECT payload FROM delegations
      WHERE origin_execution = ? OR json_extract(payload, '$.destinationExecutionId') = ?
    `).all(executionId, executionId) as Array<{ payload: string }>).map(row => this.decode(row.payload))
  }

  forPane(paneId: string): DelegationTask | undefined {
    const row = this.db.prepare("SELECT payload FROM delegations WHERE json_extract(payload, '$.paneId') = ? LIMIT 1")
      .get(paneId) as { payload: string } | undefined
    return row ? this.decode(row.payload) : undefined
  }

  save(task: DelegationTask): void {
    this.db.transaction(() => this.saveAtomic(task))()
  }

  /** Edges are immutable. Only existing tasks of this requester and destination
   * can be referenced, so direct creates cannot introduce forward edges or cycles. */
  prerequisite(id: string, originId: string, targetId: string, project: string) {
    const row = this.db.prepare(`SELECT i.state FROM delegation_task_index i JOIN delegations d ON i.task_id=d.id
      WHERE i.task_id=? AND d.origin_execution=? AND i.workspace_id=? AND i.project=?`)
      .get(id, originId, targetId, project) as { state: DelegationTask['state'] } | undefined
    if (!row || this.hasCancelledAncestor(id)) throw Error('Delegation dependency unavailable')
    return row.state
  }

  // Cancelled parents can never be approved. Preserve their descendants for inspection
  // without consuming queue slots. Failed and interrupted parents remain recoverable.
  private lineage(scope: 'task' | 'queue'): string {
    const seed = scope === 'task' ? 'SELECT ?, ?' : `
      SELECT i.task_id, i.task_id FROM delegation_task_index i JOIN delegations d ON d.id=i.task_id
      WHERE i.state='preparing' AND json_extract(d.payload,'$.admission.phase') IS NOT NULL`
    return `WITH RECURSIVE ancestry(root, id) AS (
      ${seed} UNION
      SELECT a.root, dep.value FROM ancestry a JOIN delegations d ON d.id=a.id
      JOIN json_each(d.payload, '$.dependsOn') dep WHERE json_extract(d.payload,'$.admission.phase') IS NOT NULL
    ), cancelled AS (
      SELECT DISTINCT a.root FROM ancestry a JOIN delegation_task_index i ON i.task_id=a.id WHERE i.state='cancelled'
    )`
  }

  hasCancelledAncestor(id: string): boolean {
    return !!this.db.prepare(this.lineage('task') + ' SELECT 1 FROM cancelled LIMIT 1').get(id, id)
  }

  waitingCount(): number {
    return (this.db.prepare(this.lineage('queue') + `
      SELECT count(*) AS n FROM ancestry WHERE id=root AND root NOT IN (SELECT root FROM cancelled)`)
      .get() as { n: number }).n
  }

  private saveAtomic(task: DelegationTask): void {
    if (task.state !== 'preparing') delete task.admission
    task.updatedAt = Date.now()
    this.db.prepare(`
      INSERT INTO delegations(id, origin_execution, request_key, workspace_id, payload)
      VALUES(?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        payload = excluded.payload,
        origin_execution = excluded.origin_execution,
        request_key = excluded.request_key,
        workspace_id = excluded.workspace_id
    `).run(task.id, task.originExecutionId, task.key, task.workspaceId, JSON.stringify({ ...task, dependencies: undefined, recoveryActions: undefined }))
    if (task.checkout) this.saveCheckout(task.id, task.branchIntent ?? { strategy: task.checkout.strategy }, task.checkout)
    if (task.nativeSession) this.saveSession(task.id, task.nativeSession)
    else this.db.prepare('DELETE FROM delegation_session_bindings WHERE task_id = ?').run(task.id)
    if (task.knowledgeBundle) this.saveBundle(task.id, task.knowledgeBundle)
  }

  saveCheckout(taskId: string, requested: unknown, checkout: DelegationCheckout): void {
    const now = Date.now()
    this.db.prepare(`
      INSERT INTO delegation_checkouts(task_id, schema_version, strategy, requested_json, resolved_json, created_at, updated_at)
      VALUES(?, 1, ?, ?, ?, ?, ?)
      ON CONFLICT(task_id) DO UPDATE SET
        strategy = excluded.strategy,
        requested_json = excluded.requested_json,
        resolved_json = excluded.resolved_json,
        updated_at = excluded.updated_at
    `).run(taskId, checkout.strategy, JSON.stringify(requested), JSON.stringify(checkout), now, now)
  }

  saveSession(taskId: string, session: DelegationNativeSession): void {
    this.db.prepare(`
      INSERT INTO delegation_session_bindings(
        task_id, provider, native_session_id, canonical_root, generation, resumable, observed_at, updated_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(task_id) DO UPDATE SET
        provider = excluded.provider,
        native_session_id = excluded.native_session_id,
        canonical_root = excluded.canonical_root,
        generation = excluded.generation,
        resumable = excluded.resumable,
        observed_at = excluded.observed_at,
        updated_at = excluded.updated_at
    `).run(taskId, session.provider, session.nativeSessionId, session.canonicalRoot, session.generation,
      Number(session.resumable), session.observedAt, Date.now())
  }

  saveBundle(taskId: string, bundle: KnowledgeTransferBundle): void {
    const existing = this.db.prepare('SELECT bundle_sha256 FROM delegation_handoff_revisions WHERE task_id = ? AND revision = ?').get(taskId, bundle.revision) as { bundle_sha256: string } | undefined
    if (existing && existing.bundle_sha256 !== bundle.sha256) throw new Error('HANDOFF_REVISION_IMMUTABLE')
    this.db.prepare(`
      INSERT OR IGNORE INTO delegation_handoff_revisions(task_id, revision, bundle_json, bundle_sha256, created_at)
      VALUES(?, ?, ?, ?, ?)
    `).run(taskId, bundle.revision, JSON.stringify(bundle), bundle.sha256, bundle.createdAt)
  }

  /** Provider attempts advance even if no native session was established. */
  beginProviderAttempt(task: DelegationTask, operation: 'provider-start' | 'provider-resume'): number {
    return this.db.transaction(() => {
      const latest = this.db.prepare(`
        SELECT MAX(generation) AS generation FROM delegation_operation_journal
        WHERE task_id = ? AND operation IN ('provider-start', 'provider-resume')
      `).get(task.id) as { generation: number | null }
      const generation = Math.max(latest.generation ?? 0, task.nativeSession?.generation ?? 0) + 1
      if (this.runningAttempt(task.id)) throw Error('Provider operation already in progress')
      task.state = 'starting'
      task.error = undefined
      task.destinationExecutionId = undefined
      this.saveAtomic(task)
      this.journal(task.id, operation, generation, 'running')
      return generation
    })()
  }

  runningAttempt(taskId: string): number | undefined {
    const row = this.db.prepare(`
      SELECT generation FROM delegation_operation_journal
      WHERE task_id = ? AND operation IN ('provider-start', 'provider-resume') AND state = 'running'
      ORDER BY generation DESC LIMIT 1
    `).get(taskId) as { generation: number } | undefined
    return row?.generation
  }

  journal(taskId: string, operation: string, generation: number, state: 'requested' | 'running' | 'succeeded' | 'failed' | 'unknown', receipt?: unknown, error?: string): void {
    const now = Date.now()
    this.db.prepare(`
      INSERT INTO delegation_operation_journal(
        task_id, operation, generation, state, receipt_json, error, started_at, finished_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(task_id, operation, generation) DO UPDATE SET
        state = excluded.state,
        receipt_json = excluded.receipt_json,
        error = excluded.error,
        finished_at = excluded.finished_at
      WHERE excluded.operation NOT IN ('provider-start', 'provider-resume')
         OR delegation_operation_journal.state IN ('requested', 'running')
    `).run(taskId, operation, generation, state, receipt === undefined ? null : JSON.stringify(receipt), error ?? null,
      now, ['succeeded', 'failed', 'unknown'].includes(state) ? now : null)
  }

  operationSucceeded(taskId: string, operation: string, generation: number): boolean {
    return Boolean(this.db.prepare(`
      SELECT 1 FROM delegation_operation_journal
      WHERE task_id = ? AND operation = ? AND generation = ? AND state = 'succeeded'
    `).get(taskId, operation, generation))
  }

  settleRunningUnknown(reason: string): number {
    return this.db.prepare(`
      UPDATE delegation_operation_journal
      SET state = 'unknown', error = ?, finished_at = ?
      WHERE state IN ('requested', 'running')
    `).run(reason, Date.now()).changes
  }

  private decode(payload: string): DelegationTask {
    const task = JSON.parse(payload) as DelegationTask
    task.schemaVersion ??= undefined
    task.surface ??= 'terminal'
    task.branchIntent ??= { strategy: 'generated' }
    delete task.dependencies
    if (task.dependsOn?.length) {
      // Read only the bounded projection. Dependency payloads can include large session snapshots.
      task.dependencies = this.db.prepare(`
        SELECT i.task_id AS id, json_extract(d.payload, '$.objective') AS objective, i.state
        FROM json_each(?) edge
        JOIN delegation_task_index i ON i.task_id = edge.value
        JOIN delegations d ON d.id = i.task_id
        WHERE i.project = ? AND i.workspace_id = ? AND coalesce(i.origin_workspace_id, i.workspace_id) = ?
        ORDER BY edge.key
      `).all(JSON.stringify(task.dependsOn), task.project, task.workspaceId,
        task.originWorkspaceId ?? task.workspaceId) as DelegationTask['dependencies']
    }
    task.recoveryActions = recoveryActions(task)
    return task
  }
}

function encodeCursor(updatedAt: number, id: string): string {
  return Buffer.from(JSON.stringify([updatedAt, id])).toString('base64url')
}

function decodeCursor(cursor: string): { updatedAt: number; id: string } {
  if (cursor.length > 256) throw new Error('Invalid delegation cursor')
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown
    if (!Array.isArray(value) || value.length !== 2 || !Number.isSafeInteger(value[0]) || typeof value[1] !== 'string' || !value[1]) throw new Error()
    return { updatedAt: value[0], id: value[1] }
  } catch { throw new Error('Invalid delegation cursor') }
}

function recoveryActions(task: DelegationTask): DelegationTask['recoveryActions'] {
  if (task.admission) return ['cancel']
  if (task.state === 'review') return ['open', 'approve', 'cancel']
  if (task.state === 'failed' || task.state === 'interrupted') {
    return task.nativeSession?.resumable ? ['open', 'resume', 'new-session', 'cancel'] : task.destinationThreadId ? ['open', 'new-session', 'cancel'] : ['open', 'retry', 'cancel']
  }
  if (['starting', 'accepted', 'blocked'].includes(task.state)) return ['open', 'continue', 'cancel']
  return ['open']
}
