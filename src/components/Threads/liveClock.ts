import { visibleInterval } from './visibleInterval'
import { useSyncExternalStore } from 'react'
import { i18n } from '../../i18n'

/**
 * One shared one-second tick for every live clock of the conversation (OXE-532): the running command rows and the
 * activity card read the same `now`, so ten running rows cost one timer, not ten. The timer runs only while a clock
 * is mounted.
 */
const listeners = new Set<() => void>()
let now = Date.now()
let timer: (() => void) | undefined

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (timer === undefined) {
    now = Date.now()
    timer = visibleInterval(() => {
      now = Date.now()
      for (const notify of listeners) notify()
    }, 1_000)
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size && timer !== undefined) { timer(); timer = undefined }
  }
}

/** The last tick; with no clock mounted, the time of the first read in the last second (stable within a render). */
function read(): number {
  const current = Date.now()
  // An idle clock can outlive a wall-clock adjustment between conversations.
  if (current < now || (timer === undefined && current - now >= 1_000)) now = current
  return now
}

const still = (): (() => void) => () => undefined

// A signal may have arrived since the last shared tick. Sample once for
// this render, keeping repeated React snapshot reads stable without polling.
function signalReader() {
  let sampled: number | undefined
  return () => (sampled ??= Date.now())
}

/** Date.now(), refreshed once a second while `live` is true, from the shared tick. */
export function useLiveNow(live = true): number {
  return useSyncExternalStore(live ? subscribe : still, live ? read : signalReader())
}

/** "45s", "2m 14s" (en) / "45 s", "2 min 14 s" (pt-BR): the live clocks' wording. */
export function formatLiveDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000))
  return seconds < 60 ? i18n.t('thread:live.seconds', { seconds }) : i18n.t('thread:live.minutes', { minutes: Math.floor(seconds / 60), seconds: String(seconds % 60).padStart(2, '0') })
}
