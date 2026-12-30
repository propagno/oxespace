import { EventEmitter } from 'node:events'
import type { InternalMcpWebPreviewEvent } from '../../../shared/types/mcp-internal'

/** Where an owner's page is in its load; null when the owner's preview is not on that URL. Never what the page holds. */
export type PreviewLoadState = 'loaded' | 'failed' | 'loading' | null
type PreviewLoadProbe = (ownerKey: string, url: string) => PreviewLoadState | Promise<PreviewLoadState>

/** Maximum page wait after approval, bounded by the bridge deadline. */
export const PREVIEW_LOAD_WAIT_MS = 8_000
const POLL_MS = 150
/** A failure already there when the wait starts may be the last attempt's: the window gets this long to start again. */
const STALE_FAILURE_MS = 750

/**
 * Minimal in-memory bus that the `oxespace_open_web_preview` tool writes to.
 * Renderer subscribes via IPC and the matching workspace's WebPreview panel
 * updates its URL. No persistence — events are fire-and-forget; `confirmLoad`
 * asks the probe afterwards whether the page got there. The bridge
 * is per-workspace so the workspaceId in the event is always the bridge's
 * own scope; cross-workspace previews aren't possible in v1.
 */
export class WebPreviewBus extends EventEmitter {
  /** Main only. Never send an existing page's path, query or hash to the caller. */
  projectTab?: (workspaceId: string, owner: import('../services/execution-registry').ExecutionOwner) =>
    Promise<{ state: 'closed' | 'blocked' } | { state: 'active'; href: string; fromDevServer?: boolean; assisted?: boolean; external?: boolean }>

  constructor(private readonly probe?: PreviewLoadProbe) {
    super()
  }

  emitPreview(event: InternalMcpWebPreviewEvent): void {
    this.emit('preview', event)
  }

  /** Waits until the owner's page loaded or failed. Without a probe nothing can be confirmed, so it does not wait. */
  async confirmLoad(ownerKey: string, url: string, timeoutMs = PREVIEW_LOAD_WAIT_MS, signal?: AbortSignal): Promise<'loaded' | 'failed' | 'timeout'> {
    const probe = this.probe
    if (!probe || signal?.aborted || timeoutMs <= 0) return 'timeout'
    const startedAt = Date.now()
    // The deadline also covers the probe itself. A late response cannot
    // restart polling or confirm a page after the caller disconnected.
    return new Promise(resolve => {
      let attemptSeen = false
      let settled = false
      let retry: ReturnType<typeof setTimeout> | undefined
      const finish = (result: 'loaded' | 'failed' | 'timeout'): void => {
        if (settled) return
        settled = true
        clearTimeout(retry)
        clearTimeout(deadline)
        signal?.removeEventListener('abort', stop)
        resolve(result)
      }
      const stop = (): void => finish('timeout')
      const deadline = setTimeout(stop, timeoutMs)
      signal?.addEventListener('abort', stop, { once: true })
      const poll = async (): Promise<void> => {
        if (settled) return
        let state: PreviewLoadState
        try { state = await probe(ownerKey, url) } catch { return stop() }
        if (settled) return
        const waited = Date.now() - startedAt
        if (waited >= timeoutMs) return stop()
        if (state === 'loaded') return finish('loaded')
        if (state !== 'failed') attemptSeen = true
        else if (attemptSeen || waited >= STALE_FAILURE_MS) return finish('failed')
        retry = setTimeout(poll, POLL_MS)
      }
      void poll()
    })
  }

  subscribe(listener: (event: InternalMcpWebPreviewEvent) => void): () => void {
    this.on('preview', listener)
    return () => { this.off('preview', listener) }
  }
}
