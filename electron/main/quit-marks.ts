// Same monotonic time origin throughout the Electron main process. Never include
// an error, a command, a descriptor or an arbitrary daemon field in the trace.
type Phase =
  | 'window-request' | 'request' | 'guard-wait' | 'guard-hold' | 'guard-cancel' | 'guard-proceed' | 'accepted' | 'window-close' | 'window-closed'
  | 'guard-idle' | 'guard-lookup' | 'guard-recheck'
  | 'terminal-start' | 'shell-drain' | 'terminal-end'
  | 'daemon-request' | 'daemon-tail' | 'daemon-reply' | 'daemon-error' | 'daemon-timeout' | 'daemon-detached'
  | 'will-quit' | 'app-quit' | 'process-exit'
  | 'sequence-start' | 'sequence-end' | 'exit-fallback'

export function quitMark(phase: Phase, timing?: unknown): void {
  if (process.env.OXESPACE_QUIT_TRACE !== '1') return
  try {
    const mark = { phase, atMs: Math.round(performance.now()),
      ...((phase === 'accepted' || phase === 'process-exit') ? { epochMs: Date.now() } : {}) }
    const values = timing as { stopMs?: unknown; releaseMs?: unknown } | undefined
    const duration = (value: unknown): value is number =>
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    const spans = phase === 'daemon-reply' && duration(values?.stopMs) && duration(values?.releaseMs)
      ? { stopMs: values.stopMs, releaseMs: values.releaseMs } : {}
    console.info('[quit] ' + JSON.stringify({ ...mark, ...spans }))
  } catch { /* a closed console must never affect quit */ }
}
