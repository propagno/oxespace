import type { AppDatabase } from '../../db'
import { reviewRecipient, type ThreadReviewRequest, type ReviewReceipt } from '../../../../shared/threadReview'
import type { ThreadSnapshot } from '../../../../shared/types/thread'
import type { ThreadManager } from './thread-manager'

export interface ReviewReservation { operationId: string; recipient: string }

export function assertReviewRecipient(thread: Parameters<typeof reviewRecipient>[0], review?: ReviewReservation): void {
  if (review && (reviewRecipient(thread) !== review.recipient || thread.pendingConfiguration || thread.queue?.length ||
    thread.status === 'approval' || thread.status === 'running')) throw Error('Review recipient unavailable')
}

// Some adapters complete synchronously before send() returns. A final status
// alone is not evidence of acceptance. Save the acknowledgement on this turn.
export function recordReviewAck(snapshot: ThreadSnapshot, operationId: string, persist: () => void): void {
  const turn = snapshot.turns?.at(-1)
  if (!turn || turn.status === 'interrupted' || turn.operationId !== operationId || turn.inputAcknowledged) return
  turn.inputAcknowledged = true
  try { persist() } catch (error) {
    delete turn.inputAcknowledged
    throw error
  }
}

// The operation primary key survives a lost IPC reply. A repeated call can only
// inspect the original message, including after the conversation has moved on.
function receipt(db: AppDatabase, id: string, operation: string, text: string): ReviewReceipt | undefined {
  const row = db.prepare(`SELECT o.thread_id, o.state, o.turn_id,
    json_extract(t.data_json, '$.inputAcknowledged') AS acknowledged
    FROM conversation_operations o LEFT JOIN conversation_turns t ON t.thread_id=o.thread_id AND t.id=o.turn_id
    WHERE o.id=?`).get(operation) as { thread_id: string; state: string; turn_id: string; acknowledged: number | null } | undefined
  if (!row) return undefined
  if (row.thread_id !== id) return 'refused'
  const prompt = db.prepare(`SELECT data_json FROM conversation_events
    WHERE thread_id=? AND turn_id=? ORDER BY seq LIMIT 1`).get(id, row.turn_id) as { data_json: string } | undefined
  if (!prompt) return 'unknown'
  const message = JSON.parse(prompt.data_json)
  if (message.type !== 'message' || message.id !== row.turn_id || message.role !== 'user' || message.text !== text) return 'refused'
  return row.acknowledged || ['acknowledged', 'running'].includes(row.state) ? 'acknowledged' : 'unknown'
}

const active = new WeakMap<AppDatabase, Map<string, { id: string; text: string; request: ThreadReviewRequest; result: Promise<ReviewReceipt> }>>()

export async function submitReview(db: AppDatabase, manager: ThreadManager, id: string, text: string, request: ThreadReviewRequest): Promise<ReviewReceipt> {
  const operationId = 'review:' + request.batchId
  const pending = active.get(db) ?? new Map()
  const existing = pending.get(operationId)
  if (existing && !request.checkOnly) {
    return existing.id === id && existing.text === text && existing.request.recipient === request.recipient ? existing.result : 'refused'
  }
  const prior = receipt(db, id, operationId, text)
  if (prior || request.checkOnly) return prior ?? 'unknown'
  active.set(db, pending)
  const result = Promise.resolve().then(async (): Promise<ReviewReceipt> => {
    try {
      await manager.send(id, text, [], undefined, false, { operationId, recipient: request.recipient })
    } catch {
      // A failure after dispatch cannot be interpreted as permission to resend.
      return receipt(db, id, operationId, text) ?? 'refused'
    }
    return receipt(db, id, operationId, text) ?? 'unknown'
  }).finally(() => pending.delete(operationId))
  pending.set(operationId, { id, text, request, result })
  return result
}
