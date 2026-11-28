/**
 * OXE-499 · Flow-control ACKs for output a visible pane has already taken in (lever A, off unless named).
 *
 * The PTY host pauses a terminal once 100,000 characters are unacknowledged and resumes it only at 5,000
 * (ptyFlowControl.ts, OXE-483), and the renderer acknowledged a character only after xterm parsed it. A frame-paced
 * renderer parses at the next animation frame, so every 100 KB the PTY drained to nothing and waited for a frame and
 * a round trip: about 100 KB per frame, ~6-7 MiB/s for one pane however fast xterm parses (measured on CI).
 *
 * Here the pane's write scheduler counts as part of the pipe: output that enters the scheduler is acknowledged at
 * once while at most `aheadChars` acknowledged characters wait in it; the rest is acknowledged when xterm has parsed
 * it, as before. Backpressure still holds: a pane that falls behind keeps at most `aheadChars` + the PTY host's
 * 100,000 characters queued (well below the scheduler's 2 MiB cap on a visible pane), never drops output, and the PTY
 * waits as before. With `aheadChars` 0 (the default: lever A off) this is exactly the ACK on parse of OXE-483.
 */
import type { TerminalAckBatcher } from './terminalFlowControlAck'

export const ACK_AHEAD_CHARS = 512 * 1024

export interface TerminalAckAhead {
  /** `chars` of output entered the (not paused) write scheduler of a visible pane. */
  queued: (chars: number) => void
  /** xterm parsed `chars` written by the scheduler (oldest first): ACKs what was not acknowledged on arrival. */
  written: (chars: number) => void
  /** Acknowledged characters still waiting in the scheduler (for diagnostics/tests). */
  ahead: () => number
}

export function createTerminalAckAhead(batcher: Pick<TerminalAckBatcher, 'record'>, aheadChars: number = ACK_AHEAD_CHARS): TerminalAckAhead {
  const limit = Math.max(0, Math.floor(aheadChars))
  let ahead = 0
  let unacked = 0

  const refill = (): void => {
    const take = Math.min(unacked, limit - ahead)
    if (take <= 0) return
    ahead += take
    unacked -= take
    batcher.record(take)
  }

  return {
    queued: (chars) => {
      if (!Number.isFinite(chars) || chars <= 0) return
      unacked += Math.floor(chars)
      refill()
    },
    written: (chars) => {
      if (!Number.isFinite(chars) || chars <= 0) return
      const count = Math.floor(chars)
      // The scheduler writes oldest first, and the oldest queued characters are the ones acknowledged on arrival.
      const fromAhead = Math.min(count, ahead)
      ahead -= fromAhead
      const rest = count - fromAhead
      if (rest > 0) {
        unacked = Math.max(0, unacked - rest)
        batcher.record(rest)
      }
      refill()
    },
    ahead: () => ahead
  }
}
