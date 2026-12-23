import type { ThreadEvent } from '../../shared/types/thread'

// The token contains no reference to a predecessor. History reads, reordered events,
// other messages and non-text updates receive no proof and take the full path.
const textRuns = new WeakMap<ThreadEvent[], object>()

export function markTailExtension(base: ThreadEvent[], next: ThreadEvent[]): void {
  const token = textRuns.get(base) ?? {}
  textRuns.set(base, token)
  textRuns.set(next, token)
}

export function tailRun(events: ThreadEvent[]): object | undefined {
  return textRuns.get(events)
}

// Only the projector can prove a flattened key sequence unchanged, including collisions.
const rowSequences = new WeakMap<readonly unknown[], object>()
export function markSameRowKeys(base: readonly unknown[], next: readonly unknown[]): void {
  const token = rowSequences.get(base) ?? {}
  rowSequences.set(base, token)
  rowSequences.set(next, token)
}

export function sameRowKeys(base: readonly unknown[], next: readonly unknown[]): boolean {
  const token = rowSequences.get(base)
  return token !== undefined && token === rowSequences.get(next)
}
