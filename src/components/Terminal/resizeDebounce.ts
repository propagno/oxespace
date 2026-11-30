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

export type PtyResizeReportOutcome = 'ignored' | 'immediate' | 'debounced' | 'unchanged'

export interface PtyResizeDebouncerOptions {
  delayMs?: number
  minCols?: number
  minRows?: number
  onEmit: (cols: number, rows: number) => void
  /** OXE-540 · Quiet time after which a grid under the minimums is sent anyway; 0 never sends one. */
  narrowSettleMs?: number
  /**
   * OXE-582 · False while the pane is off screen (its workspace hidden behind OxeChat, say): a grid under the minimums
   * measured then is the host collapsing, not the pane's size, and is never sent. Sent, the program redrew at that size
   * about 300 ms after every switch away from OxeCode, while OxeChat opened (/resume, Linux: 64 → 91 ms in the bisect).
   */
  canSettleNarrow?: () => boolean
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void
}

export interface PtyResizeDebouncer {
  report(cols: number, rows: number): PtyResizeReportOutcome
  cancel(): void
  flush(): void
  lastEmitted(): HeldGrid | null
  hasPending(): boolean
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

  let emitted: HeldGrid | null = null
  let pending: HeldGrid | null = null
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
  }

  // A grid under the minimums that is still the latest report after `narrowSettleMs` is the pane's real size.
  const settleNarrow = (cols: number, rows: number): void => {
    clearNarrowTimer()
    if (disposed || narrowSettleMs === 0 || !Number.isFinite(cols) || !Number.isFinite(rows) || cols < 1 || rows < 1) return
    clearPendingTimer()
    pending = null
    narrowTimer = setTimer(() => {
      narrowTimer = null
      if (disposed || (emitted && emitted.cols === cols && emitted.rows === rows)) return
      if (options.canSettleNarrow && !options.canSettleNarrow()) return
      emitted = { cols, rows }
      options.onEmit(cols, rows)
    }, narrowSettleMs)
  }

  const flush = (): void => {
    clearPendingTimer()
    if (disposed || !pending) return
    const next = pending
    pending = null
    if (emitted && next.cols === emitted.cols && next.rows === emitted.rows) return
    emitted = next
    options.onEmit(next.cols, next.rows)
  }

  const cancel = (): void => {
    clearPendingTimer()
    clearNarrowTimer()
    pending = null
  }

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
      emitted = { cols, rows }
      options.onEmit(cols, rows)
      return 'immediate'
    }

    // Flicker back to the last emitted grid cancels any pending resize (0 redundant IPC).
    if (cols === emitted.cols && rows === emitted.rows) {
      cancel()
      return 'unchanged'
    }

    pending = { cols, rows }
    clearPendingTimer()
    timer = setTimer(flush, delayMs)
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
    dispose
  }
}
