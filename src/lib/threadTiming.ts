type RenderPhase = 'split' | 'parse' | 'queue' | 'worker' | 'tree'
type Metric = 'open' | 'interactive' | 'ipc' | 'commit' | 'frame' | 'first' | RenderPhase
type Sample = { at: number; length: number; first: boolean }
type Track = { owner: string; messages: Map<string, Sample>; first?: string }

// Only the live windows feed this observer. IDs are local lookup keys and
// never reach the journal. No message bodies, snapshots or DOM nodes are held.
export class ThreadTiming {
  private opening?: { id: string; at: number }
  beginOpen(id: string): void { this.opening = { id, at: performance.now() } }
  mounted(id: string): void {
    const opening = this.opening
    if (opening?.id !== id || typeof requestAnimationFrame === 'undefined') return
    this.opening = undefined
    const elapsed = performance.now() - opening.at
    if (elapsed > 30000) return
    this.add('open', elapsed)
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!this.opening && document.visibilityState === 'visible') this.add('interactive', performance.now() - opening.at)
    }))
  }
  private tracks = new Map<string, Track>()
  private readonly work = { subscriptions: 0, suspensions: 0, resumedTargets: 0, liveBatches: 0, paints: 0, rowMeasures: 0, stablePasses: 0 }
  count(kind: keyof ThreadTiming['work'], by = 1): void { this.work[kind] += by }
  workCounts(): Readonly<typeof this.work> { return { ...this.work } }
  private readonly commits = { user: 0, assistant: 0 }

  /** Local profiling counters only. No identifiers or message data. */
  rowCommitted(role: 'user' | 'assistant'): void { this.commits[role]++ }
  rowCommits(): Readonly<typeof this.commits> { return { ...this.commits } }

  constructor(private readonly add: (name: Metric, ms: number) => void) {}

  // Worker time includes scheduling and both structured clones. These are
  // aggregate local durations, never text, message IDs or provider timings.
  measure<T>(phase: RenderPhase, fn: () => T): T {
    const start = performance.now()
    const result = fn()
    this.elapsed(phase, start)
    return result
  }

  elapsed(phase: RenderPhase, start: number): void {
    this.add(phase, performance.now() - start)
  }

  receive(id: string, owner: string, message: string, offset: number, length: number, sent?: number): void {
    let track = this.tracks.get(id)
    if (track?.owner !== owner) {
      if (!track && this.tracks.size >= 2) this.tracks.delete(this.tracks.keys().next().value!)
      track = { owner, messages: new Map() }
      this.tracks.set(id, track)
    }
    const at = performance.now()
    if (sent !== undefined) {
      const delay = performance.timeOrigin + at - sent
      if (delay >= 0 && delay < 60_000) this.add('ipc', delay)
    }
    if (track.messages.has(message) || track.messages.size >= 32) return
    const first = track.first === undefined && offset === 0
    track.first ??= message
    track.messages.set(message, { at, length: offset + length, first })
  }

  pending(id: string, message: string): boolean {
    return this.tracks.get(id)?.messages.has(message) ?? false
  }

  commit(id: string, owner: string, message: string, length: number, frame: (run: () => void) => void): void {
    const track = this.tracks.get(id)
    const sample = track?.messages.get(message)
    if (!track || track.owner !== owner || !sample || length < sample.length) return
    track.messages.delete(message)
    const ms = performance.now() - sample.at
    this.add('commit', ms)
    if (sample.first) this.add('first', ms)
    // rAF is the next frame opportunity, not a measurement of physical display time.
    frame(() => {
      if (track === this.tracks.get(id) && document.visibilityState === 'visible') {
        this.add('frame', performance.now() - sample.at)
      }
    })
  }

  clear(): void { this.opening = undefined; this.tracks.clear() }
}

export let threadTiming: ThreadTiming | undefined
export function observeThreadTiming(add: (key: string, ms: number) => void): () => void {
  threadTiming = new ThreadTiming((name, ms) => add('stream:' + name, ms))
  return () => { threadTiming?.clear(); threadTiming = undefined }
}
