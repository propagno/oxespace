import { useSyncExternalStore } from 'react'
import { STOP_ACK_RETRY_MS } from '../../../shared/threadBackground'

// A renderer can show one occurrence in multiple places. Acknowledgements
// expire per target. Only runtime events decide the outcome of the task.
type StopState = 'sending' | 'requested' | 'failed'
type Entry = { state: StopState }
const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function publish() {
  for (const listener of listeners) listener()
}

export function useStopStates(keys: string[]) {
  const read = () => keys.map(key => entries.get(key)?.state ?? '').join('|')
  return useSyncExternalStore(subscribe, read).split('|')
}

export async function sendStop(key: string, send: () => Promise<void>) {
  const prior = entries.get(key)
  if (prior && prior.state !== 'failed') return
  const entry: Entry = { state: 'sending' }
  entries.set(key, entry)
  publish()
  try {
    await send()
    entry.state = 'requested'
  } catch {
    entry.state = 'failed'
  }
  publish()
  setTimeout(() => {
    if (entries.get(key) !== entry) return
    entries.delete(key)
    publish()
  }, STOP_ACK_RETRY_MS)
}
