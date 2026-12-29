import { taskNotification } from '../../../shared/native-session-text'
import type { ThreadTimelineItem } from './threadTimelineModel'

export function isPrompt(event: ThreadTimelineItem['event']): boolean {
  return event.type === 'message' && event.role === 'user' && !taskNotification(event.text)
}

interface PromptIndex {
  indexes: number[]
  turnsKey: string
  /** First prompt in each turn, or the prompt immediately preceding a promptless turn. */
  position: Map<string, number>
}

// Shared by the sticky navigator and the minimap. Never retain a previous row,
// its text or a predecessor array when streaming replaces the answer.
const byRows = new WeakMap<ThreadTimelineItem[], PromptIndex>()

export function threadPromptIndex(rows: ThreadTimelineItem[]): PromptIndex {
  const known = byRows.get(rows)
  if (known) return known
  const indexes: number[] = []
  const position = new Map<string, number>()
  let turnsKey = ''
  let lastTurnId = ''
  rows.forEach(({ event, turnId }, index) => {
    if (turnId !== lastTurnId) {
      turnsKey += (turnsKey ? '\n' : '') + turnId
      lastTurnId = turnId
    }
    const first = position.get(turnId)
    if (isPrompt(event)) {
      // A steering prompt can follow an earlier prompt in the same turn.
      if (first === undefined || first < 0 || rows[indexes[first]].turnId !== turnId) position.set(turnId, indexes.length)
      indexes.push(index)
    } else if (first === undefined) {
      position.set(turnId, indexes.length - 1)
    }
  })
  const result = { indexes, turnsKey, position }
  byRows.set(rows, result)
  return result
}

// Called only after the projector copied an identical prefix and rebuilt the
// tail. Row keys alone cannot establish stable user messages.
export function inheritPromptIndex(previous: ThreadTimelineItem[], next: ThreadTimelineItem[], start: number): void {
  const known = byRows.get(previous)
  if (!known || previous.length > next.length) return
  // New answer rows in the same turn leave prompt positions and turnsKey
  // unchanged. An empty history or a new turn always needs a fresh index.
  if (previous.length < next.length) {
    const turn = previous.at(-1)?.turnId
    if (turn === undefined) return
    for (let i = previous.length; i < next.length; i++) {
      if (next[i].turnId !== turn || isPrompt(next[i].event)) return
    }
  }
  for (let i = start; i < previous.length; i++) {
    const a = previous[i], b = next[i]
    if (a.turnId !== b.turnId) return
    if (a.event !== b.event && (isPrompt(a.event) || isPrompt(b.event))) return
  }
  byRows.set(next, known)
}
