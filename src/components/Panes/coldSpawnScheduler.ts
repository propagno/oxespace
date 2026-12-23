/**
 * OXE-513 · Cold-spawn scheduler for terminal shells.
 *
 * A workspace starts its shells the first time it is shown, so walking through several new workspaces used to start a
 * dozen PowerShells at once; on a 4-vCPU Windows machine the active pane then waited for CPU and its echo reached
 * ~1 s. Requests spanning workspaces use the normal and background limits. Visible panes get the next
 * available slot before hidden panes. The others wait until
 * one has settled: it printed text (its prompt; ConPTY's opening escape sequences do not count), then went quiet, or
 * `maxHoldMs` passed.
 *
 * - The active workspace can burst past the normal queue when only its own shells are settling.
 *   On Windows keep that burst bounded even during a single large workspace launch.
 * - A free slot goes to the best rank (0 focused pane, 1 visible, 2 active workspace but hidden, 3 hidden workspace),
 *   then to the oldest request. Ranks are read when a slot frees or `pump()` runs, so a pane that becomes visible
 *   jumps the queue.
 * - Only first spawns go through here; a restart the person asked for does not (see TerminalPane).
 */
import { isTerminalHostHidden } from '../Terminal/terminalVisibility'

export const COLD_SPAWN_CONCURRENCY = 2
/** Shells of hidden workspaces (rank 3) start only while fewer than this are coming up. */
export const COLD_SPAWN_BACKGROUND_CONCURRENCY = 1
/** A started shell holds its slot at least this long, and until it has been quiet for `quietMs` after its output. */
export const COLD_SPAWN_MIN_HOLD_MS = 800
export const COLD_SPAWN_QUIET_MS = 1_000
/** Ceiling: a shell that never prints (or prints forever) frees its slot after this. */
export const COLD_SPAWN_MAX_HOLD_MS = 5_000

export const WINDOWS_COLD_SPAWN = { activeConcurrency: 4, backgroundConcurrency: 2, quietMs: 350 } as const

export type ColdSpawnRank = 0 | 1 | 2 | 3

export interface ColdSpawnRequest<T> {
  paneId: string
  workspaceId: string
  /** Read at each scheduling decision (focus and visibility change while a request waits). */
  rank: () => ColdSpawnRank
  /** Whether the pane's workspace is the active one, read at each decision. */
  inActiveWorkspace: () => boolean
  /** The spawn itself (terminal.start). */
  run: () => Promise<T>
}

export interface ColdSpawnTicket<T> {
  /** Resolves with run()'s value, or `{ cancelled: true }` when the request left the queue unstarted. */
  done: Promise<{ cancelled: false; value: T } | { cancelled: true }>
  /** The pane went away: leave the queue, or free the slot when already started. */
  cancel: () => void
}

export interface ColdSpawnSchedulerOptions {
  concurrency?: number
  backgroundConcurrency?: number
  activeConcurrency?: number
  minHoldMs?: number
  quietMs?: number
  maxHoldMs?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (id: unknown) => void
  /**
   * Output of a pane, so a started shell can be seen settling: its data, or undefined when only activity is known
   * (a detached session). Returns the unsubscribe.
   */
  subscribeOutput?: (paneId: string, onOutput: (data?: string) => void) => () => void
}

export interface ColdSpawnScheduler {
  schedule<T>(request: ColdSpawnRequest<T>): ColdSpawnTicket<T>
  /** Re-reads ranks and starts whatever may start now (e.g. after a workspace switch). */
  pump(): void
  pendingCount(): number
  settlingCount(): number
}

interface Entry {
  seq: number
  request: ColdSpawnRequest<unknown>
  resolve: (outcome: { cancelled: false; value: unknown } | { cancelled: true }) => void
  reject: (error: unknown) => void
}

interface Settling {
  paneId: string
  workspaceId: string
  release: () => void
}

export function createColdSpawnScheduler(options: ColdSpawnSchedulerOptions = {}): ColdSpawnScheduler {
  const concurrency = Math.max(1, options.concurrency ?? COLD_SPAWN_CONCURRENCY)
  const backgroundConcurrency = Math.max(1, Math.min(concurrency, options.backgroundConcurrency ?? COLD_SPAWN_BACKGROUND_CONCURRENCY))
  const activeConcurrency = Math.max(concurrency, options.activeConcurrency ?? Infinity)
  const minHoldMs = options.minHoldMs ?? COLD_SPAWN_MIN_HOLD_MS
  const quietMs = options.quietMs ?? COLD_SPAWN_QUIET_MS
  const maxHoldMs = options.maxHoldMs ?? COLD_SPAWN_MAX_HOLD_MS
  const now = options.now ?? (() => Date.now())
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer = options.clearTimer ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>))
  const subscribeOutput = options.subscribeOutput ?? (() => () => undefined)

  const pending: Entry[] = []
  const settling = new Set<Settling>()
  /** Started entries' slot release, for cancel(). */
  const cancels = new Map<Entry, () => void>()
  let nextSeq = 0

  const mayStart = (entry: Entry, rank: number): boolean => {
    if (settling.size < (rank >= 3 ? backgroundConcurrency : concurrency)) return true
    if (settling.size >= activeConcurrency || !entry.request.inActiveWorkspace()) return false
    for (const s of settling) if (s.workspaceId !== entry.request.workspaceId) return false
    return true
  }

  const start = (entry: Entry): void => {
    const { request } = entry
    const startedAt = now()
    let released = false
    let quietTimer: unknown = null
    let maxTimer: unknown = null
    let unsubscribe: () => void = () => undefined
    const slot: Settling = {
      paneId: request.paneId,
      workspaceId: request.workspaceId,
      release: () => {
        if (released) return
        released = true
        if (quietTimer !== null) clearTimer(quietTimer)
        if (maxTimer !== null) clearTimer(maxTimer)
        unsubscribe()
        settling.delete(slot)
        cancels.delete(entry)
        pump()
      }
    }
    settling.add(slot)
    const armQuiet = (data?: string): void => {
      if (released || (data !== undefined && !hasText(data))) return
      if (quietTimer !== null) clearTimer(quietTimer)
      const at = Math.max(now() + quietMs, startedAt + minHoldMs)
      quietTimer = setTimer(slot.release, at - now())
    }
    maxTimer = setTimer(slot.release, maxHoldMs)
    try { unsubscribe = subscribeOutput(request.paneId, armQuiet) } catch { unsubscribe = () => undefined }
    cancels.set(entry, slot.release)
    let promise: Promise<unknown>
    try { promise = request.run() } catch (error) { promise = Promise.reject(error) }
    promise.then(
      value => entry.resolve({ cancelled: false, value }),
      error => { slot.release(); entry.reject(error) }
    )
  }

  function pump(): void {
    if (pending.length === 0) return
    const ordered = pending
      .map(entry => ({ entry, rank: safeRank(entry) }))
      .sort((a, b) => a.rank - b.rank || a.entry.seq - b.entry.seq)
    for (const { entry, rank } of ordered) {
      if (!mayStart(entry, rank)) continue
      pending.splice(pending.indexOf(entry), 1)
      start(entry)
    }
  }

  const safeRank = (entry: Entry): number => {
    try { return entry.request.rank() } catch { return 3 }
  }

  return {
    schedule<T>(request: ColdSpawnRequest<T>): ColdSpawnTicket<T> {
      let entry!: Entry
      const done = new Promise<{ cancelled: false; value: T } | { cancelled: true }>((resolve, reject) => {
        entry = { seq: nextSeq++, request: request as ColdSpawnRequest<unknown>, resolve: resolve as Entry['resolve'], reject }
      })
      pending.push(entry)
      pump()
      return {
        done,
        cancel: () => {
          const at = pending.indexOf(entry)
          if (at >= 0) {
            pending.splice(at, 1)
            entry.resolve({ cancelled: true })
            return
          }
          cancels.get(entry)?.()
        }
      }
    },
    pump,
    pendingCount: () => pending.length,
    settlingCount: () => settling.size
  }
}

/** Whether output holds text, not only escape sequences (ConPTY's opening clear, cursor and mode switches). */
export function hasText(data: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /\S/.test(data.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-_]|[\x00-\x1f\x7f]/g, ''))
}

/** A pane's rank from its element: focused, visible, in the active workspace but hidden, or in a hidden workspace. */
export function coldSpawnRank(element: HTMLElement | null, inActiveWorkspace: boolean): ColdSpawnRank {
  const visible = element !== null && element.isConnected && !isTerminalHostHidden(element)
  if (visible && typeof document !== 'undefined' && element.contains(document.activeElement)) return 0
  if (visible) return 1
  return inActiveWorkspace ? 2 : 3
}

let shared: ColdSpawnScheduler | null = null

/** The app's scheduler: shell output and activity mark a shell settling; a workspace switch re-reads the queue. */
export function sharedColdSpawnScheduler(): ColdSpawnScheduler {
  if (shared) return shared
  // Swapping workspaces during a 12-pane launch moves most of the queue
  // to the background. Let those panes progress in pairs, with the focused
  // pane still first in line. Keep the existing minimum and maximum holds.
  const windows = window.oxe?.app?.platform === 'win32'
  const scheduler = createColdSpawnScheduler({
    ...(windows ? WINDOWS_COLD_SPAWN : {}),
    subscribeOutput: (paneId, onOutput) => {
      const terminal = window.oxe?.terminal
      const offData = terminal?.onData?.(paneId, event => onOutput(event.data))
      const offActivity = terminal?.onActivity?.(paneId, () => onOutput())
      return () => { offData?.(); offActivity?.() }
    }
  })
  window.addEventListener('oxe:workspace-activated', () => scheduler.pump())
  shared = scheduler
  return scheduler
}
