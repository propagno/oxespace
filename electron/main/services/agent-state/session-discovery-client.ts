import { Worker } from 'node:worker_threads'
import { discoverPaneProviderSession, type DiscoveredPaneSession, type PaneSessionDiscoveryInput } from './pane-session-resolver'

const REQUEST_TIMEOUT_MS = 20_000

/**
 * OXE-548 · Runs discoverPaneProviderSession in one lazy worker thread (out/main/session-discovery-worker.js), so the
 * scan of an agent's session folders never holds the main loop. A worker that cannot start or keeps failing is let
 * go, and the look then runs in-process as before: slower for the loop, never lost.
 */
export class SessionDiscoveryClient {
  private worker?: Worker
  private broken = false
  private sequence = 0
  private readonly pending = new Map<number, { resolve: (value: DiscoveredPaneSession | null) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()

  constructor(private readonly path: string, private readonly createWorker: (path: string) => Worker = path => new Worker(path, { resourceLimits: { maxOldGenerationSizeMb: 96 } })) {}

  discover = async (input: PaneSessionDiscoveryInput): Promise<DiscoveredPaneSession | null> => {
    if (this.broken) return discoverPaneProviderSession(input)
    try {
      return await this.ask(input)
    } catch {
      return discoverPaneProviderSession(input)
    }
  }

  async close(): Promise<void> {
    this.broken = true
    await this.reset('Session discovery closed')
  }

  private ask(input: PaneSessionDiscoveryInput): Promise<DiscoveredPaneSession | null> {
    const diag = globalThis as unknown as { __oxeDiag?: Record<string, number> }; diag.__oxeDiag ??= {}; diag.__oxeDiag.discoveryAsks = (diag.__oxeDiag.discoveryAsks ?? 0) + 1 // OXE-576 scratch
    const worker = this.worker ?? this.start()
    const requestId = ++this.sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { void this.reset('Session discovery timed out') }, REQUEST_TIMEOUT_MS)
      timer.unref?.()
      this.pending.set(requestId, { resolve, reject, timer })
      try { worker.postMessage({ requestId, input }) } catch (error) {
        clearTimeout(timer); this.pending.delete(requestId)
        reject(error instanceof Error ? error : Error('Session discovery request could not be sent'))
      }
    })
  }

  private start(): Worker {
    let worker: Worker
    try { worker = this.createWorker(this.path) } catch (error) { this.broken = true; throw error }
    { const diag = globalThis as unknown as { __oxeDiag?: Record<string, number> }; diag.__oxeDiag ??= {}; diag.__oxeDiag.discoveryWorkers = (diag.__oxeDiag.discoveryWorkers ?? 0) + 1 } // OXE-576 scratch
    worker.unref?.()
    this.worker = worker
    worker.on('message', (message: { requestId: number; result?: DiscoveredPaneSession | null; error?: string }) => {
      const request = this.pending.get(message.requestId)
      if (!request) return
      clearTimeout(request.timer); this.pending.delete(message.requestId)
      if (message.error) request.reject(Error(message.error))
      else request.resolve(message.result ?? null)
    })
    // A worker that dies is not restarted: the look runs in-process from then on.
    worker.on('error', () => { if (this.worker === worker) { this.broken = true; void this.reset('Session discovery stopped') } })
    worker.on('exit', () => { if (this.worker === worker) { this.broken = true; void this.reset('Session discovery exited') } })
    return worker
  }

  private async reset(reason: string): Promise<void> {
    const worker = this.worker
    this.worker = undefined
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(Error(reason)) }
    this.pending.clear()
    await worker?.terminate().catch(() => undefined)
  }
}
