import { Worker } from 'node:worker_threads'
import type { SessionSearchInput, SessionSearchResult } from '../../../../shared/types/session-search'
import type { TranscriptSource } from './index'
import { discoverTranscriptsNative } from './native'

export type SearchRequest =
  | { type: 'search'; id: number; input: SessionSearchInput }
  | { type: 'sources'; files?: TranscriptSource[] }
  | { type: 'close' }
export type SearchResponse =
  | { type: 'discover' }
  | { type: 'result'; id: number; result?: SessionSearchResult }

interface Pending {
  resolve: (value: SessionSearchResult) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

/** Only one owner of session-search.sqlite3, including while retiring a worker. */
export class SessionSearchClient {
  private worker?: Worker
  private stopping?: Promise<void>
  private closed = false
  private idle?: NodeJS.Timeout
  private sequence = 0
  private readonly pending = new Map<number, Pending>()

  constructor(private readonly script: string, private readonly file: string,
    private readonly discover: () => Promise<TranscriptSource[] | undefined> = discoverTranscriptsNative) {}

  async search(input: SessionSearchInput): Promise<SessionSearchResult> {
    if (this.stopping) await this.stopping
    if (this.closed) throw Error('Session search closed')
    if (this.pending.size >= 16) throw Error('Session search busy')
    clearTimeout(this.idle)
    const worker = this.worker ?? this.start()
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { void this.stop(worker, true) }, 30_000)
      this.pending.set(id, { resolve, reject, timer })
      try { worker.postMessage({ type: 'search', id, input } satisfies SearchRequest) }
      catch { void this.stop(worker, true) }
    })
  }

  async close(): Promise<void> {
    this.closed = true
    if (this.worker) await this.stop(this.worker)
    else await this.stopping
  }

  private start(): Worker {
    const worker = new Worker(this.script, { workerData: this.file })
    this.worker = worker
    worker.on('message', (msg: SearchResponse) => {
      if (worker !== this.worker) return
      if (msg.type === 'discover') {
        void this.discover().catch(() => undefined).then(files => {
          if (worker === this.worker) worker.postMessage({ type: 'sources', files } satisfies SearchRequest)
        }).catch(() => this.stop(worker, true))
        return
      }
      const item = this.pending.get(msg.id)
      if (!item) return
      clearTimeout(item.timer)
      this.pending.delete(msg.id)
      if (msg.result) item.resolve(msg.result)
      else item.reject(Error('Session search failed'))
      if (!this.pending.size) {
        this.idle = setTimeout(() => { void this.stop(worker) }, 60_000).unref()
      }
    })
    worker.once('error', () => { void this.stop(worker, true) })
    worker.once('exit', () => {
      if (worker === this.worker) this.detach()
    })
    return worker
  }

  private detach(): void {
    this.worker = undefined
    clearTimeout(this.idle)
    for (const item of this.pending.values()) {
      clearTimeout(item.timer)
      item.reject(Error('Session search interrupted'))
    }
    this.pending.clear()
  }

  private stop(worker: Worker, force = false): Promise<void> {
    if (worker !== this.worker) return this.stopping ?? Promise.resolve()
    this.detach()
    this.stopping = new Promise<void>(resolve => {
      const timer = setTimeout(() => { void worker.terminate() }, 2000)
      worker.once('exit', () => { clearTimeout(timer); resolve() })
      if (force) void worker.terminate()
      else worker.postMessage({ type: 'close' } satisfies SearchRequest)
    }).finally(() => { this.stopping = undefined })
    return this.stopping
  }
}
