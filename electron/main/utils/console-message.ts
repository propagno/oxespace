/**
 * OXE-545 · A `console-message` from a WebContents, read from the event object Electron passes (its only argument since
 * Electron 35). A listener that declares the old positional arguments (level, message, line, sourceId) makes Electron
 * print "'console-message' arguments are deprecated" on every launch, so listeners take one parameter and read it here.
 * `level` keeps the old numbers the callers compare against: 0 debug, 1 info, 2 warning, 3 error.
 */
export interface ConsoleMessage { level: 0 | 1 | 2 | 3; message: string; lineNumber: number; sourceId: string }

const LEVELS: Record<string, ConsoleMessage['level']> = { debug: 0, verbose: 0, info: 1, log: 1, warning: 2, warn: 2, error: 3 }

export function readConsoleMessage(event: unknown): ConsoleMessage {
  const details = (event && typeof event === 'object' ? event : {}) as { level?: unknown; message?: unknown; lineNumber?: unknown; sourceId?: unknown }
  const raw = details.level
  const level = typeof raw === 'number' && raw >= 0 && raw <= 3 ? Math.floor(raw) as ConsoleMessage['level'] : LEVELS[String(raw)] ?? 1
  const lineNumber = Number(details.lineNumber)
  return {
    level,
    message: typeof details.message === 'string' ? details.message : String(details.message ?? ''),
    lineNumber: Number.isFinite(lineNumber) ? lineNumber : 0,
    sourceId: typeof details.sourceId === 'string' ? details.sourceId : ''
  }
}
