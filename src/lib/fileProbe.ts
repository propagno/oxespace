import { FILE_PROBE_MAX_PATHS, type FileProbeKind } from '../../shared/types/filesystem'

/**
 * OXE-541 · What is at a project path, for terminal and chat links: one `fs:probe-paths` call for every path asked in
 * the same tick under the same root, and the answer kept for 10 s (500 entries, least recently used out first) for
 * every pane and conversation alike. A missing path is an answer (`missing`), so main never throws or logs for one.
 * Before, each link listed its folder through `fs:list-tree` (one call per folder per pane, an error for a word that
 * only looked like a path).
 */
export const FILE_PROBE_TTL_MS = 10_000
export const FILE_PROBE_MAX_ENTRIES = 500

interface Entry { kind: FileProbeKind; at: number }
interface Batch { workspaceId: string; rootPath: string; waiters: Map<string, Array<(kind: FileProbeKind | null) => void>> }

const cache = new Map<string, Entry>()
const inflight = new Map<string, Promise<FileProbeKind | null>>()
let batches = new Map<string, Batch>()
let scheduled = false
let now: () => number = () => Date.now()

const keyOf = (workspaceId: string, rootPath: string, relativePath: string): string => `${workspaceId}\u0000${rootPath}\u0000${relativePath}`

function remember(key: string, kind: FileProbeKind): void {
  cache.delete(key)
  if (cache.size >= FILE_PROBE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, { kind, at: now() })
}

/** The kind already known for a path, without a call; undefined when it has to be asked. */
export function knownFileKind(workspaceId: string, rootPath: string, relativePath: string): FileProbeKind | undefined {
  const key = keyOf(workspaceId, rootPath, relativePath)
  const hit = cache.get(key)
  if (!hit) return undefined
  if (now() - hit.at >= FILE_PROBE_TTL_MS) { cache.delete(key); return undefined }
  cache.delete(key)
  cache.set(key, hit)
  return hit.kind
}

async function flush(): Promise<void> {
  scheduled = false
  const current = batches
  batches = new Map()
  const probe = window.oxe?.fs?.probePaths
  for (const batch of current.values()) {
    const paths = [...batch.waiters.keys()]
    for (let start = 0; start < paths.length; start += FILE_PROBE_MAX_PATHS) {
      const slice = paths.slice(start, start + FILE_PROBE_MAX_PATHS)
      let kinds: Array<FileProbeKind | null>
      try {
        kinds = typeof probe === 'function'
          ? await probe({ workspaceId: batch.workspaceId, rootPath: batch.rootPath, relativePaths: slice })
          : slice.map(() => null)
      } catch {
        // The root itself was refused (an unknown workspace): unknown, not missing, and not kept.
        kinds = slice.map(() => null)
      }
      slice.forEach((path, index) => {
        const kind = kinds[index] ?? null
        if (kind) remember(keyOf(batch.workspaceId, batch.rootPath, path), kind)
        for (const resolve of batch.waiters.get(path) ?? []) resolve(kind)
      })
    }
  }
}

/**
 * What is at `relativePath` under the root, or null when it cannot be known (no probe in this window, or the root was
 * refused). Never rejects. `fresh` skips a kept answer (a person's click asks the disk again) but still shares a call.
 */
export function probeFileKind(workspaceId: string, rootPath: string, relativePath: string, options: { fresh?: boolean } = {}): Promise<FileProbeKind | null> {
  const known = options.fresh ? undefined : knownFileKind(workspaceId, rootPath, relativePath)
  if (known) return Promise.resolve(known)
  const key = keyOf(workspaceId, rootPath, relativePath)
  const pending = inflight.get(key)
  if (pending) return pending
  const batchKey = `${workspaceId}\u0000${rootPath}`
  let batch = batches.get(batchKey)
  if (!batch) { batch = { workspaceId, rootPath, waiters: new Map() }; batches.set(batchKey, batch) }
  const waiters = batch.waiters.get(relativePath) ?? []
  batch.waiters.set(relativePath, waiters)
  const task = new Promise<FileProbeKind | null>(resolve => waiters.push(resolve)).finally(() => inflight.delete(key))
  inflight.set(key, task)
  if (!scheduled) {
    scheduled = true
    // A macrotask, so every path a link provider asks for in this turn (its microtasks included) shares the call.
    setTimeout(() => { void flush() }, 0)
  }
  return task
}

/** Tests: forget every answer and use `clock` for the TTL. */
export function resetFileProbeForTest(clock?: () => number): void {
  cache.clear()
  inflight.clear()
  batches = new Map()
  scheduled = false
  now = clock ?? (() => Date.now())
}
