import type { ReactElement } from 'react'
import { AlertCircle, HelpCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ThreadDelivery } from '../../../shared/types/thread'
import { Button, Spinner } from '../../ui'

/**
 * The one line under a user message that is not yet known to be delivered.
 * Delivered messages show nothing, so the transcript stays quiet.
 */
export function ThreadDeliveryNote({ delivery, disabled, onResend }: { delivery: ThreadDelivery | undefined; disabled: boolean; onResend: () => void }): ReactElement | null {
  const { t } = useTranslation('thread')
  // The optimistic prompt has no provider receipt yet. Keep the same status through acknowledgement.
  const state = delivery?.state ?? 'sending'
  if (state === 'delivered') return null
  const label = t(`delivery.${state}`)
  const resend = state === 'unconfirmed' ? t('delivery.sendAgain') : state === 'rejected' ? t('common.tryAgain') : null
  const Icon = state === 'unconfirmed' ? HelpCircle : AlertCircle
  return <p className={`thread-delivery-note is-${state}`} role={state === 'sending' ? 'status' : 'alert'}>
    {state === 'sending' ? <Spinner size="sm" decorative /> : <Icon size={12} aria-hidden="true" />}
    <span className="thread-delivery-text">{delivery?.error ? t('delivery.withError', { label, error: delivery.error }) : label}</span>
    {resend && <Button size="sm" variant="ghost" disabled={disabled} onClick={onResend}>{resend}</Button>}
  </p>
}
