import { observeWindowVisibility } from './visibleInterval'
import type { ThreadEvent, ThreadSnapshot, ThreadStreamEvent } from '../../../shared/types/thread'
import { liveTurnKey, streamMessageIndex } from '../../../shared/threadStreaming'
import { useThreadStore } from '../../store/thread.store'
import { threadTiming } from '../../lib/threadTiming'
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
  let visible = false
  const produced = new Map<string, ThreadSnapshot>()
  let targetsKey = ''
  let subscription = 0
  let unsubscribeStream: (() => void) | undefined
  const syncTargets = (state: ReturnType<typeof useThreadStore.getState>, reconcile = false): void => {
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
    const generation = subscription
    void window.oxe?.thread?.setStreamTargets?.(targets).catch(() => {
      if (generation === subscription && targetsKey === key) targetsKey = ''
    })
    if (reconcile) {
      for (const target of targets) void state.refresh(target.id).catch(() => { /* Regular history updates retry. */ })
    }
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
    if (!visible) return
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
  const onStream = (event: ThreadStreamEvent) => {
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
    let missing = false, changed = false
    for (const chunk of event.chunks) {
      const first = !missing && chunk.at === 0 && !live.has(chunk.id)
      if (!extendTail(live, chunk)) continue
      changed = true
      threadTiming?.receive(event.threadId, owner, chunk.id, chunk.at,
        chunk.text.length, chunk === event.chunks[0] ? event.sentAt : undefined)
      // Only main knows the new row's position in the current turn.
      if (first && streamMessageIndex(target, chunk.id) < 0) missing = true
    }
    if (!changed) return
    tails.set(event.threadId, { owner, chunks: live })
    if (missing) void state.refresh(event.threadId).catch(() => { /* The regular change batch retries. */ })
    if (pending === undefined && tails.size) {
      const generation = subscription
      pending = frame(() => { if (generation === subscription) paint(true) })
    }
  }

  // Only the low-latency overlay belongs to this subscription. Canonical history,
  // approvals and terminal events continue via the independent store subscription.
  const release = () => {
    visible = false
    subscription++
    unsubscribeStream?.()
    unsubscribeStream = undefined
    threadTiming?.clear()
    if (pending !== undefined) { cancelFrame(pending); pending = undefined }
    tails.clear()
    produced.clear()
    targetsKey = ''
    void window.oxe?.thread?.setStreamTargets?.([]).catch(() => {})
  }
  let resume = false
  const stopVisibility = observeWindowVisibility(shown => {
    if (!shown) {
      release()
      resume = true
      return
    }
    visible = true
    const generation = ++subscription
    unsubscribeStream = window.oxe?.thread?.onStream?.(event => {
      if (subscription === generation) onStream(event)
    })
    syncTargets(useThreadStore.getState(), resume)
  })
  // A read of main that holds less than what was streamed is extended at once.
  const unsubscribeStore = useThreadStore.subscribe((state, previous) => {
    if (!visible) return
    // Drafts and sidebar metadata also update this store. Only the displayed
    // snapshots can change ownership or require a tail to be reapplied.
    const id = state.secondaryId
    if (targetsKey && state.snapshot === previous.snapshot && id === previous.secondaryId &&
      (!id || state.snapshotCache[id] === previous.snapshotCache[id])) return
    syncTargets(state)
    const primaryNeeds = Boolean(state.snapshot && state.snapshot !== produced.get(state.snapshot.thread.id) && tails.has(state.snapshot.thread.id))
    const secSnap = state.secondaryId ? state.snapshotCache[state.secondaryId] : undefined
    const secondaryNeeds = Boolean(secSnap && secSnap !== produced.get(secSnap.thread.id) && tails.has(secSnap.thread.id))
    if (primaryNeeds || secondaryNeeds) paint(false)
  })
  return () => {
    stopVisibility()
    unsubscribeStore()
    if (visible) release()
  }
}
