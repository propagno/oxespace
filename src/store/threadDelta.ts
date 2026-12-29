import { mergeWindowTurns } from './threadWindowTurns'
import type { ThreadDelta, ThreadSnapshot } from '../../shared/types/thread'

/**
 * Applies an incremental read to a window the renderer already holds. Returns
 * null when the delta does not line up with the window (a gap, an unexpected
 * live count), in which case the caller rereads the full window.
 *
 * The window's tail is the live event table, so live seq `s` sits at
 * `events.length - (live - s)` as long as the window reaches back that far.
 */
export function applyThreadDelta(base: ThreadSnapshot, delta: Extract<ThreadDelta, { ok: true }>): ThreadSnapshot | null {
  const live = base.page?.live
  if (live === undefined || !base.page || !base.sync || base.thread.id !== delta.thread.id ||
      base.sync.epoch !== delta.epoch || !Number.isSafeInteger(delta.revision) ||
      delta.revision < base.sync.revision) return null
  // readSince only emits event edits strictly after the cursor. A repeated
  // revision may refresh metadata, but cannot replace or append live slots.
  if (delta.revision === base.sync.revision && delta.events.length) return null
  let turns = delta.turns
  if (delta.turnsFromRevision !== undefined) {
    if (!base.turns || base.sync?.epoch !== delta.epoch || base.sync.revision !== delta.turnsFromRevision ||
        delta.revision < delta.turnsFromRevision) return null
    if (base.turnWindow) {
      turns = base.turns
      if (delta.turns.length) {
        const byId = new Map(turns.map(turn => [turn.id, turn.sequence]))
        const bySequence = new Map(turns.map(turn => [turn.sequence, turn.id]))
        let previous = 0
        for (const change of delta.turns) {
          if (!Number.isSafeInteger(change.sequence) || change.sequence <= previous ||
            (byId.has(change.id) && byId.get(change.id) !== change.sequence) ||
            (bySequence.has(change.sequence) && bySequence.get(change.sequence) !== change.id)) return null
          previous = change.sequence
          byId.set(change.id, change.sequence)
        }
        turns = mergeWindowTurns(delta.turns, turns)
      }
    } else {
      turns = base.turns
      let previous = 0
      for (const change of delta.turns) {
        const index = change.sequence - 1
        // Older imports can have sparse or reordered sequences. Require an exact
        // identity match for replacement, otherwise ask for a new full window.
        if (!Number.isSafeInteger(index) || change.sequence <= previous || index > turns.length ||
            (index < turns.length ? turns[index].id !== change.id : turns.some(turn => turn.id === change.id))) return null
        if (index === turns.length && index > 0 && turns[index - 1].sequence !== index) return null
        previous = change.sequence
        if (turns === base.turns) turns = base.turns.slice()
        turns[index] = change
      }
    }
  }
  // A metadata-only update or an event outside the visible window must not
  // invalidate the entire timeline. Copy at most once, on the first edit.
  let events = base.events
  const length = events.length
  let next = live
  const seen = delta.events.length <= 1 ? undefined : new Set<number>()
  for (const { seq, event } of delta.events) {
    // Imported events are outside this sequence space. A repeated slot in
    // one response is ambiguous, even for an edit before the live tail.
    if (!Number.isSafeInteger(seq) || seq < 0 || seen?.has(seq)) return null
    seen?.add(seq)
    if (seq < live) {
      const index = length - (live - seq)
      // Older than the window: the renderer never showed it, so there is nothing to patch.
      if (index >= 0 && events[index] !== event) {
        if (events === base.events) events = base.events.slice()
        events[index] = event
      }
    } else {
      if (seq !== next) return null
      if (events === base.events) events = base.events.slice()
      events.push(event)
      next++
    }
  }
  if (next !== delta.live) return null
  return {
    ...base,
    thread: delta.thread,
    events,
    turns,
    deliveries: delta.deliveries,
    pendingRequests: delta.pendingRequests,
    sync: { epoch: delta.epoch, revision: delta.revision },
    page: { ...base.page, total: base.page.total + (delta.live - live), live: delta.live }
  }
}
