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
  let pending: unknown
  const produced = new Map<string, ThreadSnapshot>()
  const applyFor = (target: ThreadSnapshot | undefined): ThreadSnapshot | null => {
    if (!target) return null
    const id = target.thread.id
    const live = tails.get(id)
    if (!live) return null
    if (target.thread.status !== 'running') { tails.delete(id); return null }
    const { snapshot: next, settled } = applyTails(target, live, ours)
    for (const settledId of settled) live.delete(settledId)
    if (!live.size) tails.delete(id)
    return next
  }
  const paint = (fromFrame: boolean): void => {
    if (fromFrame) pending = undefined
    const state = useThreadStore.getState()
    const nextPrimary = applyFor(state.snapshot ?? undefined)
    const secondaryId = state.secondaryId
    const secondarySnap = secondaryId && secondaryId !== state.snapshot?.thread.id ? state.snapshotCache[secondaryId] : undefined
    const nextSecondary = applyFor(secondarySnap)
    if (!nextPrimary && !nextSecondary) return
    if (nextPrimary) produced.set(nextPrimary.thread.id, nextPrimary)
    if (nextSecondary) produced.set(nextSecondary.thread.id, nextSecondary)
    useThreadStore.setState(current => ({
      ...(nextPrimary ? { snapshot: nextPrimary } : {}),
      ...(nextSecondary ? { snapshotCache: { ...current.snapshotCache, [nextSecondary.thread.id]: nextSecondary } } : {})
    }))
  }
  const unsubscribeStream = window.oxe?.thread?.onStream?.((event: ThreadStreamEvent) => {
    const state = useThreadStore.getState()
    const primaryId = state.snapshot?.thread.id
    const secondaryId = state.secondaryId
    if (event.threadId !== primaryId && event.threadId !== secondaryId) return
    const live = tails.get(event.threadId) ?? new Map()
    const target = event.threadId === primaryId ? state.snapshot : state.snapshotCache[event.threadId]
    let missing = false
    for (const chunk of event.chunks) {
      // A new assistant message may precede the batched thread:changed read.
      // Read its actual position once, never append a synthetic timeline row.
      if (!missing && chunk.at === 0 && !live.has(chunk.id) && target?.thread.status === 'running') {
        missing = true
        for (let i = target.events.length - 1; i >= 0; i--) {
          const row = target.events[i]
          if (row.type === 'message' && row.role === 'assistant' && row.id === chunk.id) {
            missing = false
            break
          }
        }
      }
      extendTail(live, chunk)
    }
    for (const id of [...tails.keys()]) if (id !== primaryId && id !== secondaryId) tails.delete(id)
    tails.set(event.threadId, live)
    if (missing) void state.refresh(event.threadId).catch(() => { /* The regular change batch retries. */ })
    if (pending === undefined) pending = frame(() => paint(true))
  })
  // A read of main that holds less than what was streamed is extended at once, so the text never moves back.
  const unsubscribeStore = useThreadStore.subscribe(state => {
    // Keep only visible snapshots. A strong reference here would otherwise
    // outlive eviction from the conversation cache until the last view closes.
    for (const id of produced.keys()) {
      if (id !== state.snapshot?.thread.id && id !== state.secondaryId) produced.delete(id)
    }
    const primaryNeeds = Boolean(state.snapshot && state.snapshot !== produced.get(state.snapshot.thread.id) && tails.has(state.snapshot.thread.id))
    const secSnap = state.secondaryId ? state.snapshotCache[state.secondaryId] : undefined
    const secondaryNeeds = Boolean(secSnap && secSnap !== produced.get(secSnap.thread.id) && tails.has(secSnap.thread.id))
    if (primaryNeeds || secondaryNeeds) paint(false)
  })
  return () => { unsubscribeStream?.(); unsubscribeStore(); if (pending !== undefined) cancelFrame(pending) }
}
