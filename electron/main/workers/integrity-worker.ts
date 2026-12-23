/**
 * OXE-502: `PRAGMA quick_check` of the app database off Electron's main thread. It reads the whole file; on a heavy
 * profile that blocked the main process ~100 ms, and seconds while the disk was slow. One check per worker: a read-only
 * connection of its own (WAL lets it read beside the app's connection), the result posted back, the connection closed.
 */
import { createRequire } from 'node:module'
import { parentPort, workerData } from 'node:worker_threads'

type Statement = { pragma(source: string, options: { simple: true }): unknown; close(): void }
type SqliteConstructor = new (path: string, options: { readonly: true; fileMustExist: true }) => Statement

/** OXE-549: a 1 MB page-cache bound for this read-only connection; quick_check reads every page once. */
export const INTEGRITY_CACHE_KIB = 1024

/**
 * OXE-549: `quick_check` reads the whole file; with better-sqlite3's default page cache (16 MB) the connection kept up
 * to 16 MB while it read, in the main process's own address space (a worker thread), and the process kept ~5.5 MB of it
 * after the worker ended (Windows private bytes, release-gate 4-terminal session). A 1 MB cache reads the file the same.
 */
export function quickCheckWithSmallCache(db: Pick<Statement, 'pragma'>): string {
  db.pragma(`cache_size = -${INTEGRITY_CACHE_KIB}`, { simple: true })
  return String(db.pragma('quick_check', { simple: true }))
}

function run(): { result?: string; error?: string } {
  const path = (workerData as { path?: unknown } | null)?.path
  if (typeof path !== 'string' || !path) return { error: 'No database path' }
  let db: Statement | null = null
  try {
    const loaded = createRequire(import.meta.url)('better-sqlite3') as SqliteConstructor | { default: SqliteConstructor }
    const Database = typeof loaded === 'function' ? loaded : loaded.default
    db = new Database(path, { readonly: true, fileMustExist: true })
    return { result: quickCheckWithSmallCache(db) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  } finally {
    try { db?.close() } catch { /* closed */ }
  }
}

parentPort?.postMessage(run())
