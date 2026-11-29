/** OXE-502: the start-up warm-up of the sessions' stored sums, loaded after start-up so the main entry does not carry it. */
import { storedSumRows, warmStoredSum, type SessionHost, type ThreadRow } from './thread-sessions'

/**
 * Fills the stored sums one conversation per turn of the event loop, so the first sessions read after start-up
 * answers from them too (OXE-502). Each step is one conversation's sum (a few ms on a 1,000-event conversation); a
 * conversation written meanwhile is summed again on its next read, by its stamp. Returns a stop function.
 */
export function warmSessionChanges(host: SessionHost, options: { delayMs: number; stepMs: number }): () => void {
  let timer: NodeJS.Timeout | null = null
  let stopped = false
  let pending: ThreadRow[] | null = null
  const step = (): void => {
    timer = null
    if (stopped) return
    try {
      pending ??= storedSumRows(host)
      const row = pending.shift()
      if (!row) return
      warmStoredSum(host, row)
    } catch { return }
    timer = setTimeout(step, options.stepMs)
    timer.unref?.()
  }
  timer = setTimeout(step, options.delayMs)
  timer.unref?.()
  return () => { stopped = true; if (timer) clearTimeout(timer) }
}
