import { useId, useState, type ReactElement, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { THREAD_PROVIDERS, threadProductName } from '../../../shared/threadProviders'
import type { AgentReadiness } from '../../../shared/types/agent'
import type { ConversationThread, ThreadProvider } from '../../../shared/types/thread'
import { selectAccount, useAccountStore } from '../../store/account.store'
import { useThreadStore } from '../../store/thread.store'
import { Button, Select, SettingsSection } from '../../ui'
import { formatDateTime, formatNumber } from '../../utils/formatTime'
import { accountContext } from '../Threads/accountMessages'
import { capabilityState, commandEntries, featureKeys, modelIds, sourceThread, versionNumber } from './capabilityCenterModel'
import styles from './CapabilityCenter.module.css'

function timestamp(value?: number | null) {
  if (!value || !Number.isFinite(new Date(value).getTime())) return null
  return <time dateTime={new Date(value).toISOString()}>{formatDateTime(value)}</time>
}

function Disclosure({ label, children }: { label: string; children: ReactNode }): ReactElement {
  const [open, setOpen] = useState(false)
  const id = useId()
  const Chevron = open ? ChevronDown : ChevronRight
  return <div className={styles.fold}>
    <Button variant="ghost" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
      icon={<Chevron size={14} aria-hidden="true" />}>{label}</Button>
    <div id={id} hidden={!open}>{children}</div>
  </div>
}

type CenterProps = { readiness: AgentReadiness[]; lastHealthCheckAt: number | null }

export function CapabilityCenter({ readiness, lastHealthCheckAt }: CenterProps): ReactElement {
  const { t } = useTranslation('settings', { keyPrefix: 'capcenter' })
  const selectedId = useThreadStore(state => state.selectedId)
  const threads = useThreadStore(state => state.threads)
  const hidden = useThreadStore(state => state.hiddenProjects)
  const current = useThreadStore(state => state.snapshot?.thread)
  const selected = current && current.id === selectedId && !current.archived && !hidden.includes(current.projectId)
    && !current.projectId.startsWith('oxeagent:') ? current : undefined
  const [provider, setProvider] = useState<ThreadProvider>(() =>
    selected?.provider ?? threads.find(item => item.id === selectedId)?.provider ?? THREAD_PROVIDERS[0])
  const row = sourceThread(provider, threads, selectedId, hidden)
  const thread = selected?.provider === provider && (!row || selected.updatedAt >= row.updatedAt || row.id !== selected.id)
    ? selected : row
  const cli = readiness.find(item => item.provider === provider)
  // Use the same scope as ThreadView, without initiating a login or token refresh.
  const defaultId = useAccountStore(state => state.accounts.find(item => item.provider === provider && item.isDefault)?.id)
  const builtinId = `default:${provider}`
  const accountId = thread?.accountId ?? defaultId ?? builtinId
  const snapshot = useAccountStore(selectAccount(accountContext(provider, thread?.workspaceId ?? '', thread), thread?.accountId))
  const account = thread && snapshot?.provider === provider && (snapshot.accountId ?? builtinId) === accountId
    ? snapshot : undefined
  const manifest = thread?.capabilities?.provider === provider ? thread.capabilities : undefined
  const features = featureKeys.flatMap(key => {
    const feature = manifest?.features?.[key]
    return feature ? [{ key, feature }] : []
  })
  const unknown = t('state.unknown')
  const version = versionNumber(manifest?.providerVersion)
  const protocol = manifest?.protocolVersion
  const missing = cli?.status === 'missing'

  return <SettingsSection title={t('title')} actions={
    <Select aria-label={t('provider')} value={provider} onChange={event => setProvider(event.target.value as ThreadProvider)}
      options={THREAD_PROVIDERS.map(value => ({ value, label: threadProductName(value) }))} />
  }>
    <div className={styles.center}>
      <dl className={styles.facts}>
        <div>
          <dt>{t('installed')}</dt>
          <dd>{missing ? t('missing') : versionNumber(cli?.version) ?? unknown}</dd>
          <dd className={styles.note}>{t('health')} · {timestamp(lastHealthCheckAt) ?? unknown}</dd>
        </div>
        <div>
          <dt>{t('authentication')}</dt>
          <dd>{account ? t(`auth.${account.state}`) : unknown}
            {account?.state === 'connected' && account.method !== 'unknown' && <> · {t(`method.${account.method}`)}</>}
          </dd>
          <dd className={styles.note}>{t('saved')} · {timestamp(account?.checkedAt) ?? unknown}</dd>
        </div>
        <div>
          <dt>{t('session')}</dt>
          <dd>{thread ? t(thread.id === selectedId ? 'selected' : 'latest') : t('noSession')}</dd>
          {thread && <dd className={styles.note}>{t('updated')} · {timestamp(thread.updatedAt) ?? unknown}</dd>}
        </div>
      </dl>
      <Disclosure label={`${t('evidence')} · ${features.length ? formatNumber(features.length) : unknown}`}>
        {version && <p>{t('sessionVersion')} · {version}</p>}
        {protocol && /^\d+(?:[.-]\d+){0,3}$/.test(protocol) && <p>{t('protocol')} · {protocol}</p>}
        {features.length ? <ul>
          {features.map(({ key, feature }) => {
            const state = capabilityState(feature)
            return <li key={key}>
              <span>{t(`feature.${key}`)}</span>
              <span className={styles.result}>
                <strong data-state={state}>{t(`state.${state}`)}</strong>
                <small>{t(`proof.${feature.verified}`)}</small>
              </span>
            </li>
          })}
        </ul> : <p>{t('noEvidence')}</p>}
      </Disclosure>
      {/* Changing source drops even pending results, including account switches on the same thread. */}
      <Catalogs key={JSON.stringify([provider, thread?.id, thread?.workspaceId, thread?.rootPath, accountId,
        thread?.nativeSessionId, thread?.agentProfileId, thread?.generation, thread?.configurationRevision, versionNumber(cli?.version), missing])}
        provider={provider} thread={thread} missing={missing} />
    </div>
  </SettingsSection>
}

interface CatalogResult {
  models?: string[]
  commands?: ReturnType<typeof commandEntries>
  warning: boolean
  updatedAt?: number
}

function Catalogs({ provider, thread, missing }: {
  provider: ThreadProvider; thread?: ConversationThread; missing: boolean
}): ReactElement {
  const { t } = useTranslation('settings', { keyPrefix: 'capcenter' })
  const [result, setResult] = useState<CatalogResult>()
  const [loading, setLoading] = useState(false)
  const api = window.oxe?.thread
  const canModels = !missing && Boolean(thread ? api?.models : api?.providerModels)
  const canCommands = !missing && Boolean(thread && api?.commands)

  async function refresh() {
    setLoading(true)
    setResult(undefined)
    const [models, commands] = await Promise.allSettled([
      (async () => {
        if (!canModels) return
        const catalog = thread ? await api?.models?.(thread.id, true) : await api?.providerModels?.(provider, undefined, true)
        return catalog && modelIds(catalog)
      })(),
      (async () => {
        if (!thread || !canCommands) return
        const catalog = await api?.commands(thread.id, true)
        return catalog && { entries: commandEntries(provider, catalog), warning: Boolean(catalog.warning || catalog.messageCode) }
      })()
    ])
    const ids = models.status === 'fulfilled' ? models.value : undefined
    const list = commands.status === 'fulfilled' ? commands.value : undefined
    setResult({ models: ids, commands: list?.entries, warning: list?.warning ?? false, updatedAt: ids || list ? Date.now() : undefined })
    setLoading(false)
  }

  const failure = result && ((canModels && !result.models) || (canCommands && !result.commands))
  const summary = (enabled: boolean, count?: number) => {
    if (!enabled) return t('state.unavailable')
    if (loading) return t('loading')
    if (!result) return t('state.unknown')
    return count === undefined ? t('failed') : formatNumber(count)
  }

  return <>
    <div className={styles.toolbar}>
      <Button size="sm" loading={loading} disabled={!canModels && !canCommands}
        onClick={() => void refresh()} icon={<RefreshCw size={14} aria-hidden="true" />}>
        {loading ? t('loading') : t('refresh')}
      </Button>
      <span role="status">{loading ? t('loading') : failure ? t('retry') : result?.warning ? t('partial')
        : result?.updatedAt ? t('loaded') : t('state.unknown')}</span>
    </div>
    {result?.updatedAt && <p className={styles.note}>{t('updated')} · {timestamp(result.updatedAt)}</p>}
    <p className={styles.note}>{thread ? t('catalogHint') : t('noSessionHint')}</p>
    <Disclosure label={`${t('models')} · ${summary(canModels, result?.models?.length)}`}>
      {result?.models?.length ? <ul>{result.models.map(id => <li key={id}><code>{id}</code></li>)}</ul>
        : <p>{result?.models ? t('empty') : summary(canModels)}</p>}
    </Disclosure>
    <Disclosure label={`${t('commands')} · ${summary(canCommands, result?.commands?.length)}`}>
      {result?.warning && <p>{t('partial')}</p>}
      {result?.commands?.length ? <ul>{result.commands.map(command => <li key={command.name}>
        <code>/{command.name}</code><span>{t(`command.${command.kind}`)}</span>
      </li>)}</ul> : <p>{result?.commands ? t('empty') : summary(canCommands)}</p>}
    </Disclosure>
  </>
}
