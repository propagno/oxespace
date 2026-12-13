import type { ConversationThread, ThreadEvent } from './types/thread'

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
  let running = 0, since = Infinity
  for (const event of events) {
    if (event.type !== 'subagent' || !activeBackgroundTask(event, now)) continue
    running += 1
    since = Math.min(since, event.signalAt ?? event.startedAt!)
  }
  return running ? { running, since } : undefined
}

/** True while a summary says background work runs and it is not too old to trust. */
export function backgroundRunning(thread: Pick<ConversationThread, 'background'>, now = Date.now()): boolean {
  return Boolean(thread.background?.running && recentBackgroundSignal(thread.background.since, now))
}
