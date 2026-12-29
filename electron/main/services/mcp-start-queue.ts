// A bulk health check must not spawn an unbounded set of package runners
// (or occupy the last slot while waiting for interactive OAuth).
const CONCURRENT = 3
const MAX_WAITING = 32
const WAIT_MS = 30_000

type Ticket = { probe: boolean; admit: () => void }
export class McpStartBusy extends Error {}

/** One ticket per cold connection, never per tool call. FIFO among eligible starts. */
export class McpStartQueue {
  private active = 0
  private readonly waiting = new Map<AbortSignal, Ticket>()

  promote(signal: AbortSignal): void {
    const ticket = this.waiting.get(signal)
    if (!ticket) return
    ticket.probe = false
    this.drain()
  }

  async run<T>(signal: AbortSignal, probe: boolean, start: () => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    await this.acquire(signal, probe)
    try {
      // The manager registers the shared promise before any health event can re-enter.
      signal.throwIfAborted()
      return await start()
    } finally {
      this.active--
      this.drain()
    }
  }

  private acquire(signal: AbortSignal, probe: boolean): Promise<void> {
    if (this.active < (probe ? CONCURRENT - 1 : CONCURRENT)) {
      this.active++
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
      const abort = () => finish(signal.reason)
      const deadline = setTimeout(() => finish(new McpStartBusy('MCP startup queue timed out')), WAIT_MS)
      deadline.unref()
      signal.addEventListener('abort', abort, { once: true })
      this.waiting.set(signal, { probe, admit: () => finish() })
    })
  }

  private drain(): void {
    for (const ticket of this.waiting.values()) {
      if (this.active >= CONCURRENT) break
      if (ticket.probe && this.active === CONCURRENT - 1) continue
      this.active++
      ticket.admit()
    }
  }
}
