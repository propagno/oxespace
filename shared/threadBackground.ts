import type { ConversationThread, ThreadEvent } from './types/thread'

export const STOP_ACK_RETRY_MS = 30_000

/** How long a background task may be reported as running without ever being reported finished. */
export const BACKGROUND_TRUST_MS = 2 * 60 * 60 * 1000

export function recentBackgroundSignal(signal: number | undefined, now: number): boolean {
  return signal !== undefined && signal >= 0 && signal <= now && now - signal < BACKGROUND_TRUST_MS
}

/** Reading a snapshot is not a fresh signal from an agent. */
export function activeBackgroundTask(event: ThreadEvent, now: number): boolean {
  return event.type === 'subagent' && event.state === 'running' && recentBackgroundSignal(event.signalAt ?? event.startedAt, now)
}

/** The background tasks still running, from the events; undefined when there are none. */
export function backgroundSummary(events: ThreadEvent[], now = Date.now()): ConversationThread['background'] {
  const summary = sessionBackground(events, now)
  return summary?.running ? { running: summary.running, since: summary.since } : undefined
}

/** Keep uncertainty after a refresh. An older sibling expiring must not
 * hide the remaining live tasks. Store timestamps only, never task payloads. */
export function sessionBackground(events: ThreadEvent[], now = Date.now()): ConversationThread['background'] {
  const signals: number[] = []
  let unconfirmed = false
  for (const event of events) {
    if (event.type !== 'subagent' || event.state !== 'running') continue
    const signal = event.signalAt ?? event.startedAt
    if (signal !== undefined && recentBackgroundSignal(signal, now)) signals.push(signal)
    else unconfirmed = true
  }
  if (!signals.length && !unconfirmed) return undefined
  return { running: signals.length, since: signals.length ? signals.reduce((a,b) => Math.min(a,b)) : 0,
    ...(signals.length > 1 ? { signals } : {}), ...(unconfirmed ? { unconfirmed } : {}) }
}

export function liveBackgroundCount(thread: Pick<ConversationThread, 'background'>, now: number): number {
  const summary = thread.background
  if (!summary?.running) return 0
  if (summary.signals) return summary.signals.reduce((count, at) => count + Number(recentBackgroundSignal(at, now)), 0)
  return recentBackgroundSignal(summary.since, now) ? summary.running : 0
}

/** True while a summary says background work runs and it is not too old to trust. */
export function backgroundRunning(thread: Pick<ConversationThread, 'background'>, now = Date.now()): boolean {
  return liveBackgroundCount(thread, now) > 0
}

/** Session activity is independent of the last turn's outcome. A request
 * takes priority even when it belongs to a child of a terminal turn. */
export function threadActivity(
  thread: Pick<ConversationThread, 'status' | 'background'>,
  now = Date.now(),
  pendingCount = 0
): 'attention' | 'running' | 'background' | 'idle' | 'failed' | 'interrupted' | 'unconfirmed' {
  if (pendingCount > 0 || thread.status === 'approval') return 'attention'
  if (thread.status === 'running') return 'running'
  if (backgroundRunning(thread, now)) return 'background'
  if (thread.status !== 'idle') return thread.status
  return thread.background?.running || thread.background?.unconfirmed ? 'unconfirmed' : 'idle'
}

/** Only live recipients of this task may receive a stop. Some adapters report
 * the task state without a per-recipient record. */
export function runningTaskTargets(task: Extract<ThreadEvent, { type: 'subagent' }>): string[] {
  if (task.state !== 'running') return []
  const states = new Map(task.agents.map(agent => [agent.threadId, agent.status]))
  return [...new Set(task.receiverThreadIds)].filter(id => {
    const state = states.get(id)
    return Boolean(id) && (state === undefined || state === 'pending' || state === 'running')
  })
}
