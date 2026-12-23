import type { CSSProperties } from 'react'
import { ChevronDown } from 'lucide-react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { THREAD_PROVIDERS, threadProductName } from '../../../shared/threadProviders'
import type { ProviderAccountRecord } from '../../../shared/types/agentAuth'
import type { ConversationThread, ThreadProvider, ThreadSnapshot } from '../../../shared/types/thread'
import { useAccountStore, selectAccount } from '../../store/account.store'
import { useAgentCreditsStore } from '../../store/agentCredits.store'
import { useThreadStore } from '../../store/thread.store'
import { Badge, Button, cx, Menu, StatusDot, toast, type MenuEntry, type Status } from '../../ui'
import { humanizeError } from '../../utils/humanizeError'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { accountContext } from './accountMessages'
import styles from './AccountRoutingCanvas.module.css'

const ROW_PITCH = 56

type ThreadWithOptionalAccount = ConversationThread & { accountId?: string | null }
type ContinueThreadPayload = { threadId: string; accountId: string; provider?: ThreadProvider }
type ContinueThreadFn = (input: ContinueThreadPayload) => Promise<ThreadSnapshot>

export function threadAccountId(thread?: ConversationThread | null): string | null {
  const value = (thread as ThreadWithOptionalAccount | null | undefined)?.accountId
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export function isDefaultProviderAccountId(id: string | null | undefined, provider: ThreadProvider): boolean {
  return !id || id === `default:${provider}`
}

function isDefaultNamedAccount(account: Pick<ProviderAccountRecord, 'label' | 'isolated'>): boolean {
  return !account.isolated && account.label.trim().toLowerCase() === 'default'
}

export function formatProviderAccountLabel(
  account: Pick<ProviderAccountRecord, 'label' | 'isolated'>,
  t: TFunction<'thread'>
): string {
  if (isDefaultNamedAccount(account)) {
    return t('accounts.multi.defaultName')
  }
  return account.label
}

export async function continueThreadOnAccount({
  threadId,
  account,
  t,
  toastSource
}: {
  threadId: string
  account: ProviderAccountRecord
  t: TFunction<'thread'>
  toastSource: 'header' | 'failure'
}): Promise<ThreadSnapshot | null> {
  const continueFn = window.oxe?.agentAccount?.continueThread as ContinueThreadFn | undefined
  if (typeof continueFn !== 'function') return null
  const label = formatProviderAccountLabel(account, t)
  try {
    const nextSnapshot = await continueFn({
      threadId,
      accountId: account.id,
      provider: account.provider
    })
    if (nextSnapshot) {
      useThreadStore.getState().adopt(nextSnapshot)
    }
    toast({
      title: toastSource === 'failure'
        ? t('failure.continueOnAccountToastTitle', { label })
        : t('accounts.multi.switchedTitle', { label }),
      description: toastSource === 'failure'
        ? t('failure.continueOnAccountToastBody')
        : t('accounts.multi.switchedDescription'),
      intent: 'success'
    })
    return nextSnapshot ?? null
  } catch (cause) {
    toast({
      title: humanizeError(
        cause,
        toastSource === 'failure' ? t('failure.continueOnAccountFailed') : t('accounts.multi.switchFailed')
      ),
      intent: 'danger'
    })
    return null
  }
}

function AccountRow({
  account,
  workspaceId,
  activeThread,
  isActive,
  inThisThread,
  showProviderName,
  onSelect
}: {
  account: ProviderAccountRecord
  workspaceId: string
  activeThread?: Pick<ConversationThread, 'id' | 'provider'>
  isActive: boolean
  inThisThread: boolean
  showProviderName: boolean
  onSelect?: () => void
}) {
  const { t } = useTranslation('thread')
  const baseContext = accountContext(account.provider, workspaceId, activeThread)
  const snapshot = useAccountStore(selectAccount(baseContext, account.isolated ? account.id : undefined))
  const credits = useAgentCreditsStore(state => state.byProvider[account.provider])
  const displayLabel = formatProviderAccountLabel(account, t)
  const providerTitle = threadProductName(account.provider)
  const genericDefault = isDefaultNamedAccount(account)
  const nodeTitle = genericDefault ? providerTitle : displayLabel

  let dotStatus: Status = 'idle'
  let statusText = t('accounts.multi.ready')
  if (inThisThread) {
    dotStatus = 'success'
    statusText = t('accounts.multi.inThisThread')
  } else if (snapshot?.state === 'connected' && snapshot.method === 'subscription') {
    dotStatus = 'success'
    statusText = t('accounts.multi.ready')
  } else if (snapshot?.state === 'signed-out' || snapshot?.state === 'expired') {
    dotStatus = 'idle'
    statusText = t('accounts.multi.signedOut')
  }
  const subLabel = !genericDefault && showProviderName ? `${providerTitle} · ${statusText}` : statusText

  const quotaPct = credits?.available && credits.display
    ? Math.min(100, Math.max(0, Math.round(credits.display.usedPct)))
    : null
  const quotaLabel = quotaPct !== null
    ? t('accountQuota', { ns: 'code', pct: quotaPct })
    : undefined
  const quotaTone = quotaPct !== null && quotaPct >= 90
    ? styles.quotaDanger
    : quotaPct !== null && quotaPct >= 75
      ? styles.quotaWarning
      : undefined

  return (
    <Button
      variant="ghost"
      className={styles.accountNode}
      data-ui="routing-account-node"
      data-account-id={account.id}
      data-state={isActive ? 'active' : undefined}
      onClick={onSelect}
    >
      <span className={styles.accountNodeMain}>
        <AgentProviderIcon provider={account.provider} size={16} />
        <span className={styles.accountNodeMeta}>
          <span className={styles.accountNodeTop}>
            <span className={styles.accountNodeName}>{nodeTitle}</span>
            {account.isDefault && <Badge intent="accent">{t('accounts.multi.defaultBadge')}</Badge>}
          </span>
          <span className={styles.accountNodeSub}>
            <StatusDot status={dotStatus} label={statusText} />
            <span className={styles.accountNodeStatus}>
              {subLabel}
            </span>
          </span>
        </span>
      </span>
      {quotaPct !== null && (
        <span className={styles.quotaRow} title={quotaLabel}>
          <span
            className={styles.quotaTrack}
            role="meter"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={quotaPct}
            aria-label={`${nodeTitle} · ${quotaLabel}`}
          >
            <span
              className={cx(styles.quotaFill, quotaTone)}
              style={{ '--quota-scale': quotaPct / 100 } as CSSProperties}
            />
          </span>
          <span className={styles.quotaPct}>{quotaPct}%</span>
        </span>
      )}
      <span className={cx(styles.cardAnchorDot, isActive && styles.cardAnchorDotActive)} aria-hidden="true" />
    </Button>
  )
}

export interface AccountRoutingCanvasProps {
  accounts: readonly ProviderAccountRecord[]
  workspaceId: string
  activeThread?: ConversationThread
  selectedAccountId?: string | null
  onSelectAccount?: (account: ProviderAccountRecord) => void
  onSetDefault?: (account: ProviderAccountRecord) => void
}

export function AccountRoutingCanvas({
  accounts,
  workspaceId,
  activeThread,
  selectedAccountId,
  onSelectAccount,
  onSetDefault
}: AccountRoutingCanvasProps) {
  const { t } = useTranslation('thread')

  if (accounts.length === 0) return null

  const ordered = THREAD_PROVIDERS.flatMap(provider => accounts.filter(acc => acc.provider === provider))
  if (ordered.length === 0) return null

  const distinctProviders = new Set(ordered.map(acc => acc.provider)).size
  const activeThreadAccId = threadAccountId(activeThread)

  const threadMatchedAccount = activeThread
    ? ordered.find(acc => acc.provider === activeThread.provider && (activeThreadAccId ? acc.id === activeThreadAccId : acc.isDefault))
      ?? ordered.find(acc => acc.provider === activeThread.provider)
    : undefined

  const activeAccount = (selectedAccountId ? ordered.find(acc => acc.id === selectedAccountId) : undefined)
    ?? threadMatchedAccount
    ?? ordered.find(acc => acc.isDefault)
    ?? ordered[0]

  const svgHeight = ordered.length * ROW_PITCH
  const hubY = svgHeight / 2

  const curves = ordered.map((account, index) => {
    const y1 = (index + 0.5) * ROW_PITCH
    const d = `M 0 ${y1} C 44 ${y1}, 52 ${hubY}, 96 ${hubY}`
    return { account, d, isActive: account.id === activeAccount.id }
  })
  // Paint standby curves first so the active accent Bezier curve sits cleanly on top.
  const sortedCurves = [...curves.filter(c => !c.isActive), ...curves.filter(c => c.isActive)]

  const activeDisplayLabel = formatProviderAccountLabel(activeAccount, t)
  const activeLabel = distinctProviders > 1 || isDefaultNamedAccount(activeAccount)
    ? `${threadProductName(activeAccount.provider)} · ${activeDisplayLabel}`
    : activeDisplayLabel
  const targetInThread = Boolean(threadMatchedAccount && threadMatchedAccount.id === activeAccount.id)

  const chipMenuItems: MenuEntry[] = ordered.map(acc => {
    const label = formatProviderAccountLabel(acc, t)
    return {
      type: 'check',
      label: distinctProviders > 1 || isDefaultNamedAccount(acc)
        ? `${threadProductName(acc.provider)} · ${label}`
        : label,
      icon: <AgentProviderIcon provider={acc.provider} size={14} />,
      checked: acc.id === activeAccount.id,
      onSelect: () => {
        onSelectAccount?.(acc)
        if (!acc.isDefault) onSetDefault?.(acc)
      }
    }
  })

  return (
    <section
      className={styles.canvas}
      aria-label={t('accounts.multi.canvasLabel')}
      data-ui="account-routing-canvas"
    >
      <div className={styles.canvasHeader}>
        <p className={styles.canvasTitle}>{t('accounts.multi.canvasTitle')}</p>
      </div>
      <div className={styles.canvasGrid}>
        <div className={styles.accountColumn}>
          {ordered.map(account => (
            <AccountRow
              key={account.id}
              account={account}
              workspaceId={workspaceId}
              activeThread={activeThread}
              isActive={account.id === activeAccount.id}
              inThisThread={Boolean(threadMatchedAccount && threadMatchedAccount.id === account.id)}
              showProviderName={distinctProviders > 1}
              onSelect={() => onSelectAccount?.(account)}
            />
          ))}
        </div>
        <div className={styles.curveColumn} aria-hidden="true">
          <svg
            className={styles.curveSvg}
            viewBox={`0 0 96 ${svgHeight}`}
            preserveAspectRatio="none"
            data-ui="account-routing-svg"
          >
            {sortedCurves.map(({ account, d, isActive }) => (
              <path
                key={account.id}
                d={d}
                vectorEffect="non-scaling-stroke"
                className={cx(styles.curve, isActive && styles.curveActive)}
                data-curve-account={account.id}
                data-curve-active={isActive ? 'true' : undefined}
              />
            ))}
          </svg>
        </div>
        <div className={styles.targetColumn}>
          <div className={styles.targetCard} data-ui="account-routing-target">
            <span className={styles.hubAnchorDot} aria-hidden="true" />
            <span className={styles.targetEyebrow}>
              {targetInThread ? t('accounts.multi.activeThreadTarget') : t('accounts.multi.defaultTarget')}
            </span>
            {ordered.length > 1 ? (
              <Menu
                label={t('accounts.multi.canvasLabel')}
                align="end"
                items={chipMenuItems}
                trigger={
                  <Button
                    size="sm"
                    variant="ghost"
                    className={styles.targetChip}
                    data-ui="routing-target-chip"
                  >
                    <span className={styles.targetChipInner}>
                      <span className={styles.targetChipDot} aria-hidden="true" />
                      <AgentProviderIcon provider={activeAccount.provider} size={14} />
                      <span className={styles.targetChipLabel}>{activeLabel}</span>
                    </span>
                    <ChevronDown size={12} aria-hidden="true" />
                  </Button>
                }
              />
            ) : (
              <div className={styles.targetChip} data-ui="routing-target-chip">
                <span className={styles.targetChipInner}>
                  <span className={styles.targetChipDot} aria-hidden="true" />
                  <AgentProviderIcon provider={activeAccount.provider} size={14} />
                  <span className={styles.targetChipLabel}>{activeLabel}</span>
                </span>
              </div>
            )}
            <p className={styles.reassurance}>{t('accounts.multi.reassurance')}</p>
          </div>
        </div>
      </div>
    </section>
  )
}
