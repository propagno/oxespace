import { agentModeEnabled } from '../../app/agentMode'
import { RuntimePicker, runtimeApi, runtimeOf } from '../Agent/RuntimePicker'
import { useEffect, useRef, useState } from 'react'
import { effortLabel } from './effortLabel'
import { ChevronDown, Check, Eye, Pencil, RefreshCw, ShieldAlert, type LucideIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ConversationThread, ThreadConfiguration, ThreadModelCatalog, ThreadSnapshot } from '../../../shared/types/thread'
import { Button, ConfirmDialog, EmptyState, ErrorState, IconButton, InfoHint, LoadingState, Popover, SearchInput, Spinner, SwapLabel } from '../../ui'
import { THREAD_PROVIDERS, threadAgentName } from '../../../shared/threadProviders'
import { useAgentCreditsStore } from '../../store/agentCredits.store'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { ProviderQuotaRing, summarizeProviderQuota } from './ProviderQuotaRing'
import popoverStyles from './ThreadModelPopover.module.css'
import { humanizeError } from '../../utils/humanizeError'
import { compactModelLabel, modelChipName, resolveActiveModelId } from './threadModelName'
import { FailoverChip } from './BackupModels'
import { cacheBudget, onMemoryPressure } from '../../lib/memoryPressure'

const modelCatalogCache = new Map<string, { catalog: ThreadModelCatalog; at: number }>()
onMemoryPressure(() => modelCatalogCache.clear())

function rememberModels(key: string, catalog: ThreadModelCatalog): void {
  modelCatalogCache.delete(key)
  if (!catalog.models.length) return
  modelCatalogCache.set(key, { catalog, at: performance.now() })
  const limit = cacheBudget(24)
  while (modelCatalogCache.size > limit) modelCatalogCache.delete(modelCatalogCache.keys().next().value!)
}

function AccessOption({ label, hint, icon: Icon, selected, onClick }: {
  label: string; hint: string; icon: LucideIcon; selected: boolean; onClick: () => void
}) {
  return (
    <Button variant="ghost" size="sm" aria-label={`${label} ${hint}`} title={hint} aria-pressed={selected} onClick={onClick}>
      <Icon size={14} aria-hidden="true" />
      <span>{label}</span>
      {selected && <Check size={14} aria-hidden="true" />}
    </Button>
  )
}

export function ThreadConfigurationBar({ thread, narrow = false, compact = false, onConfigured, onError, openControl, onControlClosed }: {
  thread: ConversationThread; narrow?: boolean; compact?: boolean; onConfigured: (snapshot: ThreadSnapshot) => void; onError: (message: string) => void
  openControl: 'model' | 'effort' | 'permissions' | null; onControlClosed: () => void
}) {
  const { t, i18n: activeI18n } = useTranslation('thread')
  const isPt = activeI18n.language === 'pt-BR'
  const cacheKey = JSON.stringify([thread.provider, thread.accountId, thread.id, thread.configurationRevision])
  const cachedCatalog = modelCatalogCache.get(cacheKey)?.catalog
  const [catalog, setCatalog] = useState<ThreadModelCatalog>(() => cachedCatalog ?? { models: [] }), [loading, setLoading] = useState(!cachedCatalog), [error, setError] = useState('')
  const [saving, setSaving] = useState(false), [query, setQuery] = useState(''), [opened, setOpened] = useState<string | null>(null), [refresh, setRefresh] = useState(0)
  const [proposedAccess, setProposedAccess] = useState<ThreadConfiguration['access'] | null>(null), [proposedNetwork, setProposedNetwork] = useState(false), [proposedNever, setProposedNever] = useState(false), [proposedHooks, setProposedHooks] = useState(false)
  const accessTrigger = useRef<HTMLButtonElement>(null)
  const identity = useRef(thread.id); identity.current = thread.id
  const pickerOpen = opened === 'model' || opened === 'turn-settings' || opened === 'effort'
  const refreshCodexCatalog = thread.provider === 'codex' && pickerOpen
  useEffect(() => { if (openControl) setOpened(narrow ? 'turn-settings' : openControl) }, [openControl, narrow])
  useEffect(() => {
    let active = true
    const entry = refresh > 0 ? undefined : modelCatalogCache.get(cacheKey)
    const cached = entry?.catalog
    setLoading(!cached); setError(''); if (!cached) setCatalog({ models: [] })
    const api = window.oxe.thread
    if (!api?.models) { setLoading(false); setError(t('config.restartModels')); return }
    // Only the compact display can reuse a recent read. Refresh and opening
    // a picker still consult main, which owns the available model list.
    if (entry && !pickerOpen && performance.now() - entry.at < 10_000) {
      setCatalog(entry.catalog)
      return
    }
    void api.models(thread.id, refresh > 0 || refreshCodexCatalog).then(value => {
      if (!active) return
      rememberModels(cacheKey, value)
      setCatalog(value)
    }).catch(() => { if (active) setError(t('config.modelsFailed')) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
    // t is stable for a language; the catalog does not reload when it changes.
  }, [cacheKey, thread.id, refresh, pickerOpen, refreshCodexCatalog]) // eslint-disable-line react-hooks/exhaustive-deps
  const desired = thread.pendingConfiguration ?? thread
  const reportedModel = thread.contextReport?.model ?? thread.sessionModel
  const modelId = resolveActiveModelId({ chosen: desired.model, catalog, reported: reportedModel })
  const model = catalog.models.find(model => model.id === modelId)
  const effort = desired.reasoningEffort || model?.defaultEffort
  // With no known default the provider still chooses the model, so offer the efforts any model supports.
  const effortOptions = model?.efforts.length
    ? model.efforts
    : (!desired.model && (catalog.defaultKnown === false || !model) ? [...new Set(catalog.models.flatMap(value => value.efforts))] : [])
  const close = () => { setOpened(null); setQuery(''); setProposedAccess(null); setProposedNetwork(false); setProposedNever(false); setProposedHooks(false); onControlClosed() }
  const apply = async (configuration: ThreadConfiguration) => {
    const id = thread.id
    setSaving(true)
    try {
      if (!window.oxe.thread?.configure) throw Error(t('config.restart'))
      const snapshot = await window.oxe.thread.configure(id, configuration, thread.configurationRevision ?? 0)
      if (identity.current === id) { onConfigured(snapshot); close() }
    } catch (error) { if (identity.current === id) onError(humanizeError(error, t('config.applyFailed'))) }
    finally { if (identity.current === id) setSaving(false) }
  }
  // T57 / T58 §4: each control is a chip that names its value ("Model: Opus 5.5"); a change waiting for the next
  // message has a dashed border and says so in its tooltip.
  const byProviderCredits = useAgentCreditsStore(state => state.byProvider)
  const pendingChange = Boolean(thread.pendingConfiguration)
  const modelText = modelChipName({ chosen: desired.model, catalog, reported: thread.contextReport?.model ?? thread.sessionModel }) ?? (loading ? t('config.loadingModels') : t('config.providerDefault'))
  const visibleModelText = narrow || compact ? compactModelLabel(modelText) : modelText
  const accessText = desired.access === 'full-access' ? t('config.fullAccess') : desired.access === 'workspace-write' ? t('config.chip.canEdit') : t('config.readOnly')
  const effortText = effort ? effortLabel(t, effort) : t('config.automatic')
  const selector = (kind: 'model' | 'effort' | 'permissions', label: string, text: string, children: React.ReactNode, disabled = false, badge?: string, Icon?: LucideIcon, fullText = text, rawBody = false) => <Popover open={opened === kind} onOpenChange={open => { if (open) setOpened(kind); else if (!proposedAccess && !proposedNetwork && !proposedNever && !proposedHooks) close() }}
    side="top" align="end" sideOffset={6} label={label} className={`thread-config-popover is-${kind === 'effort' ? 'model' : kind}`}
    trigger={<Button ref={kind === 'permissions' ? accessTrigger : undefined} type="button" variant="ghost" size="sm" className={`thread-config-trigger thread-chip is-${kind}`} data-access={kind === 'permissions' ? desired.access ?? 'read-only' : undefined} data-pending={pendingChange || undefined}
      aria-label={`${t(`config.chip.${kind}`)}: ${fullText}`} disabled={saving || disabled} title={pendingChange ? `${t(`config.chip.${kind}`)}: ${fullText} · ${t('config.chip.pending')}` : `${t(`config.chip.${kind}`)}: ${fullText}`}>
      {kind === 'model' ? <i className="thread-chip-dot" data-provider={thread.provider} aria-hidden="true" /> : Icon && <Icon size={14} aria-hidden="true" />}<SwapLabel className="thread-chip-text" text={text} />{badge && <i className="thread-config-badge">{badge}</i>}{saving ? <Spinner size="sm" label={t('config.saving')} /> : <ChevronDown size={12} aria-hidden="true" />}</Button>}>
      {rawBody ? children : <><header>{label}{kind === 'model' && <IconButton size="sm" label={t('config.refreshModels')} title={t('config.refreshModels')} onClick={() => setRefresh(value => value + 1)} disabled={loading} icon={<RefreshCw size={14} aria-hidden="true" />} />}</header><div className="thread-config-scroll">{children}</div></>}
  </Popover>
  const accessIcon = desired.access === 'full-access' ? ShieldAlert : desired.access === 'workspace-write' ? Pencil : Eye
  const allowSearch = catalog.models.length > 5
  const term = allowSearch ? query.trim().toLowerCase() : ''
  const matches = term ? catalog.models.filter(value => `${value.label} ${value.id}`.toLowerCase().includes(term)) : catalog.models
  const modelContent = <>
    {allowSearch && <SearchInput size="sm" className={popoverStyles.search} aria-label={t('config.filterModels')} placeholder={t('config.searchModels')} value={query} onChange={setQuery} />}
    {error ? <ErrorState compact title={error} onRetry={() => setRefresh(value => value + 1)} retryLabel={t('common.tryAgain')} /> : loading ? <LoadingState label={t('config.loadingModels')} /> : !catalog.models.length ? <EmptyState compact title={t('config.noModels')} /> : !matches.length ? <p role="status" className={popoverStyles.noMatches}>{t('config.noModelMatches')}</p> : <div className="thread-config-options">{matches.map(value => <Button variant="ghost" size="sm" key={value.id} aria-pressed={modelId === value.id} onClick={() => void apply({ model: value.id, ...(effort && value.efforts.includes(effort) ? { reasoningEffort: effort } : value.defaultEffort ? { reasoningEffort: value.defaultEffort } : {}) })}><span><strong>{value.label}</strong>{' '}<small>{value.description}</small></span>{modelId === value.id && <Check size={14} aria-hidden="true" />}</Button>)}</div>}
  </>
  const activeQuota = summarizeProviderQuota(byProviderCredits[thread.provider], isPt)
  const unifiedModelPopover = (
    <div className={popoverStyles.shell} data-testid="unified-model-popover">
      <div className={popoverStyles.rail} aria-label={t('dialogs.agent')}>
        {THREAD_PROVIDERS.map(item => {
          const isCurrent = item === thread.provider
          const quota = summarizeProviderQuota(byProviderCredits[item], isPt)
          const tip = quota.label ? `${threadAgentName(item)} · ${quota.label}` : threadAgentName(item)
          return (
            <Button
              key={item}
              type="button"
              variant="ghost"
              size="sm"
              className={popoverStyles.railBtn}
              aria-pressed={isCurrent}
              disabled={!isCurrent}
              title={tip}
              aria-label={tip}
            >
              <ProviderQuotaRing usedPct={quota.usedPct} tone={quota.tone} size={30} />
              <AgentProviderIcon provider={item} size={15} />
            </Button>
          )
        })}
      </div>
      <div className={popoverStyles.pane}>
        <div className={popoverStyles.paneHead}>
          <div className={popoverStyles.paneTitle}>
            <strong>{threadAgentName(thread.provider)}</strong>
            {activeQuota.label && <small>{activeQuota.label}</small>}
          </div>
          <IconButton size="sm" label={t('config.refreshModels')} title={t('config.refreshModels')} onClick={() => setRefresh(value => value + 1)} disabled={loading} icon={<RefreshCw size={13} aria-hidden="true" />} />
        </div>
        <div className={popoverStyles.paneBody}>{modelContent}</div>
        {effortOptions.length > 0 && (
          <div className={popoverStyles.effortFooter} data-testid="unified-effort-footer">
            <span className={popoverStyles.effortLabel}>{t('config.chip.effort')}</span>
            <div className={popoverStyles.effortPills} role="group" aria-label={t('config.selectEffort')}>
              {effortOptions.map(value => (
                <Button
                  key={value}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={popoverStyles.effortPill}
                  aria-pressed={effort === value}
                  onClick={() => void apply({ ...(model ? { model: model.id } : {}), reasoningEffort: value })}
                >
                  {effortLabel(t, value)}
                </Button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
  const effortContent = <div className="thread-config-options">{effortOptions.map(value => <Button variant="ghost" size="sm" key={value} aria-pressed={effort === value} onClick={() => void apply({ ...(model ? { model: model.id } : {}), reasoningEffort: value })}><span>{effortLabel(t, value)}</span>{effort === value && <Check size={14} aria-hidden="true" />}</Button>)}</div>
  const project = thread.rootPath.split(/[\\/]/).filter(Boolean).at(-1) ?? thread.rootPath
  const permissionsContent = <div className="thread-config-options thread-permission-options">
    <div className="thread-access-header">
      <details className="thread-access-details">
        <summary>{t('config.access')}</summary>
        <div className="thread-access-guide">
          <code dir="auto">{thread.rootPath}</code>
          <span><strong>{t('config.readOnly')}</strong> {thread.provider === 'claude' ? t('config.readOnlyClaude') : t('config.readOnlyCodex')}</span>
          <span><strong>{thread.provider === 'claude' ? t('config.nativePermissions') : t('config.workspaceAccess')}</strong> {thread.provider === 'claude' ? t('config.nativeHint') : t('config.workspaceHint')}</span>
          <span><strong>{t('config.fullAccess')}</strong> {t('config.fullHint')}</span>
        </div>
      </details>
      <span className="thread-permission-project" role="note" tabIndex={0} title={thread.rootPath} aria-label={thread.rootPath}>{project}</span>
    </div>
    <AccessOption icon={Eye} label={t('config.readOnly')} selected={!desired.access || desired.access === 'read-only'}
      hint={thread.provider === 'claude' ? t('config.readOnlyClaude') : t('config.readOnlyCodex')}
      onClick={() => void apply({ access: 'read-only', networkAccess: false, hooksEnabled: false })} />
    <AccessOption icon={Pencil} selected={desired.access === 'workspace-write'}
      label={thread.provider === 'claude' ? t('config.nativePermissions') : t('config.workspaceAccess')}
      hint={thread.provider === 'claude' ? t('config.nativeHint') : t('config.workspaceHint')}
      onClick={() => { setProposedAccess('workspace-write'); setOpened(null) }} />
    <AccessOption icon={ShieldAlert} label={t('config.fullAccess')} hint={t('config.fullHint')}
      selected={desired.access === 'full-access'} onClick={() => { setProposedAccess('full-access'); setOpened(null) }} />
    {thread.provider === 'codex' && desired.access === 'workspace-write' && <Button variant="ghost" size="sm" aria-pressed={Boolean(desired.networkAccess)} onClick={() => { if (desired.networkAccess) void apply({ networkAccess: false }); else { setProposedNetwork(true); setOpened(null) } }}><span><strong>{t('config.network')}</strong><small>{desired.networkAccess ? t('config.networkAllowed') : t('config.networkBlocked')}</small></span>{desired.networkAccess && <Check size={14} aria-hidden="true" />}</Button>}
    {thread.provider === 'codex' && <>
      <div className="thread-config-section-label">
        {t('config.approvals')}<InfoHint content={t('config.codexHint')} label={t('config.approvals')} />
      </div>
      {(['untrusted', 'on-request'] as const).map(policy => {
        const selected = (desired.approvalPolicy ?? 'on-request') === policy
        return <Button variant="ghost" size="sm" key={policy} aria-pressed={selected} onClick={() => void apply({ approvalPolicy: policy })}>
          <span>{policy === 'untrusted' ? t('config.untrusted') : t('config.onRequest')}</span>
          {selected && <Check size={14} aria-hidden="true" />}
        </Button>
      })}
      <Button variant="ghost" size="sm" aria-pressed={desired.approvalPolicy === 'never'} title={t('config.neverHint')} aria-description={t('config.neverHint')}
        onClick={() => { setProposedNever(true); setOpened(null) }}>
        <span>{t('config.denyRequests')}</span>
        {desired.approvalPolicy === 'never' && <Check size={14} aria-hidden="true" />}
      </Button>
    </>}
    {thread.provider === 'claude' && (desired.access ?? 'read-only') !== 'read-only' && <><p className="thread-config-section-label">{t('config.native')}</p><Button variant="ghost" size="sm" title={desired.hooksEnabled ? t('config.hooksOn') : t('config.hooksOff')} aria-pressed={Boolean(desired.hooksEnabled)} onClick={() => { if (desired.hooksEnabled) void apply({ hooksEnabled: false }); else { setProposedHooks(true); setOpened(null) } }}><span><strong>{t('config.hooks')}</strong><small>{desired.hooksEnabled ? t('config.enabledHere') : t('config.disabledHere')}</small></span>{desired.hooksEnabled && <Check size={14} aria-hidden="true" />}</Button></>}
    {thread.provider !== 'codex' && desired.access === 'workspace-write' && <><p className="thread-config-section-label">{t('config.mode')}</p><Button variant="ghost" size="sm" role="switch" aria-checked={desired.mode === 'acceptEdits'} className="thread-config-switch" title={t('config.autoAcceptHint')} aria-description={t('config.autoAcceptHint')} onClick={() => void apply({ mode: desired.mode === 'acceptEdits' ? 'default' : 'acceptEdits' })}><span><strong>{t('config.autoAccept')}</strong><small>{t('config.commandsAsk')}</small></span><i aria-hidden="true" /></Button></>}
  </div>
  return <div className="thread-configuration" aria-label={t('config.label')}>
    {agentModeEnabled && thread.projectId?.startsWith('oxeagent:') && runtimeApi() ? <>
      <RuntimePicker key={thread.id} target={{ kind: 'direct', conversationId: thread.id }} root={thread.rootPath} initial={runtimeOf(thread)}/>
      {selector('permissions', t('config.permissions'), accessText, <div className="thread-config-scroll">{permissionsContent}</div>, false, thread.provider === 'codex' && desired.access !== 'read-only' && desired.approvalPolicy === 'never' ? t('config.never') : undefined, accessIcon, accessText, true)}
    </> : narrow ? <><Popover open={opened === 'turn-settings'} onOpenChange={open => { if (open) setOpened('turn-settings'); else if (!proposedAccess && !proposedNetwork && !proposedNever && !proposedHooks) close() }}
      side="top" align="end" sideOffset={6} label={t('config.turnSettings')} className="thread-config-popover is-turn-settings"
      trigger={<Button ref={accessTrigger} type="button" variant="ghost" size="sm" className="thread-config-trigger thread-chip is-model is-turn-settings" data-access={desired.access ?? 'read-only'} data-pending={pendingChange || undefined}
        aria-label={t('config.turnSettings')} disabled={saving} title={`${t('config.turnSettings')}: ${modelText} · ${accessText}`}>
        <i className="thread-chip-dot" data-provider={thread.provider} aria-hidden="true" /><span className="thread-chip-text">{visibleModelText}</span>{desired.access === 'full-access' && <ShieldAlert size={13} className="thread-chip-access-indicator" aria-hidden="true" />}{saving ? <Spinner size="sm" label={t('config.saving')} /> : <ChevronDown size={12} aria-hidden="true" />}</Button>}>
      <header>{t('config.turnSettings')}<IconButton size="sm" label={t('config.refreshModels')} title={t('config.refreshModels')} onClick={() => setRefresh(value => value + 1)} disabled={loading} icon={<RefreshCw size={14} aria-hidden="true" />} /></header>
      <div className="thread-config-scroll"><p className="thread-config-section-label">{t('config.chip.model')}</p>{modelContent}{effortOptions.length > 0 && <><p className="thread-config-section-label">{t('config.chip.effort')}</p>{effortContent}</>}{permissionsContent}</div>
    </Popover><FailoverChip thread={thread} /></> : <>
      <div className="thread-model-group" role="group" aria-label={t('config.selectModel')}>
        {selector('model', t('config.selectModel'), visibleModelText, unifiedModelPopover, false, undefined, undefined, modelText, true)}
        {effortOptions.length > 0 && selector('effort', t('config.selectEffort'), effortText, unifiedModelPopover, false, undefined, undefined, effortText, true)}
      </div>
      <FailoverChip thread={thread} />
      {selector('permissions', t('config.permissions'), accessText, <div className="thread-config-scroll">{permissionsContent}</div>, false, thread.provider === 'codex' && desired.access !== 'read-only' && desired.approvalPolicy === 'never' ? t('config.never') : undefined, accessIcon, accessText, true)}
    </>}
    {proposedAccess && <ConfirmDialog cancelLabel={t('common.cancel')} returnFocusTo={() => accessTrigger.current} busy={saving} danger={proposedAccess === 'full-access'}
      title={proposedAccess === 'full-access' ? t('config.expandTitle') : t('config.changeTitle')}
      description={proposedAccess === 'full-access' ? t('config.expandBody') : thread.provider === 'claude' ? t('config.nativeBody') : t('config.workspaceBody')}
      confirmLabel={proposedAccess === 'full-access' ? t('config.expandConfirm') : t('config.applyAccess')}
      onCancel={() => setProposedAccess(null)} onConfirm={() => void apply({ access: proposedAccess })}>
      <p className="thread-access-directory">{thread.rootPath}</p>
      <p>{t('config.appliesHere')}</p>
    </ConfirmDialog>}
    {proposedNetwork && <ConfirmDialog cancelLabel={t('common.cancel')} returnFocusTo={() => accessTrigger.current} busy={saving} danger title={t('config.networkTitle')} description={t('config.networkBody')} confirmLabel={t('config.networkConfirm')} onCancel={() => setProposedNetwork(false)} onConfirm={() => void apply({ networkAccess: true })} />}
    {proposedNever && <ConfirmDialog cancelLabel={t('common.cancel')} returnFocusTo={() => accessTrigger.current} busy={saving} danger title={t('config.neverTitle')} description={t('config.neverBody')} confirmLabel={t('config.denyRequests')} onCancel={() => setProposedNever(false)} onConfirm={() => void apply({ approvalPolicy: 'never' })} />}
    {proposedHooks && <ConfirmDialog cancelLabel={t('common.cancel')} returnFocusTo={() => accessTrigger.current} busy={saving} danger title={t('config.hooksTitle')} description={t('config.hooksBody')} confirmLabel={t('config.hooksConfirm')} onCancel={() => setProposedHooks(false)} onConfirm={() => void apply({ hooksEnabled: true })} />}
    {!narrow && thread.pendingConfiguration && <small className="thread-config-pending" title={t('config.nextTurnTitle')}>{t('config.nextTurn')}</small>}
    {!narrow && desired.mode === 'acceptEdits' && <small>{t('config.autoEdit')}</small>}
  </div>
}
