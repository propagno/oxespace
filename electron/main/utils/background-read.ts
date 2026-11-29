/**
 * OXE-516 · A keyed reading for the renderer's background polls (gh status, pull request status, credits).
 *
 * A poll must never make the window wait on a slow source: a reading younger than `freshMs` answers from memory; an
 * older one, up to `staleMs`, still answers at once while one new read runs behind it; only a key with nothing to show
 * waits. Concurrent asks share one read. A read that fails waits `backoffMs` before the next, doubling to
 * `maxBackoffMs`, and the last good reading keeps answering meanwhile.
 *
 *   poll   the mode above (the renderer's timers)
 *   fresh  memory only while fresh, else waits for a read (an agent's explicit ask: never a stale answer)
 *   force  always a new read, shared with one already running ("check now")
 */
export type BackgroundReadMode = 'poll' | 'fresh' | 'force'

export interface BackgroundReadOptions<V> {
  /** How long a reading answers without being read again. */
  freshMs: number | ((value: V) => number)
  /** Up to this age a reading answers at once while a new one is taken. */
  staleMs: number
  /** Whether a reading may answer once it is no longer fresh (default: every reading may). */
  serveStale?: (value: V) => boolean
  backoffMs: number
  maxBackoffMs: number
  now?: () => number
}

interface Entry<V> {
  has: boolean
  value?: V
  at: number
  inFlight?: Promise<V>
  failures: number
  retryAt: number
  error?: unknown
}

export class BackgroundRead<V> {
  private readonly entries = new Map<string, Entry<V>>()

  constructor(private readonly options: BackgroundReadOptions<V>) {}

  private now(): number { return (this.options.now ?? Date.now)() }

  get(key: string, read: () => Promise<V>, mode: BackgroundReadMode = 'poll'): Promise<V> {
    let entry = this.entries.get(key)
    if (!entry) { entry = { has: false, at: 0, failures: 0, retryAt: 0 }; this.entries.set(key, entry) }
    if (mode === 'force') return entry.inFlight ?? this.refresh(key, entry, read)
    const now = this.now()
    if (entry.has) {
      const value = entry.value as V
      const age = now - entry.at
      const fresh = typeof this.options.freshMs === 'function' ? this.options.freshMs(value) : this.options.freshMs
      if (age < fresh) return Promise.resolve(value)
      if (mode === 'poll' && age < this.options.staleMs && (this.options.serveStale?.(value) ?? true)) {
        if (!entry.inFlight && now >= entry.retryAt) this.refresh(key, entry, read).catch(() => undefined)
        return Promise.resolve(value)
      }
    }
    if (entry.inFlight) return entry.inFlight
    // Backing off with nothing to show: the last failure answers, so a hung source is not asked again at every tick.
    if (entry.error !== undefined && now < entry.retryAt) return Promise.reject(entry.error)
    return this.refresh(key, entry, read)
  }

  /** The kept reading and when it was read, if any. Starts nothing. */
  peek(key: string): { value: V; at: number } | undefined {
    const entry = this.entries.get(key)
    return entry?.has ? { value: entry.value as V, at: entry.at } : undefined
  }

  /** Forgets one key (or all): the next ask reads again. A read already running for it answers only its own callers. */
  invalidate(key?: string): void {
    if (key === undefined) this.entries.clear()
    else this.entries.delete(key)
  }

  private refresh(key: string, entry: Entry<V>, read: () => Promise<V>): Promise<V> {
    const promise = Promise.resolve().then(read)
    entry.inFlight = promise
    promise.then(value => {
      if (this.entries.get(key) !== entry) return
      entry.has = true
      entry.value = value
      entry.at = this.now()
      entry.failures = 0
      entry.retryAt = 0
      entry.error = undefined
    }, error => {
      if (this.entries.get(key) !== entry) return
      entry.failures += 1
      entry.error = error
      entry.retryAt = this.now() + Math.min(this.options.maxBackoffMs, this.options.backoffMs * 2 ** (entry.failures - 1))
    }).finally(() => { if (entry.inFlight === promise) entry.inFlight = undefined })
    return promise
  }
}

/**
 * `promise` when it settles within `ms`; otherwise `fallback()` (the promise goes on, and its result is kept by
 * whoever started it). A rejection inside the window rejects.
 */
export function answerWithin<T>(promise: Promise<T>, ms: number, fallback: () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false
    const timer = setTimeout(() => { if (done) return; done = true; resolve(fallback()) }, ms)
    timer.unref?.()
    promise.then(value => { if (done) return; done = true; clearTimeout(timer); resolve(value) },
      error => { if (done) return; done = true; clearTimeout(timer); reject(error) })
  })
}
