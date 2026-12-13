import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { McpThreadEvent } from '../../../shared/types/agent-activity'
import type { ThreadEvent } from '../../../shared/types/thread'
import { ThreadActivityGroup } from './ThreadActivityGroup'

/** App-side receipts are supplementary evidence, not provider messages. Keep these out
 * of the transcript, token accounting and summaries. Merge only by explicit correlation.
 */
export function ThreadMcpReceipts({ threadId, events }: { threadId: string; events: readonly ThreadEvent[] }) {
  const { t } = useTranslation('settings')
  const [rows, setRows] = useState<McpThreadEvent[]>([])
  const [expanded, setExpanded] = useState(false)
  useEffect(() => {
    const api = window.oxe?.agentActivity
    const read = api?.mcpTimeline
    if (!read) return
    let revision = 0
    const refresh = () => {
      const current = ++revision
      void read(threadId).then(next => {
        if (current === revision && Array.isArray(next)) setRows(next.filter(row => row.threadId === threadId))
      }).catch(() => { /* older or disconnected main process */ })
    }
    const unsubscribe = api.onChanged?.(change => { if (!change?.connectionId) refresh() })
    refresh()
    return () => { revision++; unsubscribe?.() }
  }, [threadId])
  if (!rows.length) return null
  const known = new Set<string>()
  for (const event of events) if (event.type === 'tool') known.add(event.id)
  const visible = rows.filter(row => !known.has(row.payload.id))
  if (!visible.length) return null
  return (
    <details onToggle={event => setExpanded(event.currentTarget.open)} data-testid="thread-mcp-receipts">
      <summary>{t('diagnostics.mcpThread', { count: visible.length })}</summary>
      {expanded && <ThreadActivityGroup threadId={threadId} events={visible.map(row => row.payload)} />}
    </details>
  )
}
