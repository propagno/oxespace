/**
 * OXE-549 · The Thread render worker parses answers in bursts (a conversation opening, a scroll). Each burst grows its
 * V8 young generation to ~13 MB that a plain collection keeps, and the worker never gets the idle-time collection a
 * window does: the worker held ~15 MB of renderer private bytes for as long as OxeChat was in use (memory-footprint
 * session, Windows, CI 46311158592: Thread opened 197.7 / 199.8 MB, against 183.6 / 183.4 MB with this, and 179.0 /
 * 180.4 MB with no worker at all). `delayMs` after the last answer, one memory-reducing collection (V8's
 * `gc({ type: 'major', flavor: 'last-resort' })`, the one DevTools' "collect garbage" runs) gives it back. It runs on
 * the worker's thread, never the window's, and only where the app exposed `gc` (electron/main/index.ts, --expose-gc).
 */
export const IDLE_COLLECT_MS = 2_000

export type CollectGarbage = (options?: { type?: 'major' | 'minor'; execution?: 'sync' | 'async'; flavor?: 'regular' | 'last-resort' }) => void

export interface IdleCollector {
  /** An answer was just parsed: the collection waits for `delayMs` with no new one. */
  noteWork: () => void
  dispose: () => void
}

export function createIdleCollector(options: {
  gc: CollectGarbage | undefined
  delayMs?: number
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void
}): IdleCollector {
  const { gc } = options
  const delayMs = options.delayMs ?? IDLE_COLLECT_MS
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer = options.clearTimer ?? ((id: ReturnType<typeof setTimeout>) => clearTimeout(id))
  let timer: ReturnType<typeof setTimeout> | null = null
  const collect = (): void => {
    timer = null
    if (!gc) return
    try { gc({ type: 'major', execution: 'sync', flavor: 'last-resort' }) } catch { try { gc() } catch { /* not collectable here */ } }
  }
  return {
    noteWork: () => {
      if (!gc) return
      if (timer !== null) clearTimer(timer)
      timer = setTimer(collect, delayMs)
    },
    dispose: () => { if (timer !== null) { clearTimer(timer); timer = null } }
  }
}
