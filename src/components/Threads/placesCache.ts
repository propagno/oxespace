import { estimateThreadBytes } from '../../lib/threadCacheBudget'
import type { ThreadPlace } from '../../../shared/types/thread-places'
import { placesBridge, type PlaceGroups } from './placesModel'

export interface PlacesCacheEntry {
  places: ThreadPlace[]
  capped: boolean
  groups: Record<string, PlaceGroups | 'failed'>
  collisions: Record<string, string[]>
}

// Approximate retained DTO size, not a heap measurement. Budget UTF-16 payloads,
// array slots and records. Stop as soon as this entry cannot fit by itself.
const MAX_BYTES = 16 * 1024 * 1024
const MAX_THREADS = 40
// Groups are immutable IPC results. Do not walk a large diff again each time
// another place finishes, a collision is discovered or the panel is remounted.
const sizes = new WeakMap<object, number>()
function sizeOf(entry: PlacesCacheEntry): number {
  let bytes = 128
  for (const part of [entry.places, entry.collisions, ...Object.values(entry.groups)]) {
    if (part === 'failed') continue
    let size = sizes.get(part)
    if (size === undefined) { size = estimateThreadBytes(part, MAX_BYTES); sizes.set(part, size) }
    bytes += size
    if (bytes > MAX_BYTES) break
  }
  return bytes
}

interface Cache {
  entries: Map<string, { entry: PlacesCacheEntry; bytes: number }>
  bytes: number
}
const caches = new WeakMap<object, Cache>()
export function readPlacesCache(threadId: string): PlacesCacheEntry | undefined {
  const api = placesBridge()
  // The panel's effect promotes the active entry after committing the view.
  return api ? caches.get(api)?.entries.get(threadId)?.entry : undefined
}

export function writePlacesCache(threadId: string, entry: PlacesCacheEntry): void {
  const api = placesBridge()
  if (!api) return
  let cache = caches.get(api)
  if (!cache) { cache = { entries: new Map(), bytes: 0 }; caches.set(api, cache) }
  const { entries } = cache
  const previous = entries.get(threadId)
  if (previous) { entries.delete(threadId); cache.bytes -= previous.bytes }
  const bytes = sizeOf(entry)
  // The open view holds its own state. Oversize diffs remain usable there.
  if (bytes > MAX_BYTES) return
  while (entries.size >= MAX_THREADS || cache.bytes + bytes > MAX_BYTES) {
    const oldest = entries.keys().next().value
    if (oldest === undefined) break
    cache.bytes -= entries.get(oldest)!.bytes
    entries.delete(oldest)
  }
  entries.set(threadId, { entry, bytes })
  cache.bytes += bytes
}
