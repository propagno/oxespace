const MAX_DURATION = 120_000

/** Bridge deadlines can shorten the server limit. Older bridges omit them. */
export function executionDuration(deadlineAt: unknown, now = Date.now()) {
  if (typeof deadlineAt !== 'number' || !Number.isSafeInteger(deadlineAt)) return MAX_DURATION
  return Math.max(0, Math.min(MAX_DURATION, deadlineAt - now))
}

/** Settle cancellation promptly, but count unfinished work against admission
 * until the adapter actually stops. Never cache a late completion. */
export function awaitExecution<T>(signal: AbortSignal, start: () => Promise<T>, detached: (work: Promise<unknown>) => void): Promise<T> {
  signal.throwIfAborted()
  const work = Promise.resolve(start())
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      detached(work)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
