import { useEffect, useState } from 'react'
import type { FactoryApi, FactorySnapshot } from '../../../shared/types/factory'

export function bridge(): FactoryApi | undefined {
  return (window.oxe as { factory?: FactoryApi } | undefined)?.factory
}

// Each subscription has one reader. Changes during a read invalidate that read.
export function watchRuns(api: FactoryApi, workspaceId: string, runId: string | undefined,
  publish: (items: FactorySnapshot[]) => void, fail: () => void) {
  let stopped = false
  let dirty = false
  let reading = false
  const revisions = new Map<string, number>()
  const load = async () => {
    dirty = true
    if (reading || stopped || document.hidden) return
    reading = true
    try {
      while (dirty && !stopped && !document.hidden) {
        dirty = false
        const rows = new Map<string, FactorySnapshot>()
        const cursors = new Set<string>()
        let cursor: string | undefined
        do {
          const page = runId ? { items: [await api.get({ workspaceId, runId })], nextCursor: undefined, resyncRequired: false }
            : await api.list({ workspaceId, cursor, limit: 50 })
          if (stopped) return
          if (page.resyncRequired) throw Error()
          for (const item of page.items) {
            if (item.schemaVersion !== 1 || item.workspaceId !== workspaceId || (runId && item.runId !== runId)) throw Error()
            if (item.revision >= (rows.get(item.runId)?.revision ?? 0)) rows.set(item.runId, item)
          }
          cursor = page.nextCursor
          if (cursor && cursors.has(cursor)) throw Error()
          if (cursor) cursors.add(cursor)
        } while (cursor && !dirty)
        if (dirty) continue
        for (const row of rows.values()) {
          if (row.revision < (revisions.get(row.runId) ?? 0)) throw Error()
          revisions.set(row.runId, row.revision)
        }
        publish([...rows.values()])
      }
    } catch { if (!stopped && !dirty) fail() }
    finally {
      reading = false
      if (dirty && !stopped && !document.hidden) void load()
    }
  }
  const changed: Parameters<FactoryApi['onChanged']>[0] = change => {
    if (change.workspaceId !== workspaceId || (runId && change.runId !== runId)
      || change.revision <= (revisions.get(change.runId) ?? -1)) return
    revisions.set(change.runId, change.revision)
    if (dirty) return
    dirty = true
    if (!reading) queueMicrotask(() => { if (dirty && !stopped) void load() })
  }
  let unsubscribe: () => void
  try { unsubscribe = api.onChanged(changed) }
  catch { fail(); return () => {} }
  document.addEventListener('visibilitychange', load)
  void load()
  return () => {
    stopped = true
    document.removeEventListener('visibilitychange', load)
    unsubscribe()
  }
}

export function useRuns(api: FactoryApi, workspaceId: string, runId?: string) {
  const [items, set] = useState<FactorySnapshot[] | null>()
  const [version, refresh] = useState(0)
  useEffect(() => watchRuns(api, workspaceId, runId, set, () => set(null)), [api, workspaceId, runId, version])
  return { items, reload: () => refresh(v => v + 1) }
}
