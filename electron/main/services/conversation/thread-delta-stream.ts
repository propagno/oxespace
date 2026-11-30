import type { ThreadEvent, ThreadStreamChunk } from '../../../../shared/types/thread'

/** Deltas reach the history, and the window's reads, in one write per this many ms (as before OXE-520). */
export const DELTA_PERSIST_MS = 80
/** The window's live feed of the same deltas: one frame. */
export const DELTA_LIVE_MS = 16
/** The reducer keeps a message's first 256 KiB; nothing past it is streamed live. */
const MAX_MESSAGE_TEXT = 256 * 1024

type Delta = Extract<ThreadEvent, { type: 'delta' }>

/**
 * OXE-520: streamed text was painted in ~130 ms steps (an 80 ms batch here, then 100 ms and a read in the window). The
 * history keeps its 80 ms batch; each delta also goes to the window within a frame, with the offset at which it lands
 * in the message, so the window can append it at once and later reads never move it backwards.
 */
export class ThreadDeltaStream {
  private readonly pending = new Map<string, Map<string, { text: string; generation?: number }>>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly live = new Map<string, ThreadStreamChunk[]>()
  private readonly liveTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private listener?: (threadId: string, chunks: ThreadStreamChunk[]) => void
  private readonly lastText = new Map<string, number>()

  /**
   * `persist` writes one batched delta; `persistedLength` is the message's saved length, or -1 when the conversation is
   * not held in memory or the delta belongs to an older generation (then the window waits for its read, as before).
   */
  constructor(private readonly persist: (id: string, event: Delta, generation?: number) => void,
    private readonly persistedLength: (id: string, messageId: string, generation?: number) => number) {}

  setLive(listener: ((threadId: string, chunks: ThreadStreamChunk[]) => void) | undefined): void { this.listener = listener }
  has(id: string): boolean { return this.pending.has(id) }
  /** OXE-577: ms since the conversation's last streamed text, for the runtime log of a turn's end; undefined without any. */
  sinceText(id: string): number | undefined { const at = this.lastText.get(id); return at === undefined ? undefined : Date.now() - at }

  push(id: string, event: Delta, generation?: number): void {
    const buffer = this.pending.get(id) ?? new Map<string, { text: string; generation?: number }>()
    const previous = buffer.get(event.id)
    this.lastText.set(id, Date.now())
    if (this.listener && event.text) {
      const saved = this.persistedLength(id, event.id, generation ?? previous?.generation)
      const at = saved < 0 ? -1 : saved + (previous?.text.length ?? 0)
      if (at >= 0 && at + event.text.length <= MAX_MESSAGE_TEXT) this.queueLive(id, { id: event.id, at, text: event.text })
    }
    buffer.set(event.id, { text: ((previous?.text ?? '') + event.text).slice(0, MAX_MESSAGE_TEXT), generation: generation ?? previous?.generation })
    this.pending.set(id, buffer)
    if (!this.timers.has(id)) this.timers.set(id, setTimeout(() => this.flush(id), DELTA_PERSIST_MS))
  }

  /** Writes what is batched; the live tail goes first, so the window never reads text it has not been sent. */
  flush(id: string): void {
    this.sendLive(id)
    const buffer = this.pending.get(id)
    if (!buffer) return
    this.pending.delete(id)
    clearTimeout(this.timers.get(id)); this.timers.delete(id)
    for (const [messageId, delta] of buffer) this.persist(id, { type: 'delta', id: messageId, text: delta.text }, delta.generation)
  }

  flushAll(): void { for (const id of new Set([...this.pending.keys(), ...this.live.keys()])) this.flush(id) }

  /** The conversation is gone: nothing batched for it is written or sent. */
  discard(id: string): void {
    clearTimeout(this.timers.get(id)); this.timers.delete(id); this.pending.delete(id); this.lastText.delete(id)
    clearTimeout(this.liveTimers.get(id)); this.liveTimers.delete(id); this.live.delete(id)
  }

  private queueLive(id: string, chunk: ThreadStreamChunk): void {
    const chunks = this.live.get(id) ?? []
    const last = chunks.at(-1)
    if (last && last.id === chunk.id && last.at + last.text.length === chunk.at) last.text += chunk.text
    else chunks.push(chunk)
    this.live.set(id, chunks)
    if (!this.liveTimers.has(id)) this.liveTimers.set(id, setTimeout(() => this.sendLive(id), DELTA_LIVE_MS))
  }

  private sendLive(id: string): void {
    clearTimeout(this.liveTimers.get(id)); this.liveTimers.delete(id)
    const chunks = this.live.get(id)
    this.live.delete(id)
    if (!chunks?.length) return
    try { this.listener?.(id, chunks) } catch { /* A window that went away misses one frame; its next read catches up. */ }
  }
}
