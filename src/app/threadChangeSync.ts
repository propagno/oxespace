import { useThreadStore } from '../store/thread.store'

/** Streamed text follows thread:stream independently of this metadata timer. */
export const THREAD_CHANGE_BATCH_MS = 50
const MAX_READS = 4
const SUMMARY_BATCH = 64

function visible(id: string): boolean {
  const state = useThreadStore.getState()
  return id === state.selectedId || id === state.secondaryId || id === state.snapshot?.thread.id
}

/** One outstanding read per conversation. A slow read cannot hold up the next
 * batch in another pane. Changes during a read request one trailing refresh. */
export function syncThreadChanges(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let active = true, running = 0, loading = false
  const changed = new Set<string>()
  const ready = new Set<string>()
  const busy = new Set<string>()

  function dispatch(ids: string[], work: () => Promise<unknown>): void {
    running++
    for (const id of ids) { ready.delete(id); busy.add(id) }
    void work().catch(error => {
      if (active) console.warn('Conversation refresh failed', error instanceof Error ? error.name : 'unknown')
    }).finally(() => {
      running--
      for (const id of ids) busy.delete(id)
      drain()
    })
  }

  function drain(): void {
    if (!active || !ready.size || running >= MAX_READS) return
    const state = useThreadStore.getState()
    const known = new Set(state.threads.map(thread => thread.id))
    const unknown: string[] = [], summaries: string[] = []
    for (const id of ready) {
      if (busy.has(id)) continue
      if (!known.has(id)) unknown.push(id)
      else if (visible(id)) {
        dispatch([id], () => state.refresh(id))
        if (running >= MAX_READS) return
      } else if (summaries.length < SUMMARY_BATCH) summaries.push(id)
    }
    if (!loading && unknown.length) {
      loading = true
      dispatch(unknown, async () => {
        try { await Promise.all([state.load(), state.loadProjects()]) }
        finally { loading = false }
      })
    }
    if (summaries.length && running < MAX_READS) dispatch(summaries, () => state.refreshSummaries(summaries))
  }

  const unsubscribe = window.oxe?.thread?.onChanged((event: { threadId: string; status?: string }) => {
    const id = event.threadId
    if (event.status === 'running' && !visible(id) && !busy.has(id) && !changed.has(id) && !ready.has(id) &&
        useThreadStore.getState().threads.some(thread => thread.id === id && thread.status === 'running')) return
    if (event.status === 'approval' || event.status === 'failed' || event.status === 'interrupted') {
      changed.delete(id)
      ready.add(id)
      drain()
      return
    }
    changed.add(id)
    if (!timer) timer = setTimeout(() => {
      timer = undefined
      for (const key of changed) ready.add(key)
      changed.clear()
      drain()
    }, THREAD_CHANGE_BATCH_MS)
  })
  return () => { active = false; unsubscribe?.(); if (timer) clearTimeout(timer) }
}
