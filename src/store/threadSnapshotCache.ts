import { cacheBudget } from '../lib/memoryPressure'
import { estimateThreadBytes } from '../lib/threadCacheBudget'
import type { ThreadSnapshot } from '../../shared/types/thread'

export const THREAD_SNAPSHOT_CACHE_LIMIT = 4

export interface ThreadSnapshotCache {
  snapshots: Record<string, ThreadSnapshot>
  order: string[]
  /** Active views own these snapshots independently of the idle cache budget. */
  pinned?: readonly (string | null | undefined)[]
}


export const INACTIVE_SNAPSHOT_BYTES = 16 * 1024 * 1024
const sizes = new WeakMap<ThreadSnapshot, number>()
const metrics = { estimatedIdleBytes: 0, evictions: 0, idleEntries: 0 }
export function snapshotCacheMetrics() { return { ...metrics } }

function bounded(cache: ThreadSnapshotCache, limit: number, budget: number): ThreadSnapshotCache {
  budget = Math.min(budget, cacheBudget(INACTIVE_SNAPSHOT_BYTES))
  const active = new Set(cache.pinned)
  const order: string[] = []
  let bytes = 0
  let idle = 0
  const activeCount = cache.order.filter(id => active.has(id)).length
  for (const id of cache.order) {
    const snapshot = cache.snapshots[id]
    if (!snapshot) continue
    if (!active.has(id)) {
      if (idle + activeCount >= limit) { metrics.evictions++; continue }
      // The current conversation may change every frame. Only measure it
      // when it leaves the visible panes, once per immutable snapshot.
      let size = sizes.get(snapshot)
      if (size === undefined) {
        size = estimateThreadBytes(snapshot, INACTIVE_SNAPSHOT_BYTES)
        sizes.set(snapshot, size)
      }
      if (bytes + size > budget) { metrics.evictions++; continue }
      idle++
      bytes += size
    }
    order.push(id)
  }
  metrics.estimatedIdleBytes = bytes
  metrics.idleEntries = idle
  return { order, snapshots: Object.fromEntries(order.map(id => [id, cache.snapshots[id]])) }
}

export function cacheThreadSnapshot(cache: ThreadSnapshotCache, snapshot: ThreadSnapshot, limit = THREAD_SNAPSHOT_CACHE_LIMIT): ThreadSnapshotCache {
  const id = snapshot.thread.id
  const order = [id, ...cache.order.filter(value => value !== id)]
  return bounded({ order, pinned: cache.pinned, snapshots: { ...cache.snapshots, [id]: snapshot } }, Math.max(1, limit), INACTIVE_SNAPSHOT_BYTES)
}

export function retainThreadSnapshots(cache: ThreadSnapshotCache, validIds: Set<string>, budget = INACTIVE_SNAPSHOT_BYTES): ThreadSnapshotCache {
  const order = cache.order.filter(id => validIds.has(id))
  return bounded({ ...cache, order }, THREAD_SNAPSHOT_CACHE_LIMIT, budget)
}
