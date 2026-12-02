import type { HeldGrid } from './heldGrid'

/**
 * OXE-451 · Trailing debounce window before forwarding a settled layout resize
 * to ConPTY/node-pty. Separates immediate local `fitAddon.fit()` sizing from
 * IPC `pty.resize()` so sidebar/panel/split reflows emit at most 1 clean redraw.
 */
export const PTY_RESIZE_DEBOUNCE_MS = 100

/**
 * Minimum sane PTY dimensions. Layout transitions (e.g. split flex shrink or
 * drawer open) can transiently measure narrow strips (< 20 cols) that squash
 * Ink/TUI frames into 1-word-per-line output if forwarded to the PTY.
 */
export const MIN_VALID_PTY_COLS = 20
export const MIN_VALID_PTY_ROWS = 4

/**
 * OXE-540 · How long a grid under the minimums must stay the pane's size before it is a real size, not a layout
 * transient: 8 panes in a 1024 px window are 19 columns wide, and a pane restored from maximized never told its program
 * so (the program kept drawing for 93 columns). Longer than the debounce, so a transient strip still never reaches it.
 */
export const PTY_NARROW_SETTLE_MS = 300

/**
 * ConPTY reflow cooldown between consecutive column-changing PTY emissions.
 * Rapid split-pane + side-panel toggles or maximize/restore transitions can settle
 * across multiple layout passes; coalescing follow-up column changes within this
 * window avoids mid-line wrap fragments in PowerShell/ConPTY prompts while keeping
 * lone resizes responsive at `PTY_RESIZE_DEBOUNCE_MS`.
 */
export const PTY_COLS_COOLDOWN_MS = 180

export type PtyResizeReportOutcome = 'ignored' | 'immediate' | 'debounced' | 'unchanged'

export interface PtyResizeDebouncerOptions {
  delayMs?: number
  minCols?: number
  minRows?: number
  onEmit: (cols: number, rows: number) => void
  /** OXE-540 · Quiet time after which a grid under the minimums is sent anyway; 0 never sends one. */
  narrowSettleMs?: number
  /** Minimum interval (ms) between consecutive non-initial column-changing PTY emits; 0 disables. */
  colsCooldownMs?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void
}

export interface PtyResizeDebouncer {
  report(cols: number, rows: number): PtyResizeReportOutcome
  cancel(): void
  flush(): void
  lastEmitted(): HeldGrid | null
  hasPending(): boolean
  isInColsCooldown?(): boolean
  dispose(): void
}

export function isValidPtyGrid(
  cols: number,
  rows: number,
  minCols = MIN_VALID_PTY_COLS,
  minRows = MIN_VALID_PTY_ROWS
): boolean {
  return (
    Number.isFinite(cols) &&
    Number.isFinite(rows) &&
    cols >= minCols &&
    rows >= minRows
  )
}

export function syncNotifiedGrid(notified: HeldGrid, debouncer: PtyResizeDebouncer): void {
  const emitted = debouncer.lastEmitted()
  notified.cols = emitted?.cols ?? 0
  notified.rows = emitted?.rows ?? 0
}

export function createPtyResizeDebouncer(options: PtyResizeDebouncerOptions): PtyResizeDebouncer {
  const delayMs = options.delayMs ?? PTY_RESIZE_DEBOUNCE_MS
  const minCols = options.minCols ?? MIN_VALID_PTY_COLS
  const minRows = options.minRows ?? MIN_VALID_PTY_ROWS
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer = options.clearTimer ?? ((id: ReturnType<typeof setTimeout>) => clearTimeout(id))

  const narrowSettleMs = Math.max(0, options.narrowSettleMs ?? PTY_NARROW_SETTLE_MS)
  const colsCooldownMs = Math.max(0, options.colsCooldownMs ?? PTY_COLS_COOLDOWN_MS)
  const now = options.now ?? (() => Date.now())

  let emitted: HeldGrid | null = null
  let pending: HeldGrid | null = null
  let narrowPending: HeldGrid | null = null
  let lastColsResizeEmitAt = Number.NEGATIVE_INFINITY
  let timer: ReturnType<typeof setTimeout> | null = null
  let narrowTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  const clearPendingTimer = (): void => {
    if (timer !== null) {
      clearTimer(timer)
      timer = null
    }
  }

  const clearNarrowTimer = (): void => {
    if (narrowTimer !== null) {
      clearTimer(narrowTimer)
      narrowTimer = null
    }
    narrowPending = null
  }

  const emitGrid = (next: HeldGrid): void => {
    if (emitted && next.cols === emitted.cols && next.rows === emitted.rows) return
    const prev = emitted
    emitted = next
    if (prev !== null && prev.cols !== next.cols) {
      lastColsResizeEmitAt = now()
    }
    options.onEmit(next.cols, next.rows)
  }

  // A grid under the minimums that is still the latest report after `narrowSettleMs` is the pane's real size.
  const settleNarrow = (cols: number, rows: number): void => {
    clearPendingTimer()
    pending = null
    if (disposed || narrowSettleMs === 0 || !Number.isFinite(cols) || !Number.isFinite(rows) || cols < 1 || rows < 1) {
      clearNarrowTimer()
      return
    }
    if (emitted && emitted.cols === cols && emitted.rows === rows) {
      clearNarrowTimer()
      return
    }
    // Keep the running settle timer alive when the same narrow geometry is reported again.
    if (narrowTimer !== null && narrowPending && narrowPending.cols === cols && narrowPending.rows === rows) {
      return
    }
    clearNarrowTimer()
    narrowPending = { cols, rows }
    narrowTimer = setTimer(() => {
      narrowTimer = null
      narrowPending = null
      if (disposed) return
      emitGrid({ cols, rows })
    }, narrowSettleMs)
  }

  const flush = (): void => {
    clearPendingTimer()
    clearNarrowTimer()
    if (disposed || !pending) return
    const next = pending
    pending = null
    emitGrid(next)
  }

  const cancel = (): void => {
    clearPendingTimer()
    clearNarrowTimer()
    pending = null
  }

  const isInColsCooldown = (): boolean =>
    colsCooldownMs > 0 && now() - lastColsResizeEmitAt < colsCooldownMs

  const report = (cols: number, rows: number): PtyResizeReportOutcome => {
    if (disposed) return 'ignored'
    if (!isValidPtyGrid(cols, rows, minCols, minRows)) {
      settleNarrow(cols, rows)
      return 'ignored'
    }
    clearNarrowTimer()

    // First valid mount reports immediately so PTY startup gets real geometry right away.
    if (emitted === null) {
      cancel()
      emitGrid({ cols, rows })
      return 'immediate'
    }

    // Flicker back to the last emitted grid cancels any pending resize (0 redundant IPC).
    if (cols === emitted.cols && rows === emitted.rows) {
      cancel()
      return 'unchanged'
    }

    pending = { cols, rows }
    clearPendingTimer()
    let waitMs = delayMs
    if (cols !== emitted.cols && colsCooldownMs > 0) {
      const elapsed = now() - lastColsResizeEmitAt
      if (elapsed < colsCooldownMs) {
        waitMs = Math.max(delayMs, colsCooldownMs - elapsed)
      }
    }
    timer = setTimer(flush, waitMs)
    return 'debounced'
  }

  const dispose = (): void => {
    disposed = true
    cancel()
  }

  return {
    report,
    cancel,
    flush,
    lastEmitted: () => (emitted ? { ...emitted } : null),
    hasPending: () => pending !== null,
    isInColsCooldown,
    dispose
  }
}
