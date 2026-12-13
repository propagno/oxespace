import { Button, EmptyState, ErrorState, Menu, Spinner, type MenuEntry } from '../../ui'
import { useRef, useState } from 'react'
import { AlertCircle, ArrowRightLeft, ChevronDown, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { threadProductName } from '../../../shared/threadProviders'
import type { ProviderAccountRecord } from '../../../shared/types/agentAuth'
import type { ThreadEvent, ThreadFailure, ThreadProvider, ThreadUsage } from '../../../shared/types/thread'
import { failureGuidance } from '../../../shared/threadTurnVerdict'
import { useAccountStore } from '../../store/account.store'
import { i18n } from '../../i18n'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { continueThreadOnAccount, formatProviderAccountLabel } from './AccountRoutingCanvas'
import './ThreadFailureCard.css'
import { formatDateTime, formatNumber } from '../../utils/formatTime'

/** Failure codes with a title of their own; anything else reads as a generic failure. */
/** The failures about the provider's allowance: only these speak of usage and its reset (OXE-562). */
const QUOTA_CODES = new Set<string>(['usage', 'rate-limit'])
const TITLED = new Set<string>(['authentication', 'usage', 'rate-limit', 'context', 'budget', 'server', 'network', 'sandbox', 'configuration', 'session-busy', 'unknown'])

/**
 * The main process explains a failure in English, one wording per code; shown in the interface language. A message
 * it does not recognise (an older saved failure) stays as saved.
 */
/** Failures a backup model would have taken over (provider-failover.ts FAILOVER_CODES, sign-in aside: that is the account). */
const BACKUP_HINT_CODES: ReadonlySet<string> = new Set(['usage', 'rate-limit', 'server', 'network'])

export function failureMessage(failure: Pick<ThreadFailure, 'code' | 'message'>): string {
  if (failure.code === 'configuration' && failure.message.startsWith('This model is not available')) return i18n.t('thread:failure.message.model')
  if (failure.code === 'unknown' && failure.message === 'The agent could not finish this turn.') return i18n.t('thread:failure.couldNotFinish')
  const key = `thread:failure.message.${failure.code}`
  return failure.code !== 'unknown' && i18n.exists(key) ? i18n.t(key as 'thread:failure.message.usage') : failure.message
}

/** A usage window's period in the interface language: "codex · Weekly" → "codex · Semanal". The limit's name stays. */
export function usageWindowLabel(label: string): string {
  const t = i18n.t.bind(i18n)
  const periods: Array<[string, string]> = [['Session · 5 hours', t('thread:failure.window.session5h')], ['Weekly', t('thread:failure.window.weekly')],
    ['Primary window', t('thread:failure.window.primary')], ['Secondary window', t('thread:failure.window.secondary')]]
  for (const [english, local] of periods) if (label === english || label.endsWith(` · ${english}`)) return label.slice(0, label.length - english.length) + local
  const span = label.match(/(\d+(?:\.\d+)?) (hours|minutes)$/)
  return span ? label.slice(0, span.index) + t(`thread:failure.window.${span[2] as 'hours'}`, { count: Number(span[1]) }) : label
}

export function usageTime(timestamp: number): string {
  return Number.isFinite(timestamp) && !Number.isNaN(new Date(timestamp).getTime())
    ? formatDateTime(timestamp, { dateStyle: 'short', timeStyle: 'long' }) : i18n.t('thread:failure.notProvided')
}

/** "2h", "6d", "35m": how long until a window resets, as in the Usage & rate limits dialog. */
export function usageResetIn(timestamp: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((timestamp - now) / 60_000))
  if (minutes < 60) return i18n.t('thread:failure.minutes', { value: Math.max(1, minutes) })
  if (minutes < 60 * 48) return i18n.t('thread:failure.hours', { value: Math.round(minutes / 60) })
  return i18n.t('thread:failure.days', { value: Math.round(minutes / 1440) })
}

const usageClock = (timestamp: number): string => Number.isFinite(timestamp) ? formatDateTime(timestamp, { hour: '2-digit', minute: '2-digit' }) : i18n.t('thread:failure.unknownTime')

/** Same card language as the Usage & rate limits dialog: provider, two-up windows, reset hint, checked time. */
export function ThreadUsageDetails({ usage, provider }: { usage: ThreadUsage; provider?: string }) {
  const { t } = useTranslation('thread')
  // Windows arrive labelled "codex · Session · 5 hours"; the provider becomes the card title.
  const prefix = usage.windows[0]?.label.split(' · ')[0] ?? ''
  const known = /^(codex|claude|copilot)$/i.test(prefix) ? prefix : undefined
  const owner = provider ?? known
  const name = owner ? owner[0].toUpperCase() + owner.slice(1).toLowerCase() : t('failure.usageLimits')
  const labelOf = (label: string): string => known && label.toLowerCase().startsWith(`${known.toLowerCase()} · `) ? label.slice(known.length + 3) : label
  return <section className="thread-usage-card" aria-label={t('failure.providerUsage')}>
    <header><strong>{name}</strong><span>{t('failure.subscriptionLimits')}</span></header>
    {usage.windows.length ? <div className="thread-usage-grid">{usage.windows.map((window, index) => (
      <div className="thread-usage-window" key={`${window.label}:${index}`}>
        <span className="thread-usage-window-line">{`${usageWindowLabel(labelOf(window.label))} · ${t('failure.used', { percent: formatNumber(window.usedPercent, { maximumFractionDigits: 1 }) })}${window.resetsAt ? ` · ${t('failure.resetsIn', { time: usageResetIn(window.resetsAt) })}` : ''}`}</span>
        <small>{window.resetsAt ? <><time dateTime={new Date(window.resetsAt).toISOString()}>{usageTime(window.resetsAt)}</time> · {t('failure.localTime')}</> : t('failure.noReset')}</small>
      </div>
    ))}</div> : <EmptyState compact title={t('failure.noWindows')} />}
    <footer>{t('failure.checked', { name, time: usageClock(usage.checkedAt) })}</footer>
  </section>
}

export function ThreadFailureCard({ event, latest, current = latest, threadId, provider, accountId, refreshUsage, onRetry, hasChanges, onCompact, onPermissions, onReconnect, onResend, disabled, backupCount }: {
  event: Extract<ThreadEvent, { type: 'completed' }>; latest: boolean
  /** The failure the conversation stands on: the last result, with no turn running since. An older one is history. */
  current?: boolean
  /** Current thread identity, used for quota failover to another configured provider account. */
  threadId?: string
  provider?: ThreadProvider
  accountId?: string | null
  refreshUsage?: () => Promise<ThreadUsage>
  /** Sends the turn again; `restoreFiles` undoes this turn's file changes first. */
  onRetry?: (restoreFiles: boolean) => void
  /** The failed turn changed files: retrying offers to undo them first, so the attempts do not pile up. */
  hasChanges?: boolean
  /** Offered when the context window is full. */
  onCompact?: () => void
  /** Offered when the sandbox or the configuration blocked the turn. */
  onPermissions?: () => void
  /** A failed sign-in: opens the agent accounts, where the person signs in again. */
  onReconnect?: () => void
  /** A failed sign-in, only once the account is connected again: sends the last prompt again. */
  onResend?: () => void
  disabled?: boolean
  /** B1: how many backup models the conversation has; with none, a limit or an outage suggests adding them. Unknown hides it. */
  backupCount?: number
}) {
  const { t } = useTranslation('thread')
  const accounts = useAccountStore(state => state.accounts)
  const failure = event.failure
  const [currentUsage, setCurrentUsage] = useState<ThreadUsage>(), [loading, setLoading] = useState(false), [refreshError, setRefreshError] = useState('')
  const refreshing = useRef(false)
  const [choosingRetry, setChoosingRetry] = useState(false)
  const [continuingAccount, setContinuingAccount] = useState(false)
  const usage = currentUsage && (!failure?.usage || currentUsage.checkedAt >= failure.usage.checkedAt) ? currentUsage : failure?.usage
  // Previously saved failures were classified as unknown; render them correctly without rewriting history.
  const code = failure?.detail && /already has an active writer|active writer/i.test(failure.detail) ? 'session-busy' : failure?.code ?? event.errorCode
  // Older events carry only a free-form errorCode; anything unrecognised reads as a generic failure.
  const guidance = failureGuidance(code as ThreadFailure['code'] | undefined)
  const title = t(`failure.title.${(code && TITLED.has(code) ? code : 'unknown') as ThreadFailure['code']}`)
  // Retrying is offered only where sending the same turn again can succeed without changing anything.
  const retry = onRetry && (guidance.retryable || guidance.action === 'wait') ? onRetry : undefined
  const compact = guidance.action === 'compact' ? onCompact : undefined
  const permissions = guidance.action === 'review-permissions' || guidance.action === 'change-configuration' ? onPermissions : undefined
  const isCurrentQuotaFailure = Boolean(current && QUOTA_CODES.has(code ?? '') && threadId)
  const activeAccountId = accountId
    ?? (provider ? (accounts.find(acc => acc.provider === provider && acc.isDefault)?.id ?? `default:${provider}`) : null)
  const sameProviderAlternates = isCurrentQuotaFailure
    ? accounts.filter(acc => acc.id !== activeAccountId && (!provider || acc.provider === provider))
    : []
  const otherProviderAlternates = isCurrentQuotaFailure && provider
    ? accounts.filter(acc => acc.id !== activeAccountId && acc.provider !== provider)
    : []
  const alternateAccounts = [...sameProviderAlternates, ...otherProviderAlternates]
  const formatAlternateLabel = (acc: ProviderAccountRecord): string => {
    const base = formatProviderAccountLabel(acc, t)
    return provider && acc.provider !== provider ? `${threadProductName(acc.provider)} · ${base}` : base
  }
  const handleContinueOnAccount = async (target: ProviderAccountRecord): Promise<void> => {
    if (!threadId || continuingAccount) return
    setContinuingAccount(true)
    try {
      await continueThreadOnAccount({ threadId, account: target, t, toastSource: 'failure' })
    } finally {
      setContinuingAccount(false)
    }
  }
  const alternateMenuItems: MenuEntry[] = [
    ...sameProviderAlternates.map<MenuEntry>(acc => ({
      label: formatProviderAccountLabel(acc, t),
      icon: <AgentProviderIcon provider={acc.provider} size={14} />,
      disabled: disabled || continuingAccount,
      onSelect: () => { void handleContinueOnAccount(acc) }
    })),
    ...(sameProviderAlternates.length > 0 && otherProviderAlternates.length > 0 ? [{ type: 'separator' } as MenuEntry] : []),
    ...otherProviderAlternates.map<MenuEntry>(acc => ({
      label: `${threadProductName(acc.provider)} · ${formatProviderAccountLabel(acc, t)}`,
      icon: <AgentProviderIcon provider={acc.provider} size={14} />,
      disabled: disabled || continuingAccount,
      onSelect: () => { void handleContinueOnAccount(acc) }
    }))
  ]
  const refresh = async () => {
    if (!refreshUsage || refreshing.current) return
    refreshing.current = true; setLoading(true); setRefreshError('')
    try { setCurrentUsage(await refreshUsage()) }
    catch { setRefreshError(t('failure.refreshFailed')) }
    finally { refreshing.current = false; setLoading(false) }
  }
  return <details className="thread-turn-error thread-failure-card" data-ui="failure-card" data-danger={code === 'authentication' || undefined} open={latest}>
    <summary><AlertCircle size={14} /><strong>{title}</strong>{failure && <time dateTime={new Date(failure.occurredAt).toISOString()}>{usageTime(failure.occurredAt)}</time>}<ChevronDown size={14} /></summary>
    <div className="thread-failure-body">
      {usage && <ThreadUsageDetails usage={usage} />}
      {code === 'usage' && failure ? null : code === 'authentication'
        ? <p role={current ? 'alert' : undefined}>{t('failure.reconnect')}</p>
        : <p>{code === 'session-busy' ? t('failure.sessionBusy') : failure ? failureMessage(failure) : event.error ?? t('failure.couldNotFinish')}</p>}
      {(failure?.detail || failure?.providerCode || failure?.httpStatus) && <details className="thread-failure-technical">
        <summary>{t('failure.diagnostic')}</summary>
        {failure.detail && <pre className="thread-failure-diagnostic" aria-label={t('failure.diagnostic')}>{failure.detail}</pre>}
        {(failure.providerCode || failure.httpStatus) && <div className="thread-failure-codes">{failure.providerCode && <code>{failure.providerCode}</code>}{failure.httpStatus && <code>HTTP {failure.httpStatus}</code>}</div>}
      </details>}
      {/* OXE-562: usage and its reset are said only for a quota failure; a lost connection, a full context or a generic
          failure has nothing to do with them. */}
      {!usage && QUOTA_CODES.has(code ?? '') && <p className="thread-failure-note">{failure?.usageUnavailable ? t('failure.usageUnavailable') : refreshUsage && failure ? t('failure.checkingUsage') : t('failure.notRecorded')}</p>}
      {usage && failure?.usageUnavailable && !currentUsage && <p className="thread-failure-note">{t('failure.staleUsage')}</p>}
      {refreshError && <ErrorState compact title={refreshError} />}
      {current && backupCount === 0 && BACKUP_HINT_CODES.has(code ?? '') && (
        <details className="thread-failure-technical" data-ui="failure-backup-hint">
          <summary>{t('backup.title')}</summary>
          <p className="thread-failure-note">{t('backup.failureHint')}</p>
        </details>
      )}
      {/* The card is a failed sign-in's one owner (no strip above the composer, AG-11 6.2), so its way back is here: Reconnect
          opens the agent accounts. Signed out it offers no retry; connected again, Try again resends the last prompt.
          Only the current failure announces and offers them: an older one is history (LOGIN A, OXE-388). */}
      {code === 'authentication' && current && (onReconnect || onResend) && <footer>
        {onReconnect && <Button size="sm" variant={onResend ? 'secondary' : 'primary'} disabled={disabled} onClick={onReconnect}>{t('view.reconnect')}</Button>}
        {onResend && <Button size="sm" variant="primary" title={t('view.resendTitle')} disabled={disabled} onClick={onResend}>{t('failure.retry')}</Button>}
      </footer>}
      {code !== 'session-busy' && code !== 'authentication' && (alternateAccounts.length > 0 || refreshUsage || retry || compact || permissions) && <footer>
        {alternateAccounts.length === 1 && (
          <Button
            size="sm"
            variant="primary"
            disabled={disabled || continuingAccount}
            loading={continuingAccount}
            icon={<ArrowRightLeft size={13} aria-hidden="true" />}
            data-ui="quota-failover-cta"
            onClick={() => void handleContinueOnAccount(alternateAccounts[0])}
          >
            {t('failure.continueOnAccountSingle', { label: formatAlternateLabel(alternateAccounts[0]) })}
          </Button>
        )}
        {alternateAccounts.length > 1 && (
          <Menu
            label={t('failure.continueOnAccountMenuLabel')}
            align="start"
            items={alternateMenuItems}
            trigger={
              <Button
                size="sm"
                variant="primary"
                disabled={disabled || continuingAccount}
                loading={continuingAccount}
                icon={<ArrowRightLeft size={13} aria-hidden="true" />}
                data-ui="quota-failover-cta"
              >
                {t('failure.continueOnAccount')}
                <ChevronDown size={12} aria-hidden="true" />
              </Button>
            }
          />
        )}
        {compact && <Button size="sm" disabled={disabled} onClick={compact}>{t('failure.compact')}</Button>}
        {permissions && <Button size="sm" disabled={disabled} onClick={permissions}>{guidance.action === 'review-permissions' ? t('failure.reviewPermissions') : t('failure.changeConfiguration')}</Button>}
        {retry && !choosingRetry && <Button size="sm" disabled={disabled} onClick={() => hasChanges ? setChoosingRetry(true) : retry(false)}>{t('failure.retry')}</Button>}
        {retry && choosingRetry && <span className="thread-retry-choice" role="group" aria-label={t('failure.retryGroup')}>
          <span>{t('failure.changedFiles')}</span>
          <Button size="sm" variant="primary" disabled={disabled} onClick={() => { setChoosingRetry(false); retry(true) }}>{t('failure.undoAndRetry')}</Button>
          <Button size="sm" disabled={disabled} onClick={() => { setChoosingRetry(false); retry(false) }}>{t('failure.retryKeep')}</Button>
          <Button size="sm" variant="secondary" onClick={() => setChoosingRetry(false)}>{t('common.cancel')}</Button>
        </span>}
        {refreshUsage && <Button size="sm" variant="secondary" disabled={loading} icon={loading ? <Spinner size="sm" decorative /> : <RefreshCw size={14} />} onClick={() => void refresh()}>{loading ? t('failure.checking') : t('failure.refresh')}</Button>}
      </footer>}
    </div>
  </details>
}
