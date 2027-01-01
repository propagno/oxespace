// A clean launcher exit does not establish that the daemon acknowledged
// shutdown. Preserve a local timeout even when disposal then rejects the RPC.
export type DaemonQuit = 'unobserved' | 'requested' | 'replied' | 'confirmed' | 'timeout' | 'error' | 'incomplete'

export function daemonQuit(state: DaemonQuit, line: string): DaemonQuit {
  if (!line.startsWith('[quit] {')) return state
  let phase: unknown
  try { phase = JSON.parse(line.slice(7))?.phase } catch { return state }
  if (phase === 'daemon-timeout' || state === 'timeout') return 'timeout'
  if (phase === 'daemon-error' || state === 'error') return 'error'
  if (phase === 'daemon-request') return state === 'unobserved' ? 'requested' : 'incomplete'
  if (phase === 'daemon-reply') return state === 'requested' ? 'replied' : 'incomplete'
  if (phase === 'daemon-detached') return state === 'replied' ? 'confirmed' : 'incomplete'
  return state
}

// A timer can fire late if the main loop is busy. Check the daemon budget
// against the main process monotonic clock, never stdout arrival times.
export function daemonTiming() {
  let start: number | undefined
  let ackMs: number | null = null, detachedMs: number | null = null
  // All spans use the main process clock. Its exit callback is not the OS exit time.
  const phases = new Map<string, number>()
  let lastPhase: string | undefined
  const allowed = new Set(['guard-hold', 'guard-cancel', 'guard-wait', 'request', 'terminal-start',
    'daemon-error', 'daemon-detached', 'terminal-end', 'sequence-start', 'exit-fallback', 'window-request', 'guard-proceed', 'probe', 'accepted', 'window-closed', 'daemon-request', 'shell-drain',
    'daemon-timeout', 'daemon-tail', 'daemon-reply', 'sequence-end', 'will-quit', 'app-quit', 'process-exit'])
  let acceptedEpoch: number | undefined, exitEpoch: number | undefined
  let native: { stopMs: number; releaseMs: number } | undefined
  const elapsed = (from: string, to: string) => {
    const a = phases.get(from), b = phases.get(to)
    return a === undefined || b === undefined || b < a ? null : b - a
  }
  return {
    observe(line: string) {
      if (!line.startsWith('[quit] {')) return
      let mark: { phase?: string; atMs?: number; epochMs?: number; stopMs?: number; releaseMs?: number }
      try { mark = JSON.parse(line.slice(7)) } catch { return }
      const at = mark.atMs
      if (at === undefined || !Number.isSafeInteger(at) || at < 0) return
      if (!mark.phase || !allowed.has(mark.phase)) return
      lastPhase = mark.phase
      if (!phases.has(mark.phase)) {
        phases.set(mark.phase, at)
        if (mark.epochMs !== undefined && Number.isSafeInteger(mark.epochMs) && mark.epochMs > 0) {
          if (mark.phase === 'accepted') acceptedEpoch = mark.epochMs
          if (mark.phase === 'process-exit' && acceptedEpoch !== undefined) {
            const span = elapsed('accepted', 'process-exit')
            const wall = mark.epochMs - acceptedEpoch
            if (span !== null && wall >= 0 && Math.abs(wall - span) < 25) exitEpoch = mark.epochMs
          }
        }
      }
      if (mark.phase === 'daemon-request') start = at
      if (start === undefined || at < start) return
      if (mark.phase === 'daemon-reply') {
        ackMs = at - start
        const { stopMs, releaseMs } = mark
        native = stopMs !== undefined && releaseMs !== undefined && Number.isSafeInteger(stopMs) &&
          Number.isSafeInteger(releaseMs) && stopMs >= 0 && releaseMs >= 0 ? { stopMs, releaseMs } : undefined
      }
      if (mark.phase === 'daemon-detached' && ackMs !== null && at - start >= ackMs) detachedMs = at - start
    },
    result: () => ({
      ackMs, detachedMs,
      ...(phases.has('daemon-tail') ? { tail: {
        drainMs: elapsed('daemon-request', 'shell-drain'),
        startMs: elapsed('daemon-request', 'daemon-tail')
      } } : {})
    }),
    // The OS close path can close the window before Electron emits before-quit.
    // Keep it separate from the injected probe and the OS process clock.
    lastPhase: () => lastPhase ?? 'unobserved',
    exitEpoch: () => exitEpoch,
    windowSpans: () => ({
      ...(phases.has('will-quit') || phases.has('process-exit') ? {
        endToWillQuitMs: elapsed('sequence-end', 'will-quit'),
        willQuitToAppQuitMs: elapsed('will-quit', 'app-quit'),
        appQuitToExitMs: elapsed('app-quit', 'process-exit')
      } : {}),
      ...native,
      guardMs: elapsed('window-request', 'guard-proceed'),
      windowMs: elapsed('guard-proceed', 'window-closed'),
      toAcceptedMs: elapsed('window-request', 'accepted'),
      toDaemonMs: elapsed('accepted', 'daemon-request'),
      drainMs: elapsed('daemon-request', 'shell-drain'),
      afterReplyMs: elapsed('daemon-reply', 'sequence-end'),
      acceptedToEndMs: elapsed('accepted', 'sequence-end')
    }),
    spans: () => ({
      acceptMs: elapsed('probe', 'accepted'),
      windowMs: elapsed('accepted', 'window-closed'),
      drainMs: elapsed('daemon-request', 'shell-drain'),
      timeoutMs: elapsed('daemon-request', 'daemon-timeout'),
      afterDrainToReplyMs: elapsed('shell-drain', 'daemon-reply'),
      afterDrainToTimeoutMs: elapsed('shell-drain', 'daemon-timeout'),
      sequenceEndMs: elapsed('probe', 'sequence-end')
    })
  }
}

// stdout is a byte stream. A write may contain half a mark or several lines.
// Discard oversized lines up to the next LF instead of retaining arbitrary output.
export function quitLines(onLine: (line: string) => void): (chunk: Buffer) => void {
  const limit = 2048
  let pending = ''
  let discard = false
  return chunk => {
    let start = 0
    while (start < chunk.length) {
      const lf = chunk.indexOf(10, start)
      const end = lf < 0 ? chunk.length : lf
      if (pending.length + end - start > limit) discard = true
      if (!discard) pending += chunk.toString('latin1', start, end)
      if (lf < 0) return
      if (!discard && pending.startsWith('[quit] ')) onLine(pending.replace(/\r$/, ''))
      pending = ''
      discard = false
      start = lf + 1
    }
  }
}
