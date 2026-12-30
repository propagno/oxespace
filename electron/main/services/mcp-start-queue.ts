// A bulk health check must not spawn an unbounded set of package runners
// (or occupy the last slot while waiting for interactive OAuth).
const CONCURRENT = 3
const MAX_WAITING = 32
const WAIT_MS = 30_000

// Scope admission only. Authorization, headers, client and tools remain per server.
// Query strings, fragments and URL credentials never enter the queue key.
export function remoteStartKey(address: string): string | undefined {
  try {
    const url = new URL(address)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin + url.pathname : undefined
  } catch { return undefined } // Existing transport validation reports malformed URLs.
}

type Ticket = { probe: boolean; destination?: string; admit: () => void }
export class McpStartBusy extends Error {}

/** One ticket per cold connection, never per tool call. FIFO among eligible starts. */
export class McpStartQueue {
  private active = 0
  private readonly loading = new Set<string>()
  private readonly waiting = new Map<AbortSignal, Ticket>()

  promote(signal: AbortSignal): void {
    const ticket = this.waiting.get(signal)
    if (!ticket) return
    ticket.probe = false
    this.drain()
  }

  async run<T>(signal: AbortSignal, probe: boolean, start: () => Promise<T>, destination?: string): Promise<T> {
    signal.throwIfAborted()
    await this.acquire(signal, probe, destination)
    try {
      // The manager registers the shared promise before any health event can re-enter.
      signal.throwIfAborted()
      return await start()
    } finally {
      if (destination) this.loading.delete(destination)
      this.active--
      this.drain()
    }
  }

  private reserve(probe: boolean, destination?: string): boolean {
    if (this.active >= (probe ? CONCURRENT - 1 : CONCURRENT) || (destination && this.loading.has(destination))) return false
    this.active++
    if (destination) this.loading.add(destination)
    return true
  }

  private acquire(signal: AbortSignal, probe: boolean, destination?: string): Promise<void> {
    if (this.reserve(probe, destination)) {
      return Promise.resolve()
    }
    if (this.waiting.size >= (probe ? MAX_WAITING - 1 : MAX_WAITING)) throw new McpStartBusy('MCP startup queue full')
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(deadline)
        signal.removeEventListener('abort', abort)
        this.waiting.delete(signal)
        if (error) reject(error)
        else resolve()
      }
      const abort = () => finish(signal.reason || new Error('MCP startup aborted'))
      const deadline = setTimeout(() => finish(new McpStartBusy('MCP startup queue timed out')), WAIT_MS)
      deadline.unref()
      signal.addEventListener('abort', abort, { once: true })
      this.waiting.set(signal, { probe, destination, admit: () => finish() })
    })
  }

  private drain(): void {
    for (const ticket of this.waiting.values()) {
      if (this.active >= CONCURRENT) break
      if (this.reserve(ticket.probe, ticket.destination)) ticket.admit()
    }
  }
}
