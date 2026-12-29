import type { ThreadTurn } from '../../shared/types/thread'

/** Missing sequences are unloaded history, never positions in the local vector. */
export function mergeWindowTurns(current: ThreadTurn[], earlier: ThreadTurn[]): ThreadTurn[] {
  const loaded = new Set(current.map(turn => turn.id))
  const extra = earlier.filter(turn => !loaded.has(turn.id))
  return extra.length ? [...extra, ...current].sort((a, b) => a.sequence - b.sequence) : current
}
