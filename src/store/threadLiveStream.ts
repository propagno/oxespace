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

/** Keep disjoint fragments until the gap is filled. Only new text needs another paint. */
export function extendTail(tails: LiveTails, chunk: ThreadStreamChunk): boolean {
  if (!Number.isSafeInteger(chunk.at) || chunk.at < 0 || !chunk.text || chunk.at + chunk.text.length > MESSAGE_LIMIT) return false
  const tail = tails.get(chunk.id)
  if (!tail) { tails.set(chunk.id, { start: chunk.at, text: chunk.text }); return true }
  // Consecutive frames are the common case. No sorted ranges or intermediate
  // arrays are needed, and only the private tail is mutable.
  if (!tail.gaps) {
    const end = tail.start + tail.text.length
    if (chunk.at >= tail.start && chunk.at <= end) {
      if (chunk.at + chunk.text.length <= end) return false
      tail.text += chunk.text.slice(end - chunk.at)
      return true
    }
  } else {
    const covered = (part: TextRange) => chunk.at >= part.start && chunk.at + chunk.text.length <= part.start + part.text.length
    if (covered(tail) || tail.gaps.some(covered)) return false
  }
  const [first, ...gaps] = mergeRanges([{ start: tail.start, text: tail.text }, ...(tail.gaps ?? []), { start: chunk.at, text: chunk.text }])
  tails.set(chunk.id, gaps.length ? { ...first, gaps: gaps.slice(0, 64) } : first)
  return true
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
