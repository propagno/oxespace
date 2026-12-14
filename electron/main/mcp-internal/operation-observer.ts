import type { AppDatabase } from '../db'
import type { OperationSnapshot } from './execution-ledger'
import type { McpAdmissionMetrics, McpOperationMetrics } from '../../../shared/types/diagnostics'

const admissions = new WeakMap<AppDatabase, McpAdmissionMetrics>()

export function admissionMetrics(db?: AppDatabase) {
  const prior = db && admissions.get(db)
  if (prior) return prior
  const counters = { attempts: 0, malformed: 0, unknownTool: 0, busy: 0, beforeStart: 0, listRequests: 0, announced: 0, persistenceFailures: 0 }
  if (db) admissions.set(db, counters)
  return counters
}

const observers = new WeakMap<AppDatabase, () => void>()
const queued = new WeakSet<AppDatabase>()

export function observeMcpOperations(db: AppDatabase, listener: () => void) {
  observers.set(db, listener)
}

/** Combine bursts into one refresh instead of broadcasting each state transition to every window. */
export function mcpOperationChanged(db: AppDatabase) {
  if (queued.has(db) || !observers.has(db)) return
  queued.add(db)
  setTimeout(() => {
    queued.delete(db)
    observers.get(db)?.()
  }, 250).unref?.()
}

const WINDOW_SIZE = 1000

export function summarizeOperations(db?: AppDatabase, fallback: Iterable<{ snapshot: string }> = []): McpOperationMetrics {
  const rows = db
    ? db.prepare('SELECT snapshot FROM mcp_operations ORDER BY ts DESC, id DESC LIMIT ?').all(WINDOW_SIZE) as { snapshot: string }[]
    : Array.from(fallback).reverse().slice(0, WINDOW_SIZE)
  const values = rows.map(row => JSON.parse(row.snapshot) as OperationSnapshot)
  const elapsed: number[] = []
  const count = { bytes: 0, cached: 0, errors: 0, rejected: 0, cancelled: 0, unknown: 0, timedOut: 0, running: 0 }
  const tools = new Map<string, { tool: string; calls: number; bytes: number; failed: number }>()
  for (const op of values) {
    const byTool = tools.get(op.tool) ?? { tool: op.tool, calls: 0, bytes: 0, failed: 0 }
    byTool.calls++
    byTool.bytes += op.bytes ?? 0
    if (op.state === 'failed' || op.state === 'timed_out') byTool.failed++
    tools.set(op.tool, byTool)
    if (!op.terminal) count.running++
    else elapsed.push(Math.max(0, op.updatedAt - op.startedAt))
    if (op.state === 'failed') count.errors++
    if (op.state === 'unknown') count.unknown++
    if (op.state === 'rejected' || op.state === 'denied') count.rejected++
    if (op.state === 'timed_out') count.timedOut++
    if (op.state === 'cancelled') count.cancelled++
    count.bytes += op.bytes ?? 0
    if (op.cached) count.cached++
  }
  elapsed.sort((a, b) => a - b)
  const percentile = (p: number) => elapsed[Math.ceil(elapsed.length * p) - 1] ?? null
  return {
    admission: { ...admissionMetrics(db) },
    ...count, calls: values.length, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99),
    tools: Array.from(tools.values()).sort((a,b) => b.calls - a.calls),
    recent: values.slice(0, 20).map(({ operationId, tool, state, startedAt, updatedAt, actor }) =>
      ({ operationId, tool, state, startedAt, updatedAt, origin: actor.split(':')[0] })),
    providerTokens: null
  }
}
