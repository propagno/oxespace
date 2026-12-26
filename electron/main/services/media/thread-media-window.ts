import type { ThreadEvent } from '../../../../shared/types/thread'
import type { AppDatabase } from '../../db'
import { extractThreadMediaFromEvents, MEDIA_HINT } from './thread-media-index'

const MAX_THREADS = 8
const MAX_WINDOW_BYTES = 1024 * 1024

type Candidate = { event: ThreadEvent; revision: number; bytes: number }

interface MediaWindow {
  epoch: string
  revision: number
  candidates: Map<number, Candidate>
  result: ReturnType<typeof mediaResult>
}

// Only memoize hints from the journal, never filesystem state or access decisions.
function mediaResult(events: ThreadEvent[], cacheKey?: string) {
  let paths: string[] | undefined
  return {
    events, cacheKey,
    turnPaths: () => paths ??= extractThreadMediaFromEvents(events).turnPaths
  }
}

function mediaCandidate(data: string): ThreadEvent | undefined {
  let event: ThreadEvent
  try { event = JSON.parse(data) } catch { return }
  if (event?.type === 'message') {
    if (event.role === 'user') return { type: 'message', role: 'user', id: event.id, text: '', attachments: event.attachments }
    if (MEDIA_HINT.test(event.text)) return event
  }
  if (event?.type === 'tool' && (
    event.files?.some(file => MEDIA_HINT.test(file.path)) || MEDIA_HINT.test(event.detail) ||
    event.detail?.includes('\\u') || MEDIA_HINT.test(event.output ?? '')
  )) return event
}

export function createThreadMediaWindow(db: AppDatabase) {
  if (process.env.OXESPACE_DISABLE_INCREMENTAL_GALLERY === '1') {
    const allEvents = db.prepare('SELECT data_json FROM conversation_events WHERE thread_id = ? ORDER BY seq DESC LIMIT 200')
    return (threadId: string) => {
      const rows = allEvents.all(threadId) as { data_json: string }[]
      const events: ThreadEvent[] = []
      for (const row of rows.reverse()) {
        try { events.push(JSON.parse(row.data_json) as ThreadEvent) } catch { continue }
      }
      return mediaResult(events)
    }
  }
  const windows = new Map<string, MediaWindow>()
  const stamp = db.prepare('SELECT epoch, revision FROM conversation_threads WHERE id = ?')
  const tail = db.prepare(`
    SELECT seq, rev, CASE WHEN rev > ? THEN data_json END AS data
    FROM conversation_events WHERE thread_id = ? ORDER BY seq DESC LIMIT 200`)

  return (threadId: string) => {
    const cursor = stamp.get(threadId) as { epoch: string | null; revision: number } | undefined
    const cached = windows.get(threadId)
    windows.delete(threadId)
    if (!cursor) return null
    const previous = cursor.epoch && cached?.epoch === cursor.epoch && cached.revision <= cursor.revision ? cached : undefined
    if (previous?.revision === cursor.revision) {
      windows.set(threadId, previous)
      return previous.result
    }
    const candidates = new Map<number, Candidate>()
    const rows = tail.all(previous?.revision ?? -1, threadId) as { seq: number; rev: number; data: string | null }[]
    for (const row of rows.reverse()) {
      if (row.data === null) {
        const retained = previous?.candidates.get(row.seq)
        if (retained) candidates.set(row.seq, retained)
      } else {
        const event = mediaCandidate(row.data)
        if (event) candidates.set(row.seq, { event, revision: row.rev, bytes: Buffer.byteLength(row.data) })
      }
    }
    const entries = [...candidates.entries()]
    const cacheKey = cursor.epoch
      ? JSON.stringify([threadId, cursor.epoch, entries.map(([seq, entry]) => [seq, entry.revision])])
      : undefined
    const result = mediaResult(entries.map(([, entry]) => entry.event), cacheKey)
    if (cursor.epoch && entries.reduce((bytes, [, entry]) => bytes + entry.bytes, 0) <= MAX_WINDOW_BYTES) {
      windows.set(threadId, { epoch: cursor.epoch, revision: cursor.revision, candidates, result })
      if (windows.size > MAX_THREADS) windows.delete(windows.keys().next().value!)
    }
    return result
  }
}
