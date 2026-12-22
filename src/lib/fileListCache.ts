/**
 * In-memory LRU file-list cache keyed by workspace `rootPath`, shared by every consumer of
 * `window.oxe.search.listFiles` (OXE-299): CommandMenu, the composer's @ mentions and Design Grab. One cache, one
 * TTL, one LRU cap, so a list one of them fetched serves the others without another `rg --files`.
 */

import { cacheBudget, onMemoryPressure } from './memoryPressure'

export const LIST_FILES_CACHE_TTL_MS = 30_000
export const FILE_LIST_CACHE_MAX_ENTRIES = 16

export interface FileListCacheEntry {
  files: string[]
  fetchedAt: number
}

export interface FileListCacheLookup {
  files: string[]
  fresh: boolean
}

// Estimate UTF-16 storage and per-path overhead without allocating an encoded copy.
// Limits apply to retained lists, never to the results delivered to a caller.
const FILE_LIST_CACHE_MAX_BYTES = 16 * 1024 * 1024
const cache = new Map<string, FileListCacheEntry & { bytes: number }>()
let retainedBytes = 0

function removeRoot(root: string): void {
  const prior = cache.get(root)
  if (!prior) return
  retainedBytes -= prior.bytes
  cache.delete(root)
}

function trimCache(budget: number): void {
  while (cache.size > FILE_LIST_CACHE_MAX_ENTRIES || retainedBytes > budget) {
    const oldest = cache.keys().next()
    if (oldest.done) break
    removeRoot(oldest.value)
  }
}

onMemoryPressure(level => trimCache(cacheBudget(FILE_LIST_CACHE_MAX_BYTES, level)))

let cacheEpoch = 0
type Scan = { root: string; result: Promise<string[] | null> }
const activeScans = new Map<string, Scan>()

/** A watcher invalidates only the affected checkout. A late scan must not resurrect it. */
export function invalidateFileList(rootPath: string): void {
  removeRoot(rootPath)
  for (const [key, scan] of activeScans) if (scan.root === rootPath) activeScans.delete(key)
}

/** Returns the current cache generation (incremented on `clearFileListCache`). */
export function getFileListCacheEpoch(): number {
  return cacheEpoch
}

/**
 * Looks up a cached file list for `rootPath` and marks it as most-recently used.
 * Returns `null` on miss; otherwise returns the stored files and whether the
 * entry is still within `LIST_FILES_CACHE_TTL_MS`.
 */
export function getCachedFileList(rootPath: string, now = Date.now()): FileListCacheLookup | null {
  const entry = cache.get(rootPath)
  if (!entry) return null
  // Refresh LRU order on read.
  cache.delete(rootPath)
  cache.set(rootPath, entry)
  return {
    files: entry.files,
    fresh: now - entry.fetchedAt < LIST_FILES_CACHE_TTL_MS
  }
}

/**
 * Stores a file list for `rootPath` and evicts the least-recently used entry
 * when the cache exceeds `FILE_LIST_CACHE_MAX_ENTRIES`.
 *
 * When `expectedEpoch` is provided and no longer matches the current epoch
 * (e.g. `clearFileListCache()` ran while a fetch was in flight), the write is
 * skipped and `false` is returned.
 */
export function setCachedFileList(
  rootPath: string,
  files: string[],
  now = Date.now(),
  expectedEpoch?: number
): boolean {
  if (expectedEpoch !== undefined && expectedEpoch !== cacheEpoch) return false
  removeRoot(rootPath)
  const budget = cacheBudget(FILE_LIST_CACHE_MAX_BYTES)
  let bytes = rootPath.length * 2 + 64
  for (const path of files) {
    bytes += path.length * 2 + 32
    if (bytes > budget) return false
  }
  if (bytes > budget) return false
  cache.set(rootPath, { files: [...files], fetchedAt: now, bytes })
  retainedBytes += bytes
  trimCache(budget)
  return true
}

/** Clears all cached file lists (used in tests and explicit invalidation). */
export function clearFileListCache(): void {
  cacheEpoch += 1
  cache.clear()
  retainedBytes = 0
  activeScans.clear()
}

/**
 * The tracked files of a workspace through the shared cache: a fresh entry answers at once (no IPC); otherwise the
 * list is fetched and stored, guarded by the cache epoch. A failed fetch falls back to a stale entry, or null.
 */
export async function listFilesCached(input: { workspaceId: string; rootPath: string }, now = Date.now): Promise<string[] | null> {
  const cached = getCachedFileList(input.rootPath, now())
  if (cached?.fresh) return cached.files
  const key = JSON.stringify([input.workspaceId, input.rootPath])
  const existing = activeScans.get(key)
  if (existing) return existing.result
  if (activeScans.size >= FILE_LIST_CACHE_MAX_ENTRIES) return cached?.files ?? null
  const root = input.rootPath
  const load = async (): Promise<string[] | null> => {
    const listed = await window.oxe.search?.listFiles(input).catch(() => null)
    if (activeScans.get(key) !== scan) return null
    if (!listed || listed.error || !Array.isArray(listed.files)) return cached?.files ?? null
    setCachedFileList(root, listed.files, now())
    return listed.files
  }
  const scan: Scan = { root, result: load().finally(() => {
    if (activeScans.get(key) === scan) activeScans.delete(key)
  }) }
  activeScans.set(key, scan)
  return scan.result
}
