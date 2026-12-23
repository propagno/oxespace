import type { ThreadEvent, ThreadTurn } from '../../../shared/types/thread'
import { taskNotification } from '../../../shared/native-session-text'

export interface TurnWaterfall {
  prepMs?: number
  connectMs?: number
  dispatchMs?: number
  firstActivityMs?: number
  firstTextMs?: number
  compactionMs?: number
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

/** Wall time, so concurrent commands do not multiply the elapsed time. */
function coveredMs(intervals: [number, number][]): number | undefined {
  if (!intervals.length) return undefined
  let total = 0, end = -Infinity
  for (const [a, b] of intervals.sort((x, y) => x[0] - y[0])) {
    total += Math.max(0, b - Math.max(a, end))
    end = Math.max(end, b)
  }
  return total
}

export function computeTurnWaterfall(events: readonly ThreadEvent[], turn?: ThreadTurn): TurnWaterfall | null {
  let start = events.length
  while (start > 0) {
    const e = events[--start]
    if (e.type === 'message' && e.role === 'user' && e.phase !== 'steer' && !taskNotification(e.text)) {
      if (turn && e.id !== turn.id && e.turnId !== turn.id) return null
      break
    }
  }
  const tools: [number, number][] = [], compact: [number, number][] = []
  let prep: number | undefined, connect: number | undefined, accepted = turn?.acceptedAt
  let signal = turn?.firstTextAt ?? Infinity
  for (let i = start; i < events.length; i++) {
    const e = events[i]
    if (e.type === 'activity') {
      if (e.phase === 'preparing') prep ??= e.at
      if (e.phase === 'connecting') {
        connect ??= e.at
      }
      if (e.phase === 'reasoning' || e.phase === 'responding') signal = Math.min(signal, e.at)
    } else if (e.type === 'turn-accepted') accepted ??= e.at
    else if (e.type === 'reasoning') signal = Math.min(signal, e.startedAt)
    else if (e.type === 'tool' && e.startedAt !== undefined) {
      signal = Math.min(signal, e.startedAt)
      if (e.completedAt !== undefined && e.completedAt >= e.startedAt && e.state !== 'unknown') {
        const intervals = e.name === 'contextCompaction' ? compact : tools
        intervals.push([e.startedAt, e.completedAt])
      }
    }
  }
  const result: TurnWaterfall = {}
  function span(key: keyof TurnWaterfall, from?: number, to?: number) {
    if (from !== undefined && to !== undefined && Number.isFinite(to - from) && to >= from) result[key] = to - from
  }
  span('prepMs', prep, connect ?? accepted)
  span('connectMs', connect, accepted)
  span('dispatchMs', turn?.startedAt, turn?.dispatchedAt)
  const origin = turn?.startedAt ?? prep
  span('firstActivityMs', origin, signal)
  span('firstTextMs', origin, turn?.firstTextAt)
  span('toolsMs', 0, coveredMs(tools))
  span('compactionMs', 0, coveredMs(compact))
  span('totalMs', turn?.startedAt, turn?.completedAt)
  return Object.keys(result).length ? result : null
}
