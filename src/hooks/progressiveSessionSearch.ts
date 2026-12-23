import type { SessionSearchInput, SessionSearchResult } from '../../shared/types/session-search'

// A multi-GiB first pass can still be reading the last messages after three
// minutes. Bound renewal to roughly the 12-minute sustained-search window.
const MAX_READS = 480

/** One outstanding read per subscriber. A stale response cannot schedule another read. */
export function progressiveSessionSearch(input: SessionSearchInput, debounce: number,
  receive: (result: SessionSearchResult | null) => void): () => void {
  let active = true
  let attempts = 0
  const read = async (): Promise<void> => {
    let result: SessionSearchResult | undefined
    try { result = await window.oxe?.session?.search?.({ ...input, progressive: true }) }
    catch { /* Title matching still works when the index is unavailable. */ }
    if (!active) return
    receive(result ?? null)
    if (result?.indexing && ++attempts < MAX_READS) {
      timer = window.setTimeout(() => void read(), Math.min(250 * attempts, 1500))
    }
  }
  let timer = window.setTimeout(() => void read(), debounce)
  return () => { active = false; window.clearTimeout(timer) }
}
