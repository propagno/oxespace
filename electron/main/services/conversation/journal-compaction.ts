import { Worker } from 'node:worker_threads'
import { createHash } from 'node:crypto'
import { channel } from 'node:diagnostics_channel'
import type { AppDatabase } from '../../db'
import { lowHeadroom } from '../resource-pressure'

export interface PackedProjection {
  seq: number
  head: string
  digest: string
  data: Uint8Array
}

const diagnostics = channel('oxespace.chat.compaction')
const lanes = new WeakMap<AppDatabase, JournalLane>()

/** The writer owns retention. A stale worker cannot overwrite a rewind, a
 * deleted/recreated thread, a newer snapshot, or an uncommitted transaction. */
export function installProjection(db: AppDatabase, id: string, prior: number, result: PackedProjection): boolean {
  const { seq, head, digest, data } = result
  if (seq <= prior || !Number.isSafeInteger(seq) || !(data instanceof Uint8Array) ||
      createHash('sha256').update(data).digest('hex') !== digest) return false
  return db.transaction(() => {
    const latest = db.prepare('SELECT MAX(seq) FROM thread_execution_snapshots WHERE thread_id=?').pluck().get(id)
    if (latest !== prior) return false
    const anchor = db.prepare('SELECT digest FROM thread_execution_v3 WHERE thread_id=? AND seq=?').pluck().get(id, seq)
    if (anchor !== head) return false
    db.prepare('INSERT INTO thread_execution_snapshots(thread_id,seq,digest,data) VALUES (?,?,?,?)')
      .run(id, seq, digest, Buffer.from(data.buffer, data.byteOffset, data.byteLength))
    // Keep both bases and the entire tail needed to recover from a damaged newest base.
    db.prepare('DELETE FROM thread_execution_snapshots WHERE thread_id=? AND seq<?').run(id, prior)
    db.prepare('DELETE FROM thread_execution_v3 WHERE thread_id=? AND seq<?').run(id, prior)
    return true
  })()
}

// One job per database, no backlog. Failed work leaves the durable facts in
// place and the next checkpoint runs synchronously. No provider is replayed.
class JournalLane {
  private pending?: string
  private worker?: Worker
  private failed = false
  private closed = false
  constructor(private readonly db: AppDatabase, private readonly path: string) {}

  schedule(id: string, prior: number): boolean {
    if (this.closed || this.failed) return false
    if (this.pending !== undefined) return this.pending === id
    if (lowHeadroom()) return false
    this.pending = id
    // Open a read transaction only after the writer returns to the event loop.
    setImmediate(() => {
      if (this.closed) return
      try {
        const worker = new Worker(this.path, { workerData: { path: this.db.name, id },
          resourceLimits: { maxOldGenerationSizeMb: 192 } })
        this.worker = worker
        const timer = setTimeout(() => { void worker.terminate() }, 15_000)
        timer.unref()
        let outcome = 'failed'
        worker.once('message', (result: PackedProjection) => {
          if (this.closed || !this.db.open) return
          try { outcome = installProjection(this.db, id, prior, result) ? 'installed' : 'stale' }
          catch { /* An aborted transaction leaves the old snapshot and tail. */ }
        })
        worker.once('error', () => { outcome = 'failed' })
        worker.once('exit', () => {
          clearTimeout(timer)
          this.worker = undefined
          this.pending = undefined
          this.failed = outcome === 'failed'
          diagnostics.publish(outcome)
        })
      } catch {
        this.pending = undefined
        this.failed = true
        diagnostics.publish('failed')
      }
    })
    return true
  }

  close(): void {
    this.closed = true
    void this.worker?.terminate()
  }
}

export function enableJournalLane(db: AppDatabase, path: string): () => void {
  const lane = new JournalLane(db, path)
  lanes.get(db)?.close()
  lanes.set(db, lane)
  return () => {
    lane.close()
    if (lanes.get(db) === lane) lanes.delete(db)
  }
}

export function deferProjection(db: AppDatabase, id: string, prior: number, seq: number): boolean {
  const lane = lanes.get(db)
  if (!lane || seq - prior >= 1024) return false
  const count = db.prepare('SELECT COUNT(*) FROM thread_execution_v3 WHERE thread_id=? AND seq>? AND seq<=?')
    .pluck().get(id, prior, seq)
  if (count !== seq - prior) throw Error('Incomplete timeline checkpoint')
  return lane.schedule(id, prior)
}
