import type { ThreadPlaceDiff, ThreadPlaces } from '../../../shared/types/thread-places'
import type { PlacesBridge } from './placesModel'
import { observeWindowVisibility } from './visibleInterval'

export type ReadPlaceDiff = (id: string) => Promise<ThreadPlaceDiff | undefined>
type Reader = (places: Promise<ThreadPlaces>, diff: ReadPlaceDiff, signal: AbortSignal) => Promise<void>
interface Subscription { join: (read: Reader) => () => void }
const sessions = new WeakMap<PlacesBridge, Map<string, Subscription>>()

/**
 * One places read per bridge, conversation and refresh. A badge and the Changes
 * panel can share the same in-flight diff. No resolved Git data survives the batch.
 */
export function observePlaces(api: PlacesBridge, threadId: string, read: Reader): () => void {
  const list = api.places
  if (!list) return () => {}
  let threads = sessions.get(api)
  if (!threads) { threads = new Map(); sessions.set(api, threads) }
  const existing = threads.get(threadId)
  if (existing) return existing.join(read)

  const readers = new Map<Reader, AbortController>()
  let visible = false
  let busy = false
  let dirty = false
  const invalidate = () => {
    dirty = true
    if (!visible || busy || !readers.size) return
    busy = true
    // Allow sibling effects to register before starting a batch.
    void Promise.resolve().then(async () => {
      if (!visible || !readers.size) return
      dirty = false
      const places = Promise.resolve().then(() => list(threadId))
      const diffs = new Map<string, Promise<ThreadPlaceDiff | undefined>>()
      const diff: ReadPlaceDiff = id => {
        let pending = diffs.get(id)
        if (!pending) {
          pending = Promise.resolve(api.placeDiff?.(threadId, id))
          diffs.set(id, pending)
        }
        return pending
      }
      await Promise.allSettled(Array.from(readers, ([consume, controller]) => consume(places, diff, controller.signal)))
    }).finally(() => {
      busy = false
      if (dirty) invalidate()
    })
  }
  const offChange = api.onPlacesChanged?.(event => { if (event.threadId === threadId) invalidate() })
  const offVisibility = observeWindowVisibility(shown => {
    visible = shown
    if (shown) invalidate()
    else {
      for (const [reader, controller] of readers) {
        controller.abort()
        readers.set(reader, new AbortController())
      }
    }
  })
  const join = (reader: Reader) => {
    readers.set(reader, new AbortController())
    invalidate()
    return () => {
      readers.get(reader)?.abort()
      readers.delete(reader)
      if (readers.size) return
      threads.delete(threadId)
      offChange?.()
      offVisibility()
    }
  }
  threads.set(threadId, { join })
  return join(read)
}
