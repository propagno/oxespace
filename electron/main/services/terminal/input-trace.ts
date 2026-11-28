/**
 * OXE-512 · DIAGNOSTIC ONLY, off unless OXESPACE_INPUT_TRACE=1: timestamps along a key's path in the main process
 * (IPC receive, attach/resize, data back from the PTY host, and the PTY host's own marks it forwards), kept in
 * `globalThis.__oxeInputTrace` for a probe to read with app.evaluate. Removed before the card closes.
 */
export type InputTraceEntry = Record<string, unknown>

const store: InputTraceEntry[] | null = process.env.OXESPACE_INPUT_TRACE === '1' ? [] : null
if (store) (globalThis as { __oxeInputTrace?: InputTraceEntry[] }).__oxeInputTrace = store

export const inputTraceOn = store !== null

export function traceInput(entry: InputTraceEntry): void {
  if (!store) return
  store.push({ ...entry, at: performance.timeOrigin + performance.now() })
  if (store.length > 40_000) store.splice(0, 10_000)
}
