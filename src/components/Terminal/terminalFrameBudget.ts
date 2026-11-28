/**
 * OXE-499 · One budget for every terminal write scheduler of the window (lever F, shared/terminal-levers.ts).
 *
 * Each pane's scheduler (terminalWriteScheduler.ts) hands xterm at most 64 KiB per animation frame and waits for the
 * next frame for more. That is a fixed ceiling for one pane (64 KiB × 60 = 3.75 MiB/s, the 3.9 MB/s the heavy-user
 * probe measured) and no limit at all for many: with 8 panes printing, 8 × 64 KiB of parse plus the drawing of every
 * pane land in each frame, the renderer's frame grows to ~100 ms, and a key, its echo or Ctrl K wait behind it
 * (perf-load, OXE-495). The budget changes two things, and nothing else:
 *  - throughput: a pane that is one of at most `maxContinuingWriters` busy panes (output waiting, or output in the last
 *    `busyMs`) may hand xterm another slice
 *    from the previous slice's callback, in the same frame, while the frame is younger than `continueMs` and no input
 *    is pending. xterm parses it in the same task (its WriteBuffer runs queued chunks for up to 12 ms);
 *  - input first: when more than `maxContinuingWriters` panes are busy, for `interactiveMs` after a trusted
 *    key or pointer press, a pane without focus gets one slice of at most `interactiveSliceChars` every
 *    `interactiveTrickleMs`. Its output waits in its scheduler (flow control holds the PTY: no parse, no ACK) instead
 *    of being parsed and drawn in the frames where the echo, the palette or the focused pane must paint. The focused
 *    pane is never held, and one or two busy panes are not held either: they leave the frame room as they are.
 * Without the budget (lever F off, or a scheduler created without one) the scheduler is exactly what it was.
 */
import { terminalAckAheadOn, terminalFrameBudgetOn } from '../../../shared/terminal-levers'
import { ACK_AHEAD_CHARS, createTerminalAckAhead, type TerminalAckAhead } from './terminalAckAhead'
import type { TerminalAckBatcher } from './terminalFlowControlAck'

export const CONTINUE_MS = 12
export const MAX_CONTINUING_WRITERS = 2
export const INTERACTIVE_MS = 150
export const INTERACTIVE_TRICKLE_MS = 100
export const INTERACTIVE_SLICE_CHARS = 8 * 1024
/** A pane counts as busy while it has output waiting or got output this recently (output comes in bursts per frame). */
export const BUSY_MS = 250

export interface TerminalFrameBudgetOptions {
  now?: () => number
  /** True while the browser has an input event waiting (navigator.scheduling.isInputPending where available). */
  inputPending?: () => boolean
  /** Subscribes to the user's input; returns the unsubscribe. Default: trusted keydown and pointerdown on window. */
  listenInput?: (onInput: () => void) => () => void
  continueMs?: number
  maxContinuingWriters?: number
  interactiveMs?: number
  interactiveTrickleMs?: number
  interactiveSliceChars?: number
  busyMs?: number
}

/** One scheduler's handle on the budget. */
export interface TerminalFrameWriter {
  /** Called at the start of the scheduler's animation-frame callback, with the frame's timestamp when it has one. */
  onFrame: (timestamp?: number) => void
  /** The largest slice this writer may hand xterm now (at most `maxChars`); 0 holds it until a later frame. */
  sliceChars: (maxChars: number) => number
  /** Whether this writer may hand xterm another slice now, in the frame it already wrote in. */
  mayContinue: () => boolean
  /** The writer has output waiting and is not paused (true), or not (false). */
  setWaiting: (waiting: boolean) => void
  /** Output reached the writer's scheduler. */
  noteOutput: () => void
  dispose: () => void
}

export interface TerminalFrameBudget {
  register: (writer: { focused: () => boolean }) => TerminalFrameWriter
  /** The user pressed a key or a pointer button (the default listener calls this). */
  noteInput: () => void
  /** True for `interactiveMs` after the last input. */
  interactive: () => boolean
  /** Writers with output waiting (for diagnostics/tests). */
  waitingCount: () => number
  /** Writers with output waiting or output in the last `busyMs`: the count the budget decides by. */
  busyCount: () => number
}

function defaultInputPending(): boolean {
  try {
    const scheduling = (navigator as unknown as { scheduling?: { isInputPending?: (options?: { includeContinuous?: boolean }) => boolean } }).scheduling
    return scheduling?.isInputPending?.() === true
  } catch {
    return false
  }
}

function defaultListenInput(onInput: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  // Only what a person did: synthetic events (tests, programmatic dispatch) never switch the panes to input first.
  const listener = (event: Event): void => { if (event.isTrusted) onInput() }
  window.addEventListener('keydown', listener, true)
  window.addEventListener('pointerdown', listener, true)
  return () => {
    window.removeEventListener('keydown', listener, true)
    window.removeEventListener('pointerdown', listener, true)
  }
}

export function createTerminalFrameBudget(options: TerminalFrameBudgetOptions = {}): TerminalFrameBudget {
  const now = options.now ?? (() => performance.now())
  const inputPending = options.inputPending ?? defaultInputPending
  const listenInput = options.listenInput ?? defaultListenInput
  const continueMs = options.continueMs ?? CONTINUE_MS
  const maxContinuingWriters = Math.max(1, options.maxContinuingWriters ?? MAX_CONTINUING_WRITERS)
  const interactiveMs = options.interactiveMs ?? INTERACTIVE_MS
  const trickleMs = options.interactiveTrickleMs ?? INTERACTIVE_TRICKLE_MS
  const interactiveSliceChars = Math.max(1, options.interactiveSliceChars ?? INTERACTIVE_SLICE_CHARS)
  const busyMs = options.busyMs ?? BUSY_MS

  const waiting = new Set<number>()
  const lastOutputAt = new Map<number, number>()
  let nextId = 1
  let writers = 0
  let stopListening: (() => void) | null = null
  let lastInputAt = Number.NEGATIVE_INFINITY
  let frameTimestamp: number | undefined
  let frameStart = Number.NEGATIVE_INFINITY

  const noteInput = (): void => { lastInputAt = now() }
  // A momentary "nothing waiting" between two bursts must not read as an idle pane, so recent output counts too.
  const busyCount = (): number => {
    const at = now()
    let count = 0
    for (const [id, t] of lastOutputAt) if (waiting.has(id) || at - t < busyMs) count++
    for (const id of waiting) if (!lastOutputAt.has(id)) count++
    return count
  }
  const interactive = (): boolean => now() - lastInputAt < interactiveMs

  const register = (writer: { focused: () => boolean }): TerminalFrameWriter => {
    const id = nextId++
    writers++
    if (writers === 1 && stopListening === null) stopListening = listenInput(noteInput)
    let lastSliceAt = Number.NEGATIVE_INFINITY
    let disposed = false

    const isFocused = (): boolean => { try { return writer.focused() } catch { return false } }

    return {
      onFrame: (timestamp) => {
        // Every callback of one animation frame gets the same timestamp: the first one opens the frame.
        if (timestamp !== undefined && timestamp === frameTimestamp) return
        frameTimestamp = timestamp
        frameStart = now()
      },
      sliceChars: (maxChars) => {
        const at = now()
        if (!interactive() || isFocused() || busyCount() <= maxContinuingWriters) {
          lastSliceAt = at
          return maxChars
        }
        if (at - lastSliceAt < trickleMs) return 0
        lastSliceAt = at
        return Math.min(maxChars, interactiveSliceChars)
      },
      mayContinue: () => !disposed
        && now() - frameStart < continueMs
        && busyCount() <= maxContinuingWriters
        && !inputPending(),
      setWaiting: (isWaiting) => {
        if (disposed) return
        if (isWaiting) waiting.add(id)
        else waiting.delete(id)
      },
      noteOutput: () => { if (!disposed) lastOutputAt.set(id, now()) },
      dispose: () => {
        if (disposed) return
        disposed = true
        waiting.delete(id)
        lastOutputAt.delete(id)
        writers--
        if (writers === 0 && stopListening) { stopListening(); stopListening = null }
      }
    }
  }

  return { register, noteInput, interactive, waitingCount: () => waiting.size, busyCount }
}

/** The window's budget, shared by every TerminalView (lever F). Listens to input only while a view is registered. */
export const sharedTerminalFrameBudget = createTerminalFrameBudget()

/**
 * A TerminalView's writer on the shared budget, or undefined when lever F is off (`levers` is the renderer's copy of
 * OXESPACE_TERM_LEVERS). `focused` says whether the user's keyboard is in this pane.
 */
export function frameBudgetWriter(levers: string | undefined | null, focused: () => boolean, budget: TerminalFrameBudget = sharedTerminalFrameBudget): TerminalFrameWriter | undefined {
  return terminalFrameBudgetOn(levers) ? budget.register({ focused }) : undefined
}

/** A TerminalView's ACKs: on arrival up to ACK_AHEAD_CHARS with lever A (terminalAckAhead.ts), else exactly on parse. */
export function frameBudgetAckAhead(levers: string | undefined | null, batcher: Pick<TerminalAckBatcher, 'record'>): TerminalAckAhead {
  return createTerminalAckAhead(batcher, terminalAckAheadOn(levers) ? ACK_AHEAD_CHARS : 0)
}

/** Lever F's writer and lever A's ACKs for one TerminalView, from the renderer's copy of OXESPACE_TERM_LEVERS. */
export function terminalViewFrameLevers(levers: string | undefined | null, batcher: Pick<TerminalAckBatcher, 'record'>, focused: () => boolean): { ackAhead: TerminalAckAhead; frameWriter: TerminalFrameWriter | undefined } {
  return { ackAhead: frameBudgetAckAhead(levers, batcher), frameWriter: frameBudgetWriter(levers, focused) }
}
