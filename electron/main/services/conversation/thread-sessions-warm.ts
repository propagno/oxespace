/** OXE-502: the start-up warm-up of the sessions' stored sums, loaded after start-up so the main entry does not carry it. */
import { storedSumRows, warmStoredSum, type SessionHost, type ThreadRow } from './thread-sessions'

/**
 * Fills the stored sums one conversation per turn of the event loop, so the first sessions read after start-up
 * answers from them too (OXE-502). Each step is one conversation's sum (a few ms on a 1,000-event conversation); a
 * conversation written meanwhile is summed again on its next read, by its stamp. Returns a stop function.
 *
 * OXE-549: each sum reads every event of its conversation through the app's connection, whose page cache better-sqlite3
 * builds with up to 16 MB (SQLITE_DEFAULT_CACHE_SIZE=-16000). The warm-up filled it at start-up and the main process
 * kept it: ~13-19 MB of private memory on Windows in the 4-terminal session of the release gate, which v1.6.2 never
 * read. Once every conversation is summed, the cache it filled is given back (PRAGMA shrink_memory); later reads fill
 * it again as they need.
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
      if (!row) { releasePageCache(host); return }
      warmStoredSum(host, row)
    } catch { return }
    timer = setTimeout(step, options.stepMs)
    timer.unref?.()
  }
  timer = setTimeout(step, options.delayMs)
  timer.unref?.()
  return () => { stopped = true; if (timer) clearTimeout(timer) }
}

/** OXE-549: the connection's unused page-cache pages back to the allocator; never fails the warm-up. */
function releasePageCache(host: SessionHost): void {
  try { host.db.pragma('shrink_memory') } catch { /* closed or busy: the cache is released by SQLite later */ }
}
