import { batchKind } from '../../../shared/batch-command'
import type { BackgroundJob } from '../../../shared/types/background'
import { lowHeadroom } from './resource-pressure'

// Scheduling hint only. Never infer permission from the command. Do not hold
// interactive shells, dev servers, watchers, or compound commands behind builds.
export function isBatchBuild(command: string): boolean {
  return batchKind(command) !== undefined
}

interface Entry {
  id: string
  workspaceId: string
  launch: () => void
  expire: () => void
  fits?: () => boolean
  waiting?: (reason: NonNullable<BackgroundJob['queueReason']>) => void
  deadline: number
}

/** One reservation until child close, including the time spent stopping its tree.
 * Waiters are in memory only. Rotate workspaces after each dispatch, FIFO within one. */
export class BackgroundBuildQueue {
  private readonly waiting = new Map<string, Entry[]>()
  private timer?: ReturnType<typeof setTimeout>
  private active?: string
  private lastWorkspace?: string
  private healthy?: string

  constructor(private readonly pressure: () => boolean = lowHeadroom) {}

  checkCapacity(): void {
    let size = 0
    for (const jobs of this.waiting.values()) size += jobs.length
    if (size >= 32) throw new Error('Background build queue is full.')
  }

  enqueue(entry: Omit<Entry, 'deadline'>): void {
    this.checkCapacity()
    const jobs = this.waiting.get(entry.workspaceId) ?? []
    jobs.push({ ...entry, deadline: Date.now() + 10 * 60_000 })
    this.waiting.set(entry.workspaceId, jobs)
    this.schedule()
  }

  cancel(id: string): void {
    for (const [key, jobs] of this.waiting) {
      const index = jobs.findIndex(job => job.id === id)
      if (index < 0) continue
      jobs.splice(index, 1)
      if (!jobs.length) this.waiting.delete(key)
      if (!this.waiting.size) {
        clearTimeout(this.timer)
        this.timer = undefined
        this.healthy = undefined
      }
      return
    }
  }

  release(id: string): void {
    if (this.active !== id) return
    this.active = undefined
    clearTimeout(this.timer)
    this.timer = undefined
    this.schedule()
  }

  private schedule(): void {
    if (this.timer || !this.waiting.size) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      try { this.tick() } finally { this.schedule() }
    }, this.active ? 1000 : 250)
    this.timer.unref()
  }

  private tick(): void {
    const now = Date.now()
    for (const [key, jobs] of this.waiting) {
      while (jobs.length && jobs[0].deadline <= now) jobs.shift()!.expire()
      if (!jobs.length) this.waiting.delete(key)
    }
    if (!this.waiting.size || this.active || this.pressure()) {
      this.healthy = undefined
      for (const jobs of this.waiting.values()) {
        for (const job of jobs) job.waiting?.(this.active ? 'busy' : 'memory')
      }
      return
    }
    const previous = this.lastWorkspace && this.waiting.get(this.lastWorkspace)
    if (previous && this.lastWorkspace) {
      this.waiting.delete(this.lastWorkspace)
      this.waiting.set(this.lastWorkspace, previous)
    }
    // A large request must not block a different workspace with enough headroom.
    // Require two consecutive healthy checks for the very same head of line.
    let next: Entry | undefined
    for (const jobs of this.waiting.values()) {
      const first = jobs[0]
      const fits = first.fits?.() ?? true
      first.waiting?.(!fits ? 'memory' : next ? 'busy' : 'checking')
      if (!next && fits) next = first
      for (let i = 1; i < jobs.length; i++) jobs[i].waiting?.('busy')
    }
    if (!next || this.healthy !== next.id) {
      this.healthy = next?.id
      return
    }
    this.healthy = undefined
    const jobs = this.waiting.get(next.workspaceId)!
    jobs.shift()
    if (!jobs.length) this.waiting.delete(next.workspaceId)
    this.lastWorkspace = next.workspaceId
    this.active = next.id
    next.launch()
  }
}
