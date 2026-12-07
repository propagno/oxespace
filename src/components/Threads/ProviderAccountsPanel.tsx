import { useEffect, useMemo, useState } from 'react'
import { THREAD_PROVIDERS, threadProductName } from '../../../shared/threadProviders'
import { ExternalLink, KeyRound, Plus, RefreshCw, Star, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AgentAccountContext, ProviderAccountRecord } from '../../../shared/types/agentAuth'
import type { ThreadProvider } from '../../../shared/types/thread'
import { useAccountStore, selectAccount } from '../../store/account.store'
import { useThreadStore } from '../../store/thread.store'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { Badge, Button, Dialog, Notice, Select, Spinner, TextField } from '../../ui'
import { humanizeError } from '../../utils/humanizeError'
import { accountContext, accountMessage } from './accountMessages'
import { AccountPoolSetting } from './AccountPoolSetting'
import { AccountRoutingCanvas, formatProviderAccountLabel } from './AccountRoutingCanvas'
import routingStyles from './AccountRoutingCanvas.module.css'

function AccountCard({
  context,
  accountRecord,
  showMultiBadge,
  onSetDefault,
  onDelete
}: {
  context: AgentAccountContext
  accountRecord?: ProviderAccountRecord
  showMultiBadge?: boolean
  onSetDefault?: (account: ProviderAccountRecord) => Promise<void>
  onDelete?: (account: ProviderAccountRecord) => Promise<void>
}) {
  const { t } = useTranslation('thread')
  const accountId = accountRecord?.isolated ? accountRecord.id : undefined
  const effectiveContext = accountId ? { ...context, accountId } : context
  const status = useAccountStore(selectAccount(effectiveContext))
  const [errorState, setErrorState] = useState<{ checkedAt: number | undefined; message: string }>({ checkedAt: undefined, message: '' })
  const [pending, setPending] = useState(false)
  const [codeInput, setCodeInput] = useState({ id: '', value: '' })
  const [manualCodeAttempt, setManualCodeAttempt] = useState<string | null>(null)
  const error = errorState.checkedAt === status?.checkedAt ? errorState.message : ''
  const attemptId = status?.attemptId
  const busy = Boolean(attemptId)
  const connected = status?.state === 'connected' && status.method === 'subscription'
  const canManualCode = status?.state === 'awaiting-browser' && context.provider !== 'codex' && Boolean(attemptId)
  const manualCode = Boolean(attemptId && manualCodeAttempt === attemptId)
  const showCodeForm = Boolean(attemptId) && (status?.state === 'awaiting-code' || (canManualCode && manualCode))
  const code = attemptId && codeInput.id === attemptId ? codeInput.value : ''
  const run = async (action: () => Promise<unknown>) => {
    setPending(true)
    setErrorState({ checkedAt: status?.checkedAt, message: '' })
    try { await action() }
    catch (cause) {
      const currentCheckedAt = selectAccount(effectiveContext)(useAccountStore.getState())?.checkedAt ?? status?.checkedAt
      setErrorState({ checkedAt: currentCheckedAt, message: humanizeError(cause, t('accounts.failed')) })
    } finally { setPending(false) }
  }

  const isIsolated = Boolean(accountRecord?.isolated)
  const headingTitle = isIsolated && accountRecord
    ? formatProviderAccountLabel(accountRecord, t)
    : threadProductName(context.provider)
  const headingSubtitle = isIsolated
    ? `${threadProductName(context.provider)} · ${t('accounts.multi.isolatedTag')}`
    : context.provider === 'claude'
      ? t('accounts.claudePlan')
      : context.provider === 'antigravity'
        ? t('accounts.antigravityPlan')
        : t('accounts.codexPlan')
  const showDefaultBadge = Boolean(accountRecord?.isDefault && (isIsolated || showMultiBadge))
  const canSetDefault = Boolean(accountRecord && !accountRecord.isDefault && (isIsolated || showMultiBadge) && onSetDefault)
  const canDelete = Boolean(accountRecord?.isolated && onDelete)

  return (
    <section
      className="thread-account-card"
      data-account-id={accountRecord?.id}
      data-account-isolated={isIsolated ? 'true' : undefined}
    >
      <div className="thread-account-heading">
        <AgentProviderIcon provider={context.provider} size={28} />
        <div>
          <strong>{headingTitle}</strong>
          <small>{headingSubtitle}</small>
        </div>
        {showDefaultBadge && <Badge intent="accent">{t('accounts.multi.defaultBadge')}</Badge>}
        {connected ? <Badge intent="success">{t('accounts.connected')}</Badge> : busy ? <Spinner label={t('accounts.busy')} /> : null}
      </div>
      <p>{accountMessage(status)}</p>
      {(status?.accountLabel || accountRecord?.email) && <small>{status?.accountLabel || accountRecord?.email}</small>}
      {showCodeForm && (
        <form
          className="thread-auth-code"
          onSubmit={e => {
            e.preventDefault()
            void run(async () => {
              await window.oxe!.agentAccount!.submitCode(attemptId!, code)
              setCodeInput({ id: '', value: '' })
            })
          }}
        >
          <label>
            {t('accounts.code')}
            <TextField
              autoComplete="off"
              type="password"
              value={code}
              onChange={e => setCodeInput({ id: attemptId!, value: e.target.value })}
            />
          </label>
          <Button variant="primary" type="submit" disabled={!code.trim() || pending}>{t('accounts.continue')}</Button>
        </form>
      )}
      <div className="thread-account-actions">
        {busy ? (
          <>
            <Button size="sm" disabled={pending} onClick={() => void run(() => window.oxe!.agentAccount!.cancel(attemptId!))}>
              {t('accounts.cancel')}
            </Button>
            {status?.canOpenBrowser && (
              <Button size="sm" icon={<ExternalLink size={12} />} disabled={pending} onClick={() => void run(() => window.oxe!.agentAccount!.openBrowser(attemptId!))}>
                {t('accounts.openBrowser')}
              </Button>
            )}
            {canManualCode && !manualCode && (
              <Button size="sm" variant="secondary" icon={<KeyRound size={12} aria-hidden="true" />} disabled={pending} onClick={() => setManualCodeAttempt(attemptId!)}>
                {t('accounts.pasteCodeToggle')}
              </Button>
            )}
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant={connected ? 'secondary' : 'primary'}
              disabled={pending || !window.oxe?.agentAccount}
              onClick={() => void run(() => useAccountStore.getState().login(effectiveContext))}
            >
              {connected ? t('accounts.reconnect') : isIsolated ? t('accounts.multi.signIn') : t('accounts.connect')}
            </Button>
            {connected && (
              <Button size="sm" disabled={pending || !window.oxe?.agentAccount} onClick={() => void run(() => useAccountStore.getState().logout(effectiveContext))}>
                {t('accounts.signOut')}
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              icon={<RefreshCw size={12} />}
              disabled={pending || !window.oxe?.agentAccount}
              onClick={() => void run(() => useAccountStore.getState().read(effectiveContext))}
            >
              {t('accounts.verify')}
            </Button>
            {canSetDefault && accountRecord && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Star size={12} aria-hidden="true" />}
                disabled={pending}
                onClick={() => void run(() => onSetDefault!(accountRecord))}
              >
                {t('accounts.multi.setDefault')}
              </Button>
            )}
            {canDelete && accountRecord && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Trash2 size={12} aria-hidden="true" />}
                disabled={pending}
                onClick={() => void run(() => onDelete!(accountRecord))}
              >
                {t('accounts.multi.remove')}
              </Button>
            )}
          </>
        )}
      </div>
      {error && <Notice intent="danger">{error}</Notice>}
    </section>
  )
}

export function ProviderAccountsPanel({ workspaceId, onClose }: { workspaceId: string; onClose: () => void }) {
  const { t } = useTranslation('thread')
  const thread = useThreadStore(state => state.snapshot?.thread)
  const accounts = useAccountStore(state => state.accounts)
  const matchingThread = thread && (thread.workspaceId === workspaceId || (thread.projectId && workspaceId === `thread:${thread.projectId}`)) ? thread : undefined
  const threadId = matchingThread?.id
  const threadProvider = matchingThread?.provider

  const [focusedAccountId, setFocusedAccountId] = useState<string | null>(null)
  const [addingAccount, setAddingAccount] = useState(false)
  const [newProvider, setNewProvider] = useState<ThreadProvider>(threadProvider ?? 'claude')
  const [newLabel, setNewLabel] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')
  const [createdNotice, setCreatedNotice] = useState<string | null>(null)

  const canCreateAccount = typeof window.oxe?.agentAccount?.createAccount === 'function'
  const isolatedKey = useMemo(
    () => accounts.filter(acc => acc.isolated).map(acc => `${acc.provider}:${acc.id}`).join('|'),
    [accounts]
  )

  useEffect(() => {
    const threadRef = threadId && threadProvider ? { id: threadId, provider: threadProvider } : undefined
    const refresh = () => {
      void useAccountStore.getState().loadAccounts()
      for (const provider of THREAD_PROVIDERS) {
        void useAccountStore.getState().read(accountContext(provider, workspaceId, threadRef))
      }
    }
    refresh()
    let lastFocus = Date.now()
    const focus = () => { if (Date.now() - lastFocus > 5000) { lastFocus = Date.now(); refresh() } }
    window.addEventListener('focus', focus)
    return () => { window.removeEventListener('focus', focus) }
  }, [workspaceId, threadId, threadProvider])

  useEffect(() => {
    if (!isolatedKey) return
    const threadRef = threadId && threadProvider ? { id: threadId, provider: threadProvider } : undefined
    for (const acc of useAccountStore.getState().accounts) {
      if (!acc.isolated) continue
      void useAccountStore.getState().read(accountContext(acc.provider, workspaceId, threadRef), acc.id)
    }
  }, [isolatedKey, workspaceId, threadId, threadProvider])

  const handleCreateAccount = async (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = newLabel.trim()
    if (!trimmed || creating) return
    setCreating(true)
    setCreateError('')
    setCreatedNotice(null)
    try {
      const created = await useAccountStore.getState().createAccount(newProvider, trimmed)
      if (created) {
        setFocusedAccountId(created.id)
        setNewLabel('')
        setAddingAccount(false)
        setCreatedNotice(t('accounts.multi.createdHint', { label: created.label }))
      }
    } catch (cause) {
      setCreateError(humanizeError(cause, t('accounts.failed')))
    } finally {
      setCreating(false)
    }
  }

  const handleSetDefault = async (account: ProviderAccountRecord) => {
    const updated = await useAccountStore.getState().setDefaultAccount(account.id)
    if (updated) setFocusedAccountId(updated.id)
  }

  const handleDelete = async (account: ProviderAccountRecord) => {
    const removed = await useAccountStore.getState().deleteAccount(account.id)
    if (removed && focusedAccountId === account.id) setFocusedAccountId(null)
  }

  return (
    <Dialog size="md" closeLabel={t('common.close')} title={t('accounts.title')} description={t('accounts.description')} onClose={onClose}>
      <div className="thread-accounts-body">
        {accounts.length > 0 && (
          <AccountRoutingCanvas
            accounts={accounts}
            workspaceId={workspaceId}
            activeThread={matchingThread}
            selectedAccountId={focusedAccountId}
            onSelectAccount={acc => setFocusedAccountId(acc.id)}
            onSetDefault={acc => void handleSetDefault(acc)}
          />
        )}
        {canCreateAccount && (
          <div className={routingStyles.toolbarRow}>
            <span className={routingStyles.toolbarLabel}>{t('accounts.multi.canvasLabel')}</span>
            <Button
              size="sm"
              variant="secondary"
              icon={<Plus size={12} aria-hidden="true" />}
              data-ui="add-account-toggle"
              onClick={() => {
                setAddingAccount(open => !open)
                setCreateError('')
              }}
            >
              {t('accounts.multi.addAccount')}
            </Button>
          </div>
        )}
        {addingAccount && canCreateAccount && (
          <form className={routingStyles.addForm} data-ui="add-account-form" onSubmit={e => void handleCreateAccount(e)}>
            <div className={routingStyles.addFormFields}>
              <Select
                label={t('accounts.multi.providerLabel')}
                value={newProvider}
                onChange={e => setNewProvider(e.target.value as ThreadProvider)}
                options={THREAD_PROVIDERS.map(provider => ({ value: provider, label: threadProductName(provider) }))}
              />
              <TextField
                label={t('accounts.multi.labelInput')}
                placeholder={t('accounts.multi.labelPlaceholder')}
                value={newLabel}
                autoFocus
                maxLength={80}
                onChange={e => setNewLabel(e.target.value)}
              />
            </div>
            {createError && <Notice intent="danger">{createError}</Notice>}
            <div className={routingStyles.addFormActions}>
              <Button size="sm" variant="ghost" disabled={creating} onClick={() => setAddingAccount(false)}>
                {t('common.cancel')}
              </Button>
              <Button size="sm" variant="primary" type="submit" loading={creating} disabled={!newLabel.trim() || creating}>
                {t('accounts.multi.createAction')}
              </Button>
            </div>
          </form>
        )}
        {createdNotice && <Notice intent="info">{createdNotice}</Notice>}
        {THREAD_PROVIDERS.map(provider => {
          const providerAccounts = accounts.filter(acc => acc.provider === provider)
          const defaultRecord = providerAccounts.find(acc => !acc.isolated)
          const isolatedRecords = providerAccounts.filter(acc => acc.isolated)
          const hasMultiple = providerAccounts.length > 1
          const baseContext = accountContext(provider, workspaceId, matchingThread)
          return (
            <div key={provider}>
              <AccountCard
                context={baseContext}
                accountRecord={defaultRecord}
                showMultiBadge={hasMultiple}
                onSetDefault={handleSetDefault}
              />
              {isolatedRecords.map(record => (
                <AccountCard
                  key={record.id}
                  context={baseContext}
                  accountRecord={record}
                  showMultiBadge={hasMultiple}
                  onSetDefault={handleSetDefault}
                  onDelete={handleDelete}
                />
              ))}
            </div>
          )
        })}
        <AccountPoolSetting />
        <p className="thread-account-note">{t('accounts.note')}</p>
      </div>
    </Dialog>
  )
}
