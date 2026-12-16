import { useEffect, useRef, useState } from 'react'
import type { ConversationThread } from '../../../shared/types/thread'
import { i18n } from '../../i18n'

import { threadActivity } from '../../../shared/threadBackground'
import { useBackgroundExpiry } from './useBackgroundExpiry'

const THROTTLE_MS = 2000

type AnnouncementState = Pick<ConversationThread, 'status' | 'lastTurnStatus' | 'background'> & { pendingRequests?: number; activity?: ReturnType<typeof threadActivity> }

/** What a screen reader should hear when the conversation's state changes. */
export function threadAnnouncement(previous: AnnouncementState, current: AnnouncementState, pendingRequests: number, requestChanged = false): string | null {
  const from = previous.activity ?? threadActivity(previous, Date.now(), previous.pendingRequests)
  const to = threadActivity(current, Date.now(), pendingRequests)
  const countChanged = to === 'attention' && previous.pendingRequests !== undefined && previous.pendingRequests !== pendingRequests
  if (from === to && !countChanged && !requestChanged) return null
  if (to === 'attention') return pendingRequests > 1 ? i18n.t('thread:announce.needsInputMany', { count: pendingRequests }) : i18n.t('thread:announce.needsInput')
  if (to === 'background') {
    const outcome = current.status === 'idle' ? current.lastTurnStatus : current.status
    const prefix = outcome === 'failed' ? i18n.t('thread:announce.failed') : outcome === 'interrupted' ? i18n.t('thread:announce.stopped') : ''
    return [prefix, i18n.t('thread:announce.backgroundRunning')].filter(Boolean).join(' ')
  }
  if (to === 'unconfirmed') return i18n.t('thread:activity.unconfirmed')
  if (to === 'running') return from === 'attention' ? null : i18n.t('thread:announce.working')
  if (to === 'failed') return i18n.t('thread:announce.failed')
  if (to === 'interrupted') return i18n.t('thread:announce.stopped')
  if (from !== 'running' && from !== 'attention' && from !== 'background' && from !== 'unconfirmed') return null
  return current.lastTurnStatus === 'failed' ? i18n.t('thread:announce.failed') : current.lastTurnStatus === 'interrupted' ? i18n.t('thread:announce.stopped') : i18n.t('thread:announce.finished')
}

/**
 * A polite live region for the conversation's state: working, waiting for
 * input, finished or failed. Throttled so a busy turn does not flood the
 * screen reader; the latest state always wins.
 */
export function ThreadAnnouncer({ thread, pendingRequests, requestKey }: { thread: ConversationThread; pendingRequests: number; requestKey?: string }) {
  const expiry = useBackgroundExpiry(thread)
  const [message, setMessage] = useState<{ id: string; text: string; serial: number }>()
  const previous = useRef<(AnnouncementState & { id: string; requestKey?: string }) | null>(null)
  const lastSpoken = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const before = previous.current?.id === thread.id ? previous.current : null
    previous.current = { id: thread.id, requestKey, status: thread.status, lastTurnStatus: thread.lastTurnStatus, pendingRequests, activity: threadActivity(thread, Date.now(), pendingRequests) }
    // Opening a conversation is not a change worth announcing.
    const changedRequest = before && pendingRequests > 0 && requestKey !== before.requestKey
    const next = before && threadAnnouncement(before, thread, pendingRequests, !!changedRequest)
    if (!next && before?.activity === previous.current.activity) return
    if (timer.current) clearTimeout(timer.current)
    if (!before) { lastSpoken.current = 0; return }
    if (!next) return
    const wait = Math.max(0, lastSpoken.current + THROTTLE_MS - Date.now())
    timer.current = setTimeout(() => { lastSpoken.current = Date.now(); setMessage(prior => ({ id: thread.id, text: next, serial: (prior?.serial ?? 0) + 1 })) }, wait)
  }, [thread, pendingRequests, requestKey, expiry])
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  return <div className="thread-sr-only" role="status" aria-live="polite" aria-atomic="true">{message?.id === thread.id ? <span key={message.serial}>{message.text}</span> : ''}</div>
}
