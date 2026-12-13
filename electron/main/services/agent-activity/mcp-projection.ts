import type { McpThreadEvent } from '../../../../shared/types/agent-activity'
import type { AppDatabase } from '../../db'
import type { OperationSnapshot } from '../../mcp-internal/execution-ledger'
import { createThreadEventEnvelope } from '../conversation/thread-event-envelope'

/** Project the latest known state once per operation, without mutating conversation_events.
 * The sequence is a cursor in this projection only. A tool name or timestamp is never an identity.
 */
export function readMcpTimeline(db: AppDatabase, threadId: string): McpThreadEvent[] {
  const rows = db.prepare(`SELECT id,snapshot FROM mcp_operations WHERE actor=? ORDER BY ts DESC,id DESC LIMIT 50`)
    .all('thread:' + threadId) as Array<{ id: number; snapshot: string }>
  const timeline: McpThreadEvent[] = []
  for (const row of rows.reverse()) {
    const op = JSON.parse(row.snapshot) as OperationSnapshot
    if (op.threadId !== threadId) continue
    const state = !op.terminal ? 'running' : op.state === 'succeeded' ? 'completed' :
      op.state === 'cancelled' ? 'cancelled' : op.state === 'unknown' || op.state === 'timed_out' ? 'unknown' : 'failed'
    const event = createThreadEventEnvelope<McpThreadEvent['payload']>({
      threadId, sequence: row.id, generation: op.generation ?? 1,
      operationId: op.operationId, eventId: op.eventId, turnId: op.turnId, createdAt: op.startedAt,
      payload: {
        type: 'tool', id: op.toolCallId ?? 'mcp:' + op.operationId, name: op.tool, state,
        detail: [op.action, op.code].filter(Boolean).join(' · '), startedAt: op.startedAt,
        ...(op.terminal ? { completedAt: op.updatedAt } : {}),
        ...(op.turnId ? { turnId: op.turnId } : {})
      }
    })
    timeline.push({ ...event, updatedAt: op.updatedAt })
  }
  return timeline
}
