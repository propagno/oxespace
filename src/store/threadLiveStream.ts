import { markTailExtension } from './threadStreamIdentity'
import type { ThreadEvent, ThreadSnapshot, ThreadStreamChunk } from '../../shared/types/thread'
import { isStreamMessage, mergeRanges, streamBoundary, type TextRange } from '../../shared/threadStreaming'
import { MESSAGE_LIMIT } from '../../shared/threadExecution'

/**
 * OXE-520: the streamed text main sent ahead of its batched write, per assistant message: `text` starts `start`
 * characters into the message. A read that already holds it all lets it go; a read that holds less is extended by it,
 * so text never moves backwards while main's 80 ms write catches up.
 */
export interface LiveTail extends TextRange { gaps?: TextRange[] }
export type LiveTails = Map<string, LiveTail>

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

/** Keep disjoint fragments until another frame or a history read fills the gap. */
export function extendTail(tails: LiveTails, chunk: ThreadStreamChunk): void {
  if (!Number.isSafeInteger(chunk.at) || chunk.at < 0 || !chunk.text || chunk.at + chunk.text.length > MESSAGE_LIMIT) return
  const tail = tails.get(chunk.id)
  if (!tail) { tails.set(chunk.id, { start: chunk.at, text: chunk.text }); return }
  const [first, ...gaps] = mergeRanges([{ start: tail.start, text: tail.text }, ...(tail.gaps ?? []), { start: chunk.at, text: chunk.text }])
  tails.set(chunk.id, gaps.length ? { ...first, gaps: gaps.slice(0, 64) } : first)
}

/**
 * The snapshot with each tail appended where its message's text reaches into it; `snapshot` is null when nothing
 * changed. `settled` names the tails a read of main already holds in full; events this function made (kept in `ours`)
 * never settle one, since they hold the tail itself. Events are never added or moved: the window's
 * incremental reads place events by position (threadDelta.ts), so a message the window has not read yet waits for it.
 */
export function applyTails(snapshot: ThreadSnapshot, tails: LiveTails, ours: WeakSet<ThreadEvent> = new WeakSet()): { snapshot: ThreadSnapshot | null; settled: string[] } {
  const settled: string[] = []
  if (!tails.size) return { snapshot: null, settled }
  let events: ThreadEvent[] | null = null
  const turn = snapshot.turns?.at(-1)
  if (turn && turn.status !== 'running') return { snapshot: null, settled: [...tails.keys()] }
  // A single answer needs no set to skip older rows with the same ID.
  const seen = tails.size === 1 ? undefined : new Set<string>()
  let remaining = tails.size
  for (let index = snapshot.events.length - 1; index >= 0 && remaining; index--) {
    const event = snapshot.events[index]
    if (streamBoundary(snapshot, event)) break
    if (!isStreamMessage(snapshot, event)) continue
    const id = event.id, tail = tails.get(id)
    if (!tail || seen?.has(id)) continue
    seen?.add(id)
    remaining--
    if (event.phase === 'final' || event.textTruncated) { settled.push(id); continue }
    const have = event.text.length
    const part = have < tail.start + tail.text.length ? tail : tail.gaps?.find(range => have < range.start + range.text.length)
    if (!part) { if (!ours.has(event)) settled.push(id); continue }
    if (have < part.start) continue
    // Only a history read can confirm a prefix. Keep disjoint ranges for later frames.
    if (!ours.has(event) && have > part.start) {
      part.text = part.text.slice(have - part.start)
      part.start = have
    }
    events ??= snapshot.events.slice()
    const extended: ThreadEvent = { ...event, text: event.text + part.text.slice(have - part.start) }
    ours.add(extended)
    events[index] = extended
  }
  if (events && tails.size === 1 && events.at(-1) !== snapshot.events.at(-1)) markTailExtension(snapshot.events, events)
  return { snapshot: events ? { ...snapshot, events } : null, settled }
}
