import { useEffect, useState } from 'react'
import { BACKGROUND_TRUST_MS } from '../../../shared/threadBackground'
import type { ConversationThread } from '../../../shared/types/thread'

/** Revisit the snapshot when its oldest trusted background signal expires.
 * No polling or per-row timers while the thread is idle. */
export function useBackgroundExpiry(source: ConversationThread | readonly ConversationThread[]): number {
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const now = Date.now()
    let next = Infinity
    for (const thread of Array.isArray(source) ? source : [source]) {
      if (!thread.background?.running) continue
      for (const at of thread.background.signals ?? [thread.background.since]) {
        const deadline = at + BACKGROUND_TRUST_MS
        if (deadline > now && at <= now) next = Math.min(next, deadline)
      }
    }
    if (!Number.isFinite(next)) return
    const timer = setTimeout(() => setRevision(value => value + 1), next - now)
    return () => clearTimeout(timer)
  }, [source, revision])
  return revision
}
