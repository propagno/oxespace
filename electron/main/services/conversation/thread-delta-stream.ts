import type { ThreadEvent, ThreadSnapshot, ThreadStreamChunk } from '../../../../shared/types/thread'
import { MESSAGE_LIMIT } from '../../../../shared/threadExecution'
import { liveTurnKey, mergeRanges, rangeLength, streamMessageIndex, type TextRange } from '../../../../shared/threadStreaming'
import { rustChat, rustChatEnabled } from './rust-chat'

export function streamOwner(snapshot: ThreadSnapshot | undefined): string | undefined {
  return snapshot && liveTurnKey(snapshot)
}

export function streamPosition(snapshot: ThreadSnapshot | undefined, messageId: string, generation?: number): number {
  if (!snapshot || generation !== undefined && generation !== (snapshot.thread.generation ?? 1)) return -1
  if (snapshot.turns?.length && snapshot.turns.at(-1)?.status !== 'running') return -1
  const item = snapshot.events[streamMessageIndex(snapshot, messageId)]
  if (item?.type === 'message') return item.phase === 'final' ? -1 : item.originalLength ?? item.text.length
  return 0
}

function append(chunks: ThreadStreamChunk[], chunk: ThreadStreamChunk): void {
  const last = chunks.at(-1)
  if (last && last.id === chunk.id && last.at + last.text.length === chunk.at) last.text += chunk.text
  else chunks.push(chunk)
}

// Check the exact contiguous runs without joining a second copy of their text.
// Offsets and string lengths are UTF-16 units on the renderer boundary.
function matchesBatch(source: ThreadStreamChunk[], count: number, result: ThreadStreamChunk[]): boolean {
  let next = 0
  for (const row of result) {
    if (!row || typeof row.text !== 'string' || next >= count ||
        row.id !== source[next].id || row.at !== source[next].at) return false
    let length = 0
    do {
      const part = source[next++]
      if (!row.text.startsWith(part.text, length)) return false
      length += part.text.length
    } while (next < count && source[next].id === row.id && source[next].at === row.at + length)
    if (row.text.length !== length) return false
  }
  return next === count
}

/** After the first visible frame, persist one batch per interval. */
export const DELTA_PERSIST_MS = 80
/** The window's live feed of the same deltas: one frame. */
export const DELTA_LIVE_MS = 16

type Delta = Extract<ThreadEvent, { type: 'delta' }>
type Fragment = { text: string; generation?: number; originalLength: number }
const MAX_PENDING_UNITS = 32_768

/**
 * OXE-520: streamed text was painted in ~130 ms steps (an 80 ms batch here, then 100 ms and a read in the window). The
 * history publishes a new row on its first frame, then keeps its 80 ms batch. Each delta goes to the window with the offset at which it lands
 * in the message, so the window can append it at once and later reads never move it backwards.
 */
export class ThreadDeltaStream {
  private readonly gaps = new WeakMap<object, Map<string, TextRange[]>>()

  /** Native byte streams without an offset retain arrival order. Indexed chunks use UTF-16 positions. */
  ordered(owner: object, event: Delta, length: number): Delta | undefined {
    const gaps = this.gaps.get(owner)
    if (length < 0) { gaps?.delete(event.id); return }
    if (event.offset === undefined) return event
    // Contiguous indexed deltas need no range sorting or text slicing.
    if (event.offset === length && !gaps?.has(event.id)) {
      const originalLength = rangeLength(event)
      return originalLength > 0 ? { ...event, originalLength } : undefined
    }
    const part = { start: event.offset, text: event.text, originalLength: event.originalLength }
    const ranges = mergeRanges([...(gaps?.get(event.id) ?? []), part])
    let ready: TextRange | undefined
    while (ranges.length && ranges[0].start <= length) {
      const next = ranges.shift()!
      if (next.start + rangeLength(next) > length) ready = next
    }
    // Bound all unresolved gaps together, including fragments for other IDs.
    if (ranges.length) {
      const pending = gaps ?? new Map<string, TextRange[]>()
      let count = ranges.length, size = ranges.reduce((n, r) => n + r.text.length, 0)
      for (const [id, others] of pending) {
        if (id === event.id) continue
        count += others.length
        for (const other of others) size += other.text.length
      }
      if (count <= 64 && size <= MESSAGE_LIMIT) {
        pending.set(event.id, ranges)
        this.gaps.set(owner, pending)
      }
    } else gaps?.delete(event.id)
    if (!ready) return
    const skip = length - ready.start
    return { ...event, offset: length, text: ready.text.slice(skip), originalLength: rangeLength(ready) - skip }
  }

  private readonly pending = new Map<string, { owner?: string; messages: Map<string, Fragment>; units: number }>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly live = new Map<string, ThreadStreamChunk[]>()
  private readonly native = rustChatEnabled('events')
  private readonly prepared = new WeakMap<ThreadStreamChunk[], { count: number; merged: ThreadStreamChunk[] }>()
  private readonly liveTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private listener?: (threadId: string, chunks: ThreadStreamChunk[], owner?: string) => void
  private readonly lastText = new Map<string, number>()

  /**
   * `persist` writes one batched delta; `persistedLength` is the message's saved length, or -1 when the conversation is
   * not held in memory or the delta belongs to an older generation (then the window waits for its read, as before).
   */
  constructor(private readonly persist: (id: string, event: Delta, generation?: number) => void,
    private readonly persistedLength: (id: string, messageId: string, generation?: number) => number,
    private readonly currentOwner?: (id: string) => string | undefined) {}

  setLive(listener: ((threadId: string, chunks: ThreadStreamChunk[], owner?: string) => void) | undefined): void { this.listener = listener }
  has(id: string): boolean { return this.pending.has(id) }
  /** OXE-577: ms since the conversation's last streamed text, for the runtime log of a turn's end; undefined without any. */
  sinceText(id: string): number | undefined { const at = this.lastText.get(id); return at === undefined ? undefined : Date.now() - at }

  push(id: string, event: Delta, generation?: number): void {
    const owner = this.currentOwner?.(id)
    const previousBatch = this.pending.get(id)
    // A new owner cannot inherit an old timer, persistence prefix or Rust batch.
    if (previousBatch && previousBatch.owner !== owner) this.discard(id)
    let batch = this.pending.get(id)
    if (!batch) {
      batch = { owner, messages: new Map(), units: 0 }
      this.pending.set(id, batch)
    }
    let previous = batch.messages.get(event.id)
    this.lastText.set(id, Date.now())
    if (this.listener && event.text) {
      const saved = this.persistedLength(id, event.id, generation ?? previous?.generation)
      const at = saved < 0 ? -1 : saved + (previous?.originalLength ?? 0)
      if (at >= 0 && at + event.text.length <= MESSAGE_LIMIT) this.queueLive(id, { id: event.id, at, text: event.text })
    }
    if (!previous) {
      previous = { text: '', originalLength: 0 }
      batch.messages.set(event.id, previous)
    }
    // Never append across a clipped gap. Charge the whole thread for its pending
    // UTF-16 units so interleaved messages cannot each consume the full budget.
    const units = Math.max(event.text.length, event.originalLength ?? 0)
    if (previous.originalLength === previous.text.length) previous.text = (previous.text + event.text).slice(0, MESSAGE_LIMIT)
    previous.originalLength += units
    previous.generation = generation ?? previous.generation
    batch.units += units
    if (batch.units >= MAX_PENDING_UNITS || batch.messages.size >= 128) { this.flush(id); return }
    if (!this.timers.has(id)) this.timers.set(id, setTimeout(() => this.flush(id), DELTA_PERSIST_MS))
  }

  /** Writes what is batched; the live tail goes first, so the window never reads text it has not been sent. */
  flush(id: string): void {
    this.sendLive(id)
    const buffer = this.pending.get(id)
    if (!buffer) return
    this.pending.delete(id)
    clearTimeout(this.timers.get(id)); this.timers.delete(id)
    if (buffer.owner !== this.currentOwner?.(id)) return
    for (const [messageId, delta] of buffer.messages) this.persist(id, { type: 'delta', id: messageId, text: delta.text, ...(delta.originalLength > delta.text.length ? { originalLength: delta.originalLength } : {}) }, delta.generation)
  }

  flushAll(): void { for (const id of new Set([...this.pending.keys(), ...this.live.keys()])) this.flush(id) }

  /** The conversation is gone: nothing batched for it is written or sent. */
  discard(id: string): void {
    clearTimeout(this.timers.get(id)); this.timers.delete(id); this.pending.delete(id); this.lastText.delete(id)
    clearTimeout(this.liveTimers.get(id)); this.liveTimers.delete(id); this.live.delete(id)
  }

  private queueLive(id: string, chunk: ThreadStreamChunk): void {
    const chunks = this.live.get(id) ?? []
    if (!this.native) append(chunks, chunk)
    else {
      chunks.push(chunk)
      // One speculative batch per burst. The frame timer never awaits the daemon.
      if (chunks.length === 32) queueMicrotask(() => {
        if (this.live.get(id) !== chunks || chunks.length > 4096) return
        // Interleaved IDs without adjacent ranges cannot shrink on the daemon.
        if (!chunks.some((part, i) => i > 0 && part.id === chunks[i - 1].id
          && part.at === chunks[i - 1].at + chunks[i - 1].text.length)) return
        const count = chunks.length
        void rustChat<ThreadStreamChunk[]>('events', chunks.slice()).then(merged => {
          if (this.live.get(id) !== chunks || !Array.isArray(merged) || !merged.length || merged.length > count) return
          if (matchesBatch(chunks, count, merged)) {
            this.prepared.set(chunks, { count, merged: merged.map(({ id, at, text }) => ({ id, at, text })) })
          }
        }).catch(() => { /* An unavailable batch leaves the local fragments intact. */ })
      })
    }
    this.live.set(id, chunks)
    if (!this.liveTimers.has(id)) this.liveTimers.set(id, setTimeout(() => {
      // The renderer can append only to a row with a known sequence number.
      // Make the first frame readable immediately, then resume 80 ms batches.
      if (chunks.some(part => part.at === 0)) this.flush(id)
      else this.sendLive(id)
    }, DELTA_LIVE_MS))
  }

  private sendLive(id: string): void {
    clearTimeout(this.liveTimers.get(id)); this.liveTimers.delete(id)
    const pending = this.live.get(id)
    this.live.delete(id)
    if (!pending?.length) return
    const owner = this.pending.get(id)?.owner
    if (owner !== this.currentOwner?.(id)) return
    let chunks = pending
    if (this.native) {
      const ready = this.prepared.get(pending)
      chunks = ready?.merged ?? []
      for (let i = ready?.count ?? 0; i < pending.length; i++) append(chunks, pending[i])
    }
    try { this.listener?.(id, chunks, owner) } catch { /* A window that went away misses one frame; its next read catches up. */ }
  }
}
