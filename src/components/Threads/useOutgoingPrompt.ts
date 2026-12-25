import { useEffect, useMemo, useRef, useState } from 'react'
import type { ThreadAttachment, ThreadEvent } from '../../../shared/types/thread'
import type { ThreadTimelineItem } from './threadTimelineModel'

interface Preview {
  text: string
  attachments: ThreadAttachment[]
  known: Set<string>
}
type Submission = { threadId: string; key: string } & (
  { preview: Preview; confirmed?: never } | { confirmed: string; preview?: never }
)

function matches(preview: Preview, event: ThreadEvent | ThreadTimelineItem['event']) {
  return event.type === 'message' && event.role === 'user' && !preview.known.has(event.id) &&
    preview.text.trim() === event.text.trim()
}

function project(current: Submission | undefined, rows: ThreadTimelineItem[]) {
  if (!current) return { rows }
  const { preview, confirmed, key } = current
  if (!preview) return { rows, alias: { rowKey: confirmed, key } }
  for (let i = rows.length - 1; i >= 0; --i) {
    const { event } = rows[i]
    if (!matches(preview, event)) continue
    return { rows, alias: { rowKey: rows[i].key, key } }
  }
  const event: ThreadEvent = { type: 'message', role: 'user', id: key, text: preview.text, attachments: preview.attachments }
  const row: ThreadTimelineItem = {
    event, key, preview: true, turnId: key, turnEvents: [event],
    active: true, firstInTurn: true, lastInTurn: true
  }
  return { rows: [...rows, row], preview: true }
}

// This row is for presentation only. Keep it out of persisted events, provider
// history, search, navigation and replay. An IPC receipt is not a painted row.
export function useOutgoingPrompt(threadId: string | undefined, rows: ThreadTimelineItem[], pending: boolean) {
  const [submission, setSubmission] = useState<Submission>()
  const serial = useRef(0)
  const current = submission?.threadId === threadId ? submission : undefined
  const projection = useMemo(() => project(current, rows), [current, rows])
  const confirmed = projection.alias?.rowKey

  // Release the draft and old IDs before committing the canonical row.
  if (submission && !current) setSubmission(undefined)
  else if (current?.preview && confirmed) setSubmission({ threadId: current.threadId, key: current.key, confirmed })

  useEffect(() => {
    if (!current?.preview || pending) return
    // Stale reads cannot keep a phantom in the timeline indefinitely. Never retry a send here.
    const timer = window.setTimeout(() => setSubmission(value => value === current ? undefined : value), 10_000)
    return () => window.clearTimeout(timer)
  }, [current, pending])

  function begin(id: string, text: string, attachments: ThreadAttachment[], events: ThreadEvent[]) {
    const key = 'local-prompt:' + ++serial.current
    const known = new Set<string>()
    for (const event of events) if (event.type === 'message' && event.role === 'user') known.add(event.id)
    const preview = { text, attachments, known }
    setSubmission({ threadId: id, key, preview })
    return {
      discard: () => setSubmission(value => value?.key === key ? undefined : value),
      received: (latest: ThreadEvent[]) => latest !== events && latest.some(event => matches(preview, event))
    }
  }
  return { begin, mountAlias: projection.alias, visibleRows: projection.rows, pendingMessage: Boolean(projection.preview) }
}
