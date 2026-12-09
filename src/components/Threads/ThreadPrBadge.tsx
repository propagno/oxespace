import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactElement } from 'react'
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ThreadLinkedPr, ThreadPrState } from '../../../shared/types/thread'
import { openExternalLink } from '../../lib/externalLinks'
import { FloatingHoverCard } from '../Media/FloatingHoverCard'
import { Button } from '../../ui'
import styles from './ThreadPrBadge.module.css'

const PR_FRESH_MS = 3 * 60 * 1000

function aggregatePrState(prs: readonly ThreadLinkedPr[]): ThreadPrState {
  if (prs.some(pr => pr.state === 'open')) return 'open'
  if (prs.some(pr => pr.state === 'merged')) return 'merged'
  if (prs.some(pr => pr.state === 'closed')) return 'closed'
  return 'draft'
}

function PrStateIcon({ state, size = 12 }: { state: ThreadPrState | undefined; size?: number }): ReactElement {
  if (state === 'open') return <GitPullRequest size={size} aria-hidden="true" />
  if (state === 'merged') return <GitMerge size={size} aria-hidden="true" />
  if (state === 'closed') return <GitPullRequestClosed size={size} aria-hidden="true" />
  return <GitPullRequestDraft size={size} aria-hidden="true" />
}

function prStateLabel(state: ThreadPrState | undefined, isPt: boolean): string {
  if (state === 'open') return isPt ? 'Aberto' : 'Open'
  if (state === 'merged') return isPt ? 'Com merge' : 'Merged'
  if (state === 'closed') return isPt ? 'Fechado' : 'Closed'
  if (state === 'draft') return isPt ? 'Rascunho' : 'Draft'
  return ''
}

function stopPropagation(event: MouseEvent): void {
  event.stopPropagation()
}

export interface ThreadPrBadgeProps {
  threadId: string
  prs: readonly ThreadLinkedPr[]
}

export const ThreadPrBadge = memo(function ThreadPrBadge({ threadId, prs }: ThreadPrBadgeProps): ReactElement | null {
  const { i18n } = useTranslation('thread')
  const [hydrated, setHydrated] = useState<readonly ThreadLinkedPr[] | null>(null)
  const fetchingRef = useRef(false)

  useEffect(() => {
    setHydrated(null)
    fetchingRef.current = false
  }, [threadId])

  const items = useMemo<readonly ThreadLinkedPr[]>(() => {
    if (!hydrated || hydrated.length === 0) return prs
    const byKey = new Map(hydrated.map(pr => [`${pr.repo}#${pr.number}`, pr]))
    return prs.map(pr => {
      const fresh = byKey.get(`${pr.repo}#${pr.number}`)
      if (!fresh) return pr
      return (fresh.fetchedAt ?? 0) >= (pr.fetchedAt ?? 0) ? { ...pr, ...fresh } : pr
    })
  }, [prs, hydrated])

  const handleOpen = useCallback(() => {
    if (fetchingRef.current) return
    const now = Date.now()
    const needsHydration = items.some(pr => !pr.title || !pr.fetchedAt || now - pr.fetchedAt >= PR_FRESH_MS)
    if (!needsHydration) return
    const api = window.oxe?.thread?.prSummaries
    if (typeof api !== 'function') return
    fetchingRef.current = true
    void api([threadId]).then(
      result => {
        const next = result?.[threadId]
        if (Array.isArray(next) && next.length > 0) setHydrated(next)
      },
      () => { /* Offline or gh unavailable: keep existing cached metadata. */ }
    ).finally(() => {
      fetchingRef.current = false
    })
  }, [items, threadId])

  const handleOpenPr = useCallback((event: MouseEvent, pr: ThreadLinkedPr) => {
    event.stopPropagation()
    event.preventDefault()
    if (pr.url) void openExternalLink(pr.url, { source: 'github' })
  }, [])

  if (items.length === 0) return null

  const state = aggregatePrState(items)
  const isPt = (i18n.language || '').toLowerCase().startsWith('pt')
  const badgeLabel = items.length === 1
    ? `PR #${items[0].number}`
    : isPt ? `${items.length} PRs vinculados` : `${items.length} linked PRs`

  return (
    <FloatingHoverCard
      preferredSide="right"
      maxWidth={340}
      onOpen={handleOpen}
      testId="thread-pr-hover-card"
      content={() => (
        <div className={styles.list} role="list" onClick={stopPropagation}>
          {items.map(pr => {
            const stateText = prStateLabel(pr.state, isPt)
            const hasDiff = typeof pr.additions === 'number' || typeof pr.deletions === 'number'
            return (
              <Button
                key={`${pr.repo}#${pr.number}`}
                variant="ghost"
                type="button"
                role="listitem"
                className={styles.item}
                onClick={event => handleOpenPr(event, pr)}
                title={pr.title ? `${pr.title} (${pr.repo} #${pr.number})` : `${pr.repo} #${pr.number}`}
              >
                <span className={styles.title}>{pr.title || `#${pr.number}`}</span>
                <span className={styles.meta}>
                  <span className={styles.state} data-state={pr.state ?? 'draft'}>
                    <PrStateIcon state={pr.state} size={12} />
                    {stateText ? <span>{stateText}</span> : null}
                  </span>
                  <span className={styles.sep} aria-hidden="true">·</span>
                  <span className={styles.ref}>{pr.repo} #{pr.number}</span>
                  {hasDiff && (
                    <>
                      <span className={styles.sep} aria-hidden="true">·</span>
                      <span className={styles.diff}>
                        {typeof pr.additions === 'number' && <span className={styles.add}>+{pr.additions}</span>}
                        {typeof pr.deletions === 'number' && <span className={styles.del}>−{pr.deletions}</span>}
                      </span>
                    </>
                  )}
                </span>
              </Button>
            )
          })}
        </div>
      )}
    >
      <span
        className={styles.badge}
        data-state={state}
        data-testid="thread-pr-badge"
        aria-label={badgeLabel}
        onClick={stopPropagation}
      >
        <PrStateIcon state={state} size={12} />
        {items.length > 1 && <span className={styles.count}>{items.length}</span>}
      </span>
    </FloatingHoverCard>
  )
})
