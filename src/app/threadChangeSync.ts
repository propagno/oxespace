import type { ThreadEvent, ThreadSnapshot, ThreadStreamEvent } from '../../shared/types/thread'
import { useThreadStore } from '../store/thread.store'
import { applyTails, extendTail, type LiveTails } from '../store/threadLiveStream'

/**
 * How long the window gathers thread:changed pushes before reading the conversations again. Streamed text does not wait
 * on it (thread:stream, OXE-520); status, tools and requests do, so it is short: a turn's end shows in ≤ 300 ms.
 */
export const THREAD_CHANGE_BATCH_MS = 50

interface Scheduler {
  setTimeout(run: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  frame(run: () => void): unknown
  cancelFrame(handle: unknown): void
}
const browser: Scheduler = {
  setTimeout: (run, ms) => window.setTimeout(run, ms), clearTimeout: handle => window.clearTimeout(handle as number),
  frame: run => window.requestAnimationFrame(run), cancelFrame: handle => window.cancelAnimationFrame(handle as number)
}

/**
 * Keeps the open conversations current (moved out of App.tsx): thread:changed pushes are read in one batch, and the
 * streamed text of the conversation on screen is painted on the next frame from thread:stream, ahead of main's
 * batched write. Returns the function that stops both.
 */
export function syncThreadChanges(scheduler: Scheduler = browser): () => void {
  const api = window.oxe?.thread
  let timer: unknown, frame: unknown, active = true
  const changed = new Set<string>()
  const flush = async (): Promise<void> => {
    const batch = [...changed]; changed.clear()
    const state = useThreadStore.getState()
    if (batch.some(id => !state.threads.some(thread => thread.id === id))) await Promise.all([state.load(), state.loadProjects()])
    else await Promise.all(batch.map(id => state.refresh(id)))
    timer = undefined
    if (active && changed.size) timer = scheduler.setTimeout(() => { void flush() }, THREAD_CHANGE_BATCH_MS)
  }
  const unsubscribeChanged = api?.onChanged(event => {
    changed.add(event.threadId)
    if (!timer) timer = scheduler.setTimeout(() => { void flush() }, THREAD_CHANGE_BATCH_MS)
  })

  // Live text: tails per message of the conversation on screen, applied on the next frame and over every later read.
  const tails = new Map<string, LiveTails>()
  let produced: ThreadSnapshot | null = null
  const ours = new WeakSet<ThreadEvent>()
  const paint = (fromFrame: boolean): void => {
    if (fromFrame) frame = undefined
    const state = useThreadStore.getState(), snapshot = state.snapshot
    const live = snapshot ? tails.get(snapshot.thread.id) : undefined
    if (!snapshot || !live) return
    // A conversation that is no longer running has all of its text in main's own write.
    if (snapshot.thread.status !== 'running') { tails.delete(snapshot.thread.id); return }
    const { snapshot: next, settled } = applyTails(snapshot, live, ours)
    for (const id of settled) live.delete(id)
    if (!live.size) tails.delete(snapshot.thread.id)
    if (next) { produced = next; useThreadStore.setState({ snapshot: next }) }
  }
  const unsubscribeStream = api?.onStream?.((event: ThreadStreamEvent) => {
    const state = useThreadStore.getState()
    if (state.snapshot?.thread.id !== event.threadId) return
    const live = tails.get(event.threadId) ?? new Map()
    for (const chunk of event.chunks) extendTail(live, chunk)
    tails.clear(); tails.set(event.threadId, live)
    if (frame === undefined) frame = scheduler.frame(() => paint(true))
  })
  // A read of main that holds less than what was streamed is extended at once, so the text never moves back.
  const unsubscribeStore = useThreadStore.subscribe(state => {
    if (state.snapshot && state.snapshot !== produced && tails.has(state.snapshot.thread.id)) paint(false)
  })
  return () => {
    active = false
    unsubscribeChanged?.(); unsubscribeStream?.(); unsubscribeStore()
    if (timer) scheduler.clearTimeout(timer)
    if (frame !== undefined) scheduler.cancelFrame(frame)
  }
}
