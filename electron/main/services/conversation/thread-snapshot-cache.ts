import { lowHeadroom } from '../resource-pressure'
import type { ThreadSnapshot } from '../../../../shared/types/thread'

/** How long an idle conversation stays parsed after its last read. The next read loads it from the database. */
const IDLE_TTL_MS = 30_000

/**
 * Full histories held for main-process work. Conversations with work in flight (`held`) keep theirs; the
 * others are dropped beyond the most recent one and after a short idle time, so a conversation nobody is
 * reading stops costing memory.
 */
export class ThreadSnapshotCache extends Map<string, ThreadSnapshot> {
  private readonly usedAt = new Map<string, number>()
  private sweep: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly held: (id: string) => boolean) { super() }

  /** Marks a conversation as just read and moves it to the most recently used position. */
  touch(id: string): void {
    const snapshot = this.get(id)
    if (!snapshot) return
    super.delete(id); super.set(id, snapshot)
    this.usedAt.set(id, Date.now())
  }

  trim(sweeping = false): void {
    const now = Date.now()
    // touch() orders the map oldest first. Keep only the most recent idle
    // snapshot without copying and reversing all active keys on every trim.
    let idle: string | undefined
    for (const id of this.keys()) {
      if (this.held(id)) continue
      if (now - (this.usedAt.get(id) ?? now) >= IDLE_TTL_MS) { this.delete(id); continue }
      if (idle !== undefined) this.delete(idle)
      idle = id
    }
    // Sample on the sweep only. The hot path can trim on every event.
    if (idle !== undefined && sweeping && lowHeadroom()) {
      this.delete(idle)
      idle = undefined
    }
    if (idle !== undefined && !this.usedAt.has(idle)) this.usedAt.set(idle, now)
    if (this.size && !this.sweep) {
      this.sweep = setTimeout(() => { this.sweep = undefined; this.trim(true) }, IDLE_TTL_MS)
      this.sweep.unref?.()
    }
  }

  override delete(id: string): boolean {
    this.usedAt.delete(id)
    return super.delete(id)
  }

  close(): void {
    clearTimeout(this.sweep); this.sweep = undefined
  }
}
