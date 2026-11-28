/** OXE-502: the integrity check in a worker thread, loaded on first use so the main entry does not carry it. */
import { Worker } from 'node:worker_threads'

const INTEGRITY_WORKER_TIMEOUT_MS = 120_000

/** One `quick_check` in out/main/integrity-worker.js, with its own read-only connection; the worker ends after it. */
export function integrityInWorker(script: string, databaseFile: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let worker: Worker
    try { worker = new Worker(script, { workerData: { path: databaseFile }, resourceLimits: { maxOldGenerationSizeMb: 64 } }) }
    catch (error) { reject(error instanceof Error ? error : Error(String(error))); return }
    const timer = setTimeout(() => { void worker.terminate(); reject(Error('The integrity check timed out')) }, INTEGRITY_WORKER_TIMEOUT_MS)
    timer.unref?.()
    worker.unref()
    worker.once('message', (message: { result?: unknown; error?: unknown }) => {
      clearTimeout(timer)
      void worker.terminate()
      if (typeof message?.result === 'string') resolve(message.result)
      else reject(Error(typeof message?.error === 'string' ? message.error : 'The integrity check failed'))
    })
    worker.once('error', (error) => { clearTimeout(timer); reject(error) })
  })
}
