import type { ThreadEvent, ThreadSnapshot } from './types/thread'
import { taskNotification } from './native-session-text'

/** Bind queued frames to a turn even when a new read skips the idle state. */
export function liveTurnKey(snapshot: ThreadSnapshot): string {
  const turn = snapshot.turns?.at(-1)
  const generation = snapshot.thread.generation ?? 1
  if (turn) return JSON.stringify([generation, turn.sequence, turn.id])
  for (let i = snapshot.events.length - 1; i >= 0; i--) {
    const event = snapshot.events[i]
    if (streamBoundary(snapshot, event)) return JSON.stringify([generation, event.type === 'message' ? event.id : i])
  }
  return String(generation)
}

/** A continuation may have no user prompt. A steer stays inside the current turn. */
export function streamBoundary(snapshot: ThreadSnapshot, event: ThreadEvent): boolean {
  return event.type === 'completed' ||
    (event.type === 'message' && event.role === 'user' && event.phase !== 'steer' && !taskNotification(event.text)) ||
    (event.type === 'activity' && event.id === snapshot.turns?.at(-1)?.id)
}

export function isStreamMessage(snapshot: ThreadSnapshot, event: ThreadEvent): event is Extract<ThreadEvent, { type: 'message' }> {
  const turn = snapshot.turns?.at(-1)
  return event.type === 'message' && event.role === 'assistant' &&
    (!event.turnId || !turn || event.turnId === turn.id || event.turnId === turn.nativeId)
}

export function streamMessageIndex(snapshot: ThreadSnapshot, id: string): number {
  for (let i = snapshot.events.length - 1; i >= 0; i--) {
    const event = snapshot.events[i]
    if (streamBoundary(snapshot, event)) break
    if (isStreamMessage(snapshot, event) && event.id === id) return i
  }
  return -1
}

export interface TextRange { start: number; text: string; originalLength?: number }
export const rangeLength = (part: Pick<TextRange, 'text' | 'originalLength'>): number => Math.max(part.text.length, part.originalLength ?? 0)

/** Coalesce touching UTF-16 ranges. Keep earlier text where ranges overlap. */
export function mergeRanges(parts: TextRange[]): TextRange[] {
  const merged: TextRange[] = []
  for (const part of parts.sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1)
    if (!last || part.start > last.start + rangeLength(last)) {
      merged.push({ ...part })
      continue
    }
    const overlap = last.start + rangeLength(last) - part.start
    if (overlap >= rangeLength(part)) continue
    const size = rangeLength(last) + rangeLength(part) - overlap
    // A clipped prefix must never be joined directly to text past its missing suffix.
    if (last.text.length === rangeLength(last)) last.text += part.text.slice(overlap)
    if (size > last.text.length) last.originalLength = size
  }
  return merged
}
