import type { ThreadEvent, ThreadSnapshot, ThreadStreamChunk } from '../../shared/types/thread'

/**
 * OXE-520: the streamed text main sent ahead of its batched write, per assistant message: `text` starts `start`
 * characters into the message. A read that already holds it all lets it go; a read that holds less is extended by it,
 * so text never moves backwards while main's 80 ms write catches up.
 */
export interface LiveTail { start: number; text: string }
export type LiveTails = Map<string, LiveTail>

/** Adds a chunk to its message's tail: contiguous text extends it, overlap is skipped, a gap starts a new tail. */
export function extendTail(tails: LiveTails, chunk: ThreadStreamChunk): void {
  const tail = tails.get(chunk.id)
  if (!tail) { tails.set(chunk.id, { start: chunk.at, text: chunk.text }); return }
  const end = tail.start + tail.text.length
  if (chunk.at > end || chunk.at < tail.start) { tails.set(chunk.id, { start: chunk.at, text: chunk.text }); return }
  if (chunk.at + chunk.text.length > end) tail.text += chunk.text.slice(end - chunk.at)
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
  // Match the reducer's latest assistant message for each ID. In the common
  // single-answer case there is no need to scan older turns or allocate a Set.
  const matched = tails.size === 1 ? undefined : new Set<string>()
  let remaining = tails.size
  for (let index = snapshot.events.length - 1; index >= 0 && remaining; index--) {
    const event = snapshot.events[index]
    if (event.type !== 'message' || event.role !== 'assistant') continue
    const tail = tails.get(event.id)
    if (!tail || matched?.has(event.id)) continue
    matched?.add(event.id)
    remaining--
    const have = event.text.length, end = tail.start + tail.text.length
    if (have >= end) { if (!ours.has(event)) settled.push(event.id); continue }
    if (have < tail.start) continue
    // What a read of main already holds leaves the tail, which stays as long as main's write is behind.
    if (!ours.has(event) && have > tail.start) { tail.text = tail.text.slice(have - tail.start); tail.start = have }
    events ??= snapshot.events.slice()
    const extended: ThreadEvent = { ...event, text: event.text + tail.text.slice(have - tail.start) }
    ours.add(extended)
    events[index] = extended
  }
  return { snapshot: events ? { ...snapshot, events } : null, settled }
}
