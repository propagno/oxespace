import type { ThreadEvent, ThreadSnapshot, ThreadStreamEvent } from '../../../shared/types/thread'
import { liveTurnKey, streamMessageIndex } from '../../../shared/threadStreaming'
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
  const tails = new Map<string, { owner: string; chunks: LiveTails }>(), ours = new WeakSet<ThreadEvent>()
  let pending: unknown
  const produced = new Map<string, ThreadSnapshot>()
  let targetsKey = ''
  const syncTargets = (state: ReturnType<typeof useThreadStore.getState>): void => {
    const primary = state.snapshot?.thread
    const secondary = state.secondaryId && state.secondaryId !== primary?.id ? state.snapshotCache[state.secondaryId]?.thread : undefined
    const targets = [primary, secondary].flatMap(thread => thread ? [{ id: thread.id, workspaceId: thread.workspaceId }] : [])
    const key = JSON.stringify(targets)
    if (key === targetsKey) return
    targetsKey = key
    for (const map of [tails, produced]) {
      for (const id of map.keys()) if (!targets.some(target => target.id === id)) map.delete(id)
    }
    // Regular history sync remains available if this window cannot subscribe.
    void window.oxe?.thread?.setStreamTargets?.(targets).catch(() => { if (targetsKey === key) targetsKey = '' })
  }
  const applyFor = (target: ThreadSnapshot | undefined): ThreadSnapshot | null => {
    if (!target) return null
    const id = target.thread.id
    const entry = tails.get(id)
    if (!entry) return null
    if (target.thread.status !== 'running' || entry.owner !== liveTurnKey(target)) { tails.delete(id); return null }
    const live = entry.chunks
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
    const target = event.threadId === primaryId ? state.snapshot : state.snapshotCache[event.threadId]
    if (!target || target.thread.status !== 'running') return
    const owner = liveTurnKey(target)
    // Never infer the origin of a delayed frame from the current turn. Legacy
    // sources without identity can only accelerate equally unscoped snapshots.
    // Regular thread:changed reconciliation supplies any skipped text.
    if (event.owner === undefined ? target.thread.generation !== undefined || target.turns?.length : event.owner !== owner) return
    const previous = tails.get(event.threadId)
    const live: LiveTails = previous?.owner === owner ? previous.chunks : new Map()
    let missing = false
    for (const chunk of event.chunks) {
      const first = !missing && chunk.at === 0 && !live.has(chunk.id)
      extendTail(live, chunk)
      // Only main knows the new row's position in the current turn.
      if (first && live.has(chunk.id) && streamMessageIndex(target, chunk.id) < 0) missing = true
    }
    tails.set(event.threadId, { owner, chunks: live })
    if (missing) void state.refresh(event.threadId).catch(() => { /* The regular change batch retries. */ })
    if (pending === undefined) pending = frame(() => paint(true))
  })
  // A read of main that holds less than what was streamed is extended at once, so the text never moves back.
  syncTargets(useThreadStore.getState())
  const unsubscribeStore = useThreadStore.subscribe(state => {
    syncTargets(state)
    const primaryNeeds = Boolean(state.snapshot && state.snapshot !== produced.get(state.snapshot.thread.id) && tails.has(state.snapshot.thread.id))
    const secSnap = state.secondaryId ? state.snapshotCache[state.secondaryId] : undefined
    const secondaryNeeds = Boolean(secSnap && secSnap !== produced.get(secSnap.thread.id) && tails.has(secSnap.thread.id))
    if (primaryNeeds || secondaryNeeds) paint(false)
  })
  return () => { unsubscribeStream?.(); unsubscribeStore(); void window.oxe?.thread?.setStreamTargets?.([]).catch(() => {}); if (pending !== undefined) cancelFrame(pending) }
}
