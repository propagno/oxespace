import { useOpenRequest } from '../Approvals/openRequest'
import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Popover, cx } from '../../ui'
import type { ThreadPendingRequestSummary } from '../../../shared/types/thread'
import { useApprovalReview } from './useInlineApproval'
import styles from './ThreadSidebar.module.css'

/**
 * What a row's mini card offers (OXE-166, OXC-1). A plain permission that carries its command is answered here, once; a
 * critical one (the policy classifier's high risk or red level), a guarded one, a high-impact one or one without a
 * command only opens the conversation; a question opens it to be answered there.
 */
export type RowAttentionKind = 'permission' | 'critical' | 'question' | 'open'

export function rowAttentionKind(request: ThreadPendingRequestSummary): RowAttentionKind {
  if (request.kind === 'question' || request.kind === 'elicitation') return 'question'
  if (request.policy?.risk === 'high' || request.policy?.level === 'red') return 'critical'
  if (request.policy?.guarded || request.impact?.risk === 'high' || request.impact?.risk === 'critical' || !request.command) return 'open'
  return 'permission'
}

/** A critical request's label: the request card's own words, from the policy verdict and the catalog only, never the agent's text. */
function riskKey(request: ThreadPendingRequestSummary): 'request.highRisk' | 'request.destructive' {
  return request.policy?.risk === 'high' ? 'request.highRisk' : 'request.destructive'
}

// Chromium can round a single line of monospace glyphs 1px above its
// line box. A clipped third line overflows by a full line height.
function commandClipped(node: HTMLElement): boolean {
  return node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth
}

/**
 * An inline approval already has a decision surface. Link to it from the row.
 * Background requests retain the guarded quick decision through respondPending.
 */
export function ThreadRowAttention({ request, onOpen, onAnswered }: { request: ThreadPendingRequestSummary; onOpen: () => void; onAnswered?: () => void }): ReactElement {
  const { t } = useTranslation('thread')
  const [busy, setBusy] = useState(false)
  const kind = rowAttentionKind(request)
  const review = useApprovalReview(request.threadId, request.requestId, request.generation)
  const command = useRef<HTMLElement>(null)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const node = command.current
    if (!node) return
    const measure = () => setClipped(commandClipped(node))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [kind, request.command, request.requestId, request.generation, review])
  const allowOnce = async (): Promise<void> => {
    const respond = window.oxe?.thread?.respondPending
    const node = command.current
    if (clipped || !node || commandClipped(node) || !respond) { onOpen(); return }
    setBusy(true)
    try {
      const result = await respond({ threadId: request.threadId, requestId: request.requestId, generation: request.generation, response: { decision: 'accept' } })
      // A refused answer (answered elsewhere, a newer generation) leaves the decision to the conversation itself.
      if (!result?.ok) onOpen()
    } catch { onOpen() } finally { setBusy(false); onAnswered?.() }
  }
  if (review && kind === 'permission') {
    return <div data-ui="row-attention" data-kind={kind} className={styles.reviewTarget} role="group" aria-label={t('status.attention')}>
      <Button variant="ghost" size="sm" className={styles.reviewRequest} title={request.command} onClick={review}>
        <code className={styles.attentionText}>{request.command}</code>
        <span>{t('dockChanges.review')}</span>
      </Button>
    </div>
  }
  return <div data-ui="row-attention" data-kind={kind} className={styles.attention} role="group" aria-label={t('status.attention')}>
    {kind === 'permission' && request.command
      ? <Popover key={`${request.requestId}:${request.generation}`} label={t('f7.card.inspectCommand')} side="bottom"
          trigger={<Button size="sm" variant="ghost" className={styles.inspectCommand}
            aria-label={`${t('f7.card.inspectCommand')} · ${request.command}`}>
            <code ref={command} className={cx(styles.attentionText, styles.attentionCommand)}>{request.command}</code>
          </Button>}>
          <pre className={styles.fullCommand} tabIndex={0}>{request.command}</pre>
        </Popover>
      : kind === 'critical'
        ? <span className={cx(styles.attentionText, styles.attentionRisk)}>{t(riskKey(request))}</span>
        : <span className={styles.attentionText}>{t('status.attention')}</span>}
    {kind === 'permission'
      ? <Button size="sm" variant="secondary" loading={busy} onClick={() => void allowOnce()}>{t(clipped ? 'dockChanges.review' : 'f7.card.allowOnce')}</Button>
      : <Button size="sm" variant="secondary" title={kind === 'question' ? undefined : t('f7.card.seeImpactHint')} onClick={() => {
        onOpen()
        if (kind !== 'question') useOpenRequest.getState().open(request.requestId, request.threadId, 'impact')
      }}>{kind === 'question' ? t('request.answer') : t('f7.card.seeImpact')}</Button>}
  </div>
}
