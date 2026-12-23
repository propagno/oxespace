import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../db'
import { effectiveAccess, type WorkspaceAccessLevel } from '../../../shared/access-ceiling'
import type { AgentExecution, ExecutionOwner } from './execution-registry'

export interface ExecutionLimits {
  depth: number
  concurrent: number
  calls: number
  inputBytes: number
  expansions: number
  windowMs: number
}

// A second, cross-route ceiling. The domain-specific 4/12 delegation limits,
// five handoffs per source, and per-actor mutation rate continue to apply.
const defaults: ExecutionLimits = {
  depth: 4, concurrent: 12, calls: 600, inputBytes: 8 * 1024 * 1024, expansions: 30, windowMs: 60_000
}

interface Node {
  node_id: string
  root_execution_id: string
  parent_execution_id: string
  parent_node_id: string | null
  owner_key: string | null
  execution_id: string | null
  access_level: WorkspaceAccessLevel
  depth: number
  active: number
  cancelled: number
}

interface Usage { window_start: number; calls: number; input_bytes: number; expansions: number }
const key = (owner: ExecutionOwner) => owner.kind + ':' + owner.id

/** SQLite is the only writer of lineage. Transactions never span a provider call or approval. */
export class ExecutionBudget {
  private readonly limits: ExecutionLimits
  private readonly waits = new Map<string, Set<string>>()
  private readonly bursts = new Map<string, { start: number; count: number }>()

  constructor(private readonly db: AppDatabase, limits: Partial<ExecutionLimits> = {}, private readonly now = Date.now) {
    this.limits = { ...defaults, ...limits }
  }

  private node(id: string) {
    return this.db.prepare('SELECT * FROM mcp_execution_lineage WHERE node_id = ?').get(id) as Node | undefined
  }

  private charge(root: string, bytes: number, expansion: boolean) {
    const now = this.now()
    const row = this.db.prepare('SELECT * FROM mcp_budget_usage WHERE root_execution_id = ?').get(root) as Usage | undefined
    const usage = row && now - row.window_start < this.limits.windowMs ? row : { window_start: now, calls: 0, input_bytes: 0, expansions: 0 }
    if (expansion) usage.expansions++
    else { usage.calls++; usage.input_bytes += bytes }
    if (usage.calls > this.limits.calls || usage.input_bytes > this.limits.inputBytes || usage.expansions > this.limits.expansions) {
      throw new Error('Execution root budget exhausted. Wait for the current budget window to end.')
    }
    this.db.prepare(`INSERT INTO mcp_budget_usage(root_execution_id, window_start, calls, input_bytes, expansions, updated_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(root_execution_id) DO UPDATE SET window_start=excluded.window_start,
      calls=excluded.calls, input_bytes=excluded.input_bytes, expansions=excluded.expansions, updated_at=excluded.updated_at`)
      .run(root, usage.window_start, usage.calls, usage.input_bytes, usage.expansions, now)
  }

  admit(execution: AgentExecution, bytes: number) {
    this.db.transaction(() => this.charge(execution.rootExecutionId ?? execution.id, bytes, false)).immediate()
  }

  private ensureSlot(root: string) {
    const count = this.db.prepare('SELECT count(*) AS n FROM mcp_execution_lineage WHERE root_execution_id = ? AND active = 1').get(root) as { n: number }
    if (count.n >= this.limits.concurrent) throw new Error('Execution root concurrency limit reached. Wait for a child execution to finish.')
  }

  reserve(parent: AgentExecution, nodeId: string = randomUUID(), ceiling?: WorkspaceAccessLevel): string {
    return this.db.transaction(() => {
      const root = parent.rootExecutionId ?? parent.id
      const depth = (parent.depth ?? 0) + 1
      if (depth > this.limits.depth) throw new Error('Maximum execution depth reached.')
      this.ensureSlot(root)
      this.charge(root, 0, true)
      this.db.prepare(`INSERT INTO mcp_execution_lineage(node_id, root_execution_id, parent_execution_id, parent_node_id, depth, access_level, created_at, active)
        VALUES (?, ?, ?, (SELECT node_id FROM mcp_execution_lineage WHERE execution_id=?), ?, ?, ?, 1)`)
        .run(nodeId, root, parent.id, parent.id, depth, effectiveAccess(parent.access, ceiling), this.now())
      return nodeId
    }).immediate()
  }

  /** Retried work already has a durable owner. Pre-upgrade tasks have none. */
  bindDelegation(taskId: string, owner: ExecutionOwner) {
    const id = 'delegation:' + taskId
    if (this.node(id)) this.bind(id, owner)
  }

  retryDelegation(taskId: string, replace = false) {
    const id = 'delegation:' + taskId
    this.db.transaction(() => {
      const node = this.node(id)
      if (!node) return
      if ((!replace && node.cancelled) || (node.parent_node_id && this.node(node.parent_node_id)?.cancelled)) throw new Error('Execution lineage was revoked.')
      if (!node.active) this.ensureSlot(node.root_execution_id)
      this.charge(node.root_execution_id, 0, true)
      if (replace) this.db.prepare('UPDATE mcp_execution_lineage SET owner_key=NULL, execution_id=NULL, active=1, cancelled=0 WHERE node_id=?').run(id)
      else if (!node.active) this.db.prepare('UPDATE mcp_execution_lineage SET execution_id=NULL, active=1 WHERE node_id=?').run(id)
    }).immediate()
  }

  /** A creation may be deferred (thread handoff). Only live children and launches consume a slot. */
  bind(nodeId: string, owner: ExecutionOwner, deferred = false) {
    this.db.transaction(() => {
      const node = this.node(nodeId)
      if (!node) throw new Error('Execution reservation not found.')
      if (node.cancelled) throw new Error('Execution lineage was revoked.')
      if (node.owner_key && node.owner_key !== key(owner)) throw new Error('Execution reservation already bound.')
      if (!node.active && !deferred) this.ensureSlot(node.root_execution_id)
      this.db.prepare(`UPDATE mcp_execution_lineage SET owner_key=?, active=?,
        execution_id=CASE WHEN active=0 THEN NULL ELSE execution_id END WHERE node_id=?`)
        .run(key(owner), Number(!deferred), nodeId)
    }).immediate()
  }

  /** Bound before launch, including daemon-restored panes. Do not trust caller-supplied lineage. */
  attach(execution: AgentExecution, restoring = false): boolean {
    return this.db.transaction(() => {
      const node = this.db.prepare('SELECT * FROM mcp_execution_lineage WHERE owner_key=?').get(key(execution.owner)) as Node | undefined
      if (!node) return true
      if (restoring && (node.cancelled || node.execution_id !== execution.id)) return false
      if (node.cancelled) throw new Error('Execution lineage was revoked.')
      if (!node.active) this.ensureSlot(node.root_execution_id)
      execution.rootExecutionId = node.root_execution_id
      execution.parentExecutionId = node.parent_execution_id
      execution.depth = node.depth
      execution.access = effectiveAccess(execution.access, node.access_level)
      this.db.prepare('UPDATE mcp_execution_lineage SET active=1, execution_id=? WHERE node_id=?').run(execution.id, node.node_id)
      return true
    }).immediate()
  }

  release(nodeId: string) {
    this.db.prepare('UPDATE mcp_execution_lineage SET active=0 WHERE node_id=? AND execution_id IS NULL').run(nodeId)
  }

  ended(execution: AgentExecution) {
    if (execution.parentExecutionId) {
      this.db.prepare('UPDATE mcp_execution_lineage SET active=0 WHERE owner_key=? AND execution_id=?').run(key(execution.owner), execution.id)
    }
  }

  /** At process boot the reconciled daemon list is authoritative; never free a live pane on a timer. */
  reconcile(live: ReadonlySet<string>) {
    this.db.transaction(() => {
      const rows = this.db.prepare('SELECT node_id, execution_id FROM mcp_execution_lineage WHERE active=1').all() as Node[]
      const clear = this.db.prepare('UPDATE mcp_execution_lineage SET active=0 WHERE node_id=?')
      for (const row of rows) if (!row.execution_id || !live.has(row.execution_id)) clear.run(row.node_id)
      this.db.prepare('DELETE FROM mcp_budget_usage WHERE updated_at < ?').run(this.now() - this.limits.windowMs)
    }).immediate()
  }

  /** Revoke only descendants actually launched from this branch. Normal end of a turn is not a cancellation. */
  revoke(nodeId: string): string[] {
    return this.db.transaction(() => {
      const rows = this.db.prepare(`WITH RECURSIVE branch(node_id, execution_id) AS (
        SELECT node_id, execution_id FROM mcp_execution_lineage WHERE node_id=?
        UNION SELECT child.node_id, child.execution_id FROM mcp_execution_lineage child JOIN branch ON child.parent_node_id=branch.node_id
      ) SELECT * FROM branch`).all(nodeId) as Node[]
      const cancel = this.db.prepare('UPDATE mcp_execution_lineage SET cancelled=1, active=0 WHERE node_id=?')
      for (const row of rows) cancel.run(row.node_id)
      return rows.flatMap(row => row.execution_id ? [row.execution_id] : []).reverse()
    }).immediate()
  }

  /** Bound identical prompts without progress. Keep digests only, never prompt text. */
  checkBurst(root: string, target: string, digest: string, revision: number) {
    const now = this.now()
    for (const [id, entry] of this.bursts) if (now - entry.start >= this.limits.windowMs) this.bursts.delete(id)
    const id = JSON.stringify([root, target, digest, revision])
    const entry = this.bursts.get(id) ?? { start: now, count: 0 }
    if (++entry.count > 3) throw new Error('Repeated prompt without progress. Inspect the destination before retrying.')
    this.bursts.set(id, entry)
  }

  /** Maintain wait dependencies only while blocked. Messages in both directions are legal. */
  async waiting<T>(from: string, to: string, perform: () => Promise<T>): Promise<T> {
    const pending = [to], visited = new Set<string>()
    while (pending.length) {
      const next = pending.pop()!
      if (next === from) throw new Error('Circular execution wait refused.')
      if (visited.has(next)) continue
      visited.add(next)
      pending.push(...this.waits.get(next) ?? [])
    }
    const edges = this.waits.get(from) ?? new Set<string>()
    if (edges.has(to)) throw new Error('An execution is already waiting for this target.')
    edges.add(to)
    this.waits.set(from, edges)
    try { return await perform() }
    finally { edges.delete(to); if (!edges.size) this.waits.delete(from) }
  }
}
