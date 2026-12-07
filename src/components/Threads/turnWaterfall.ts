import type { ThreadEvent, ThreadTurn } from '../../../shared/types/thread'
import { taskNotification } from '../../../shared/native-session-text'

export interface TurnWaterfall {
  prepMs?: number
  connectMs?: number
  ttftMs?: number
  toolsMs?: number
  totalMs?: number
}

/** Formats milliseconds into compact human-readable timing (`240 ms`, `1.8 s`, `2m 5s`). */
export function formatWaterfallMs(ms: number): string {
  const clamped = Math.max(0, Math.round(ms))
  if (clamped < 1_000) return `${clamped} ms`
  if (clamped < 60_000) return `${(clamped / 1_000).toFixed(1)} s`
  const totalSec = Math.round(clamped / 1_000)
  const min = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  return sec > 0 ? `${min}m ${sec}s` : `${min}m`
}

/**
 * Pure local telemetry waterfall derived from the latest turn's recorded events:
 * - `prepMs`: `preparing` → `connecting` (Git/checkpoint/brief prep)
 * - `connectMs`: `connecting` → `turn-accepted` (adapter handshake)
 * - `ttftMs`: `turn-accepted` (or turn start) → first provider reasoning/tool/response signal
 * - `toolsMs`: aggregate duration of completed tool executions
 * - `totalMs`: overall turn duration
 */
export function computeTurnWaterfall(events: readonly ThreadEvent[], turn?: ThreadTurn): TurnWaterfall | null {
  let startIndex = -1
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    if (ev.type === 'message' && ev.role === 'user' && !taskNotification(ev.text)) {
      startIndex = i
      break
    }
  }
  const slice = startIndex >= 0 ? events.slice(startIndex + 1) : events
  if (!slice.length && !turn) return null

  let preparingAt: number | undefined
  let connectingAt: number | undefined
  let acceptedAt: number | undefined
  let firstOutputAt: number | undefined
  let toolsMs = 0
  let hasTools = false

  for (const ev of slice) {
    if (ev.type === 'activity') {
      if (ev.phase === 'preparing' && preparingAt === undefined) preparingAt = ev.at
      else if (ev.phase === 'connecting' && connectingAt === undefined) connectingAt = ev.at
      else if ((ev.phase === 'responding' || ev.phase === 'reasoning') && firstOutputAt === undefined) firstOutputAt = ev.at
    } else if (ev.type === 'turn-accepted' && acceptedAt === undefined) {
      acceptedAt = ev.at
    } else if (ev.type === 'reasoning' && firstOutputAt === undefined) {
      firstOutputAt = ev.startedAt
    } else if (ev.type === 'tool') {
      if (firstOutputAt === undefined && ev.startedAt !== undefined) firstOutputAt = ev.startedAt
      if (ev.startedAt !== undefined && ev.completedAt !== undefined && ev.completedAt >= ev.startedAt) {
        toolsMs += ev.completedAt - ev.startedAt
        hasTools = true
      }
    }
  }

  const baseStart = turn?.startedAt ?? preparingAt
  const prepMs = preparingAt !== undefined && (connectingAt ?? acceptedAt) !== undefined
    ? Math.max(0, (connectingAt ?? acceptedAt)! - preparingAt)
    : undefined
  const connectMs = connectingAt !== undefined && acceptedAt !== undefined
    ? Math.max(0, acceptedAt - connectingAt)
    : undefined
  const ttftBase = acceptedAt ?? connectingAt ?? baseStart
  const ttftMs = ttftBase !== undefined && firstOutputAt !== undefined && firstOutputAt >= ttftBase
    ? firstOutputAt - ttftBase
    : undefined
  const totalMs = turn?.startedAt !== undefined && turn?.completedAt !== undefined && turn.completedAt >= turn.startedAt
    ? turn.completedAt - turn.startedAt
    : undefined

  if (prepMs === undefined && connectMs === undefined && ttftMs === undefined && !hasTools && totalMs === undefined) {
    return null
  }
  return {
    ...(prepMs !== undefined ? { prepMs } : {}),
    ...(connectMs !== undefined ? { connectMs } : {}),
    ...(ttftMs !== undefined ? { ttftMs } : {}),
    ...(hasTools ? { toolsMs } : {}),
    ...(totalMs !== undefined ? { totalMs } : {})
  }
}
