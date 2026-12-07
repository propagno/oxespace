import { useThreadStore } from '../store/thread.store'

/**
 * How long the window gathers thread:changed pushes before reading the conversations again. Streamed text does not wait
 * on it (thread:stream, startLiveText, OXE-520); status, tools and requests do, so it is short.
 */
export const THREAD_CHANGE_BATCH_MS = 50

/** Keeps the listed and open conversations current (moved out of App.tsx): thread:changed pushes are read in one batch. */
export function syncThreadChanges(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined, active = true
  const changed = new Set<string>()
  const flush = async (): Promise<void> => {
    const batch = [...changed]; changed.clear()
    const state = useThreadStore.getState()
    if (batch.some(id => !state.threads.some(thread => thread.id === id))) await Promise.all([state.load(), state.loadProjects()])
    else await Promise.all(batch.map(id => state.refresh(id)))
    timer = undefined
    if (active && changed.size) timer = setTimeout(() => { void flush() }, THREAD_CHANGE_BATCH_MS)
  }
  const unsubscribe = window.oxe?.thread?.onChanged((event: { threadId: string; status?: string }) => {
    const state = useThreadStore.getState()
    const isVisible = event.threadId === state.selectedId || event.threadId === state.secondaryId || event.threadId === state.snapshot?.thread.id
    if (!isVisible && event.status === 'running') {
      const known = state.threads.find(thread => thread.id === event.threadId)
      if (known?.status === 'running') return
    }
    changed.add(event.threadId)
    if (!timer) timer = setTimeout(() => { void flush() }, THREAD_CHANGE_BATCH_MS)
  })
  return () => { active = false; unsubscribe?.(); if (timer) clearTimeout(timer) }
}
