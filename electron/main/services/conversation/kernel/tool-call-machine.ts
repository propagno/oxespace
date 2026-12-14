import type { ThreadEvent, ThreadSnapshot } from '../../../../../shared/types/thread'

/**
 * Legal transitions for a tool call's state.
 *
 * Providers report a tool call more than once (start, progress, result) and the
 * reports can arrive out of order — a delayed "running" after the result, or a
 * replayed start after recovery. A call that has reached a terminal state must
 * never be revived by a late report, and an `unknown` call (turn ended without a
 * result) may still learn its real outcome.
 */
export type ToolCallState = 'running' | 'completed' | 'failed' | 'unknown' | 'cancelled'

const TERMINAL: ReadonlySet<ToolCallState> = new Set(['completed', 'failed', 'cancelled'])

export function isTerminalToolState(state: ToolCallState): boolean {
  return TERMINAL.has(state)
}

/** The state to keep when `incoming` is reported for a call currently in `current`. */
export function nextToolState(current: ToolCallState, incoming: ToolCallState): ToolCallState {
  if (isTerminalToolState(current)) return current
  // A late "running" must not undo an "unknown" settlement either: the turn is over.
  if (current === 'unknown' && incoming === 'running') return current
  return incoming
}

/** A late provider result must match one and only one occurrence in a closed turn.
 * Return its existing slot so persistence keeps the original operation envelope. */
export function reconcileToolResult(snapshot: ThreadSnapshot, incoming: Extract<ThreadEvent, { type: 'tool' }>): number | undefined {
  if (!incoming.turnId || !isTerminalToolState(incoming.state)) return
  const turns = snapshot.turns?.filter(turn => turn.nativeId === incoming.turnId)
  if (turns?.length !== 1 || turns[0].status === 'running') return
  let slot: number | undefined
  for (let index = snapshot.events.length - 1; index >= 0; index--) {
    const event = snapshot.events[index]
    if (event.type !== 'tool' || event.turnId !== incoming.turnId || event.id !== incoming.id ||
        event.agentId !== incoming.agentId || (event.attempt ?? 1) !== (incoming.attempt ?? 1)) continue
    if (slot !== undefined || event.name !== incoming.name || event.state !== 'unknown') return
    slot = index
  }
  if (slot === undefined) return
  const previous = snapshot.events[slot]
  if (previous.type !== 'tool') return
  const { reconcileOnly: _marker, ...result } = incoming
  snapshot.events[slot] = {
    ...previous, ...result, detail: result.detail || previous.detail,
    output: result.output || previous.output
  }
  return slot
}
