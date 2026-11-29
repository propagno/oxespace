import type { ThreadEvent, ThreadSnapshot, ThreadStreamEvent } from '../../../shared/types/thread'
import { useThreadStore } from '../../store/thread.store'
import { applyTails, extendTail, type LiveTails } from '../../store/threadLiveStream'

let holders = 0
let stopLive: (() => void) | null = null
/**
 * The window's live text (OXE-520): the conversation on screen gets main's thread:stream chunks on the next frame, and
 * every later read of main is extended by them until main's own write holds them. Started by each mounted
 * conversation view; the last one to unmount stops it. Lives in the conversation chunk, not the renderer entry.
 */
export function startLiveText(frame: (run: () => void) => unknown = run => window.requestAnimationFrame(run),
  cancelFrame: (handle: unknown) => void = handle => window.cancelAnimationFrame(handle as number)): () => void {
  holders++
  stopLive ??= runLiveText(frame, cancelFrame)
  let released = false
  return () => {
    if (released) return
    released = true
    if (--holders === 0) { stopLive?.(); stopLive = null }
  }
}

function runLiveText(frame: (run: () => void) => unknown, cancelFrame: (handle: unknown) => void): () => void {
  const tails = new Map<string, LiveTails>(), ours = new WeakSet<ThreadEvent>()
  let pending: unknown, produced: ThreadSnapshot | null = null
  const paint = (fromFrame: boolean): void => {
    if (fromFrame) pending = undefined
    const snapshot = useThreadStore.getState().snapshot
    const live = snapshot ? tails.get(snapshot.thread.id) : undefined
    if (!snapshot || !live) return
    // A conversation that is no longer running has all of its text in main's own write.
    if (snapshot.thread.status !== 'running') { tails.delete(snapshot.thread.id); return }
    const { snapshot: next, settled } = applyTails(snapshot, live, ours)
    for (const id of settled) live.delete(id)
    if (!live.size) tails.delete(snapshot.thread.id)
    if (next) { produced = next; useThreadStore.setState({ snapshot: next }) }
  }
  const unsubscribeStream = window.oxe?.thread?.onStream?.((event: ThreadStreamEvent) => {
    if (useThreadStore.getState().snapshot?.thread.id !== event.threadId) return
    const live = tails.get(event.threadId) ?? new Map()
    for (const chunk of event.chunks) extendTail(live, chunk)
    tails.clear(); tails.set(event.threadId, live)
    if (pending === undefined) pending = frame(() => paint(true))
  })
  // A read of main that holds less than what was streamed is extended at once, so the text never moves back.
  const unsubscribeStore = useThreadStore.subscribe(state => {
    if (state.snapshot && state.snapshot !== produced && tails.has(state.snapshot.thread.id)) paint(false)
  })
  return () => { unsubscribeStream?.(); unsubscribeStore(); if (pending !== undefined) cancelFrame(pending) }
}
