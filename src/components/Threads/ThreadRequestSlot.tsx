import { createContext, useContext, useMemo, useRef, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ThreadRequest, ThreadSnapshot } from '../../../shared/types/thread'
import { IconButton } from '../../ui'
import { useTrackInlineApproval } from './useInlineApproval'
import styles from './ThreadRequestSlot.module.css'

/** The ids of the conversation's pending requests that have a card in the timeline, in conversation order. */
export function pendingRequestIds(events: ThreadSnapshot['events']): string[] {
  const ids: string[] = []
  for (const event of events) if (event.type === 'request' && event.request.state === 'pending') ids.push(event.request.id)
  return ids
}

// Virtual rows mount during keyboard navigation. Only a single prompt may take focus on arrival.
export const MultipleRequests = createContext(false)

/** Brings the card of request `id` into view and gives it the focus (its section takes it: tabIndex -1). */
export const RequestNavigation = createContext<((id: string | undefined) => void) | null>(null)

export function focusRequest(id: string | undefined, root: ParentNode = document): boolean {
  if (!id) return false
  const slot = [...root.querySelectorAll<HTMLElement>('[data-request-id]')].find(node => node.dataset.requestId === id)
  const card = slot?.querySelector<HTMLElement>('section[tabindex]') ?? slot?.querySelector<HTMLElement>('section')
  card?.scrollIntoView?.({ block: 'nearest' })
  card?.focus()
  return Boolean(card)
}

/**
 * One request card in the conversation (OXE-531). With two or more pending, a quiet line above the card says which one it
 * is ("Request 1 of 3") with previous and next, and Alt+↑ / Alt+↓ move between them from anywhere in a card; a request that
 * was answered shrinks to its one-line record (ThreadRequestCard). One pending request shows nothing more.
 */
export function ThreadRequestSlot({ snapshot, request, children }: { snapshot: ThreadSnapshot; request: ThreadRequest; children: ReactNode }): ReactElement {
  const { t } = useTranslation('thread')
  const slot = useRef<HTMLDivElement>(null)
  useTrackInlineApproval(slot, snapshot.thread.id, request)
  const navigate = useContext(RequestNavigation) ?? focusRequest
  const pending = useMemo(() => pendingRequestIds(snapshot.events), [snapshot.events])
  const index = request.state === 'pending' ? pending.indexOf(request.id) : -1
  const several = index >= 0 && pending.length > 1
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!several || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) return
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    const next = index + (event.key === 'ArrowUp' ? -1 : 1)
    if (next < 0 || next >= pending.length) return
    event.preventDefault()
    navigate(pending[next])
  }
  return <div ref={slot} className="thread-timeline-request" data-request-id={request.id} onKeyDown={several ? onKeyDown : undefined}>
    {several && <nav className={styles.position} data-ui="request-position" aria-label={t('requests.positionLabel')} title={t('requests.positionHint')}>
      <IconButton size="sm" variant="ghost" data-action="previous-request" disabled={index === 0} label={t('requests.previous')} title={t('requests.positionHint')} icon={<ArrowUp size={13} aria-hidden="true" />} onClick={() => navigate(pending[index - 1])} />
      <span className={styles.counter} data-ui="request-position-counter">{t('requests.position', { current: index + 1, total: pending.length })}</span>
      <IconButton size="sm" variant="ghost" data-action="next-request" disabled={index === pending.length - 1} label={t('requests.next')} title={t('requests.positionHint')} icon={<ArrowDown size={13} aria-hidden="true" />} onClick={() => navigate(pending[index + 1])} />
    </nav>}
    {request.artifactReview && <details className="thread-review-patch" open={request.state === 'pending'}>
      <summary>SHA-256 · {request.artifactReview.version.slice(0, 16)} {request.artifactReview.truncated && t('fold.truncated')}</summary>
      <pre>{request.artifactReview.preview}</pre>
    </details>}
    <MultipleRequests.Provider value={several}>{children}</MultipleRequests.Provider>
  </div>
}
