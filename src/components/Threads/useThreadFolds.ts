import { useCallback, useMemo, useSyncExternalStore } from 'react'

const storageKey = 'oxe.thread.expansion.v1'
const empty = new Set<string>()
const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
function load() {
  const result = new Map<string, Set<string>>()
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(data)) for (const pair of data.slice(-40)) {
      if (!Array.isArray(pair) || typeof pair[0] !== 'string' || !Array.isArray(pair[1])) continue
      result.set(pair[0], new Set<string>(pair[1].filter((v: unknown) => typeof v === 'string').slice(-100)))
    }
  } catch { /* preferences are optional */ }
  return result
}
const folds = load()

/** Keep only expansion keys, independently of the execution log and provider. */
export function useThreadFolds(threadId?: string) {
  const read = useCallback(() => threadId ? folds.get(threadId) ?? empty : empty, [threadId])
  const expanded = useSyncExternalStore(subscribe, read)
  const toggle = useCallback((id: string) => {
    if (!threadId) return
    const next = new Set(read())
    if (next.has(id)) next.delete(id)
    else next.add(id)
    folds.delete(threadId)
    if (next.size) folds.set(threadId, new Set([...next].slice(-100)))
    while (folds.size > 40) folds.delete(folds.keys().next().value!)
    try { localStorage.setItem(storageKey, JSON.stringify([...folds].map(([key, ids]) => [key, [...ids]]))) }
    catch { /* keep the in-memory preference if storage is disabled */ }
    for (const notify of listeners) notify()
  }, [threadId, read])
  return useMemo(() => ({ expanded, toggle }), [expanded, toggle])
}
