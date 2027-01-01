import type { FactorySnapshot } from '../../../shared/types/factory'
import { useTranslation } from 'react-i18next'

export function useCopy() {
  const { t, i18n } = useTranslation('thread')
  return { t,
    label: (key: string) => {
      const prefix = key.split(':',1)[0]
      if (!/^[\w-]+$/.test(prefix)) return key
      return t('factory.state.' + prefix, { defaultValue: prefix }) + key.slice(prefix.length)
    },
    date: (value: string) => new Date(value).toLocaleString(i18n.language) }
}

/** The persisted state covers all delivery steps. Derive the label from observed progress. */
export function deliveryStage(run: FactorySnapshot) {
  const d = run.delivery
  if (run.state === 'merged') return d?.merge === 'merged' && d.mergeSha ? 'merged' : 'unknown'
  if (run.state !== 'awaiting_merge') return run.state
  const reason = run.queue.reasonCode ?? d?.reasonCode
  if (reason === 'DELIVERY_IN_PROGRESS') return 'in_progress'
  if (d?.merge === 'unknown' || d?.push === 'unknown' || reason === 'REMOTE_UNKNOWN') return 'unknown'
  if (!d || d.push !== 'pushed') return 'waiting_push'
  if (!d.pr) return 'waiting_pr'
  if (d.pr.state === 'closed') return 'closed'
  if (d.pr.state !== 'open') return 'unknown'
  if (d.checks === 'failed' || d.review === 'rejected') return 'blocked'
  if (d.checks === 'pending') return 'CI_PENDING'
  if (d.checks === 'unknown') return 'unknown'
  if (d.queued) return 'merge_queue'
  if (d.review === 'pending') return 'waiting_review'
  if (d.review === 'unknown') return 'unknown'
  return d.merge === 'blocked' ? 'blocked' : 'awaiting_merge'
}
