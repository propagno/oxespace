import { useEffect, useState, type ReactElement } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { THREAD_PROVIDERS, threadAgentName } from '../../../shared/threadProviders'
import type { ConversationThread, ThreadModelCatalog, ThreadProvider } from '../../../shared/types/thread'
import { useAgentCreditsStore } from '../../store/agentCredits.store'
import { Button, LoadingState, Popover, SwapLabel, TextField } from '../../ui'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { effortLabel } from './effortLabel'
import { ProviderQuotaRing, summarizeProviderQuota } from './ProviderQuotaRing'
import { compactModelLabel } from './threadModelName'
import popoverStyles from './ThreadModelPopover.module.css'
import styles from './NewConversationScreen.module.css'

/** What the person chose for the conversation that is about to start; empty is the provider's default. */
export interface NewConversationModelChoice { model?: string; reasoningEffort?: string }

/**
 * OXE-538 · the catalog seam. A new conversation has no id yet, so its catalog is the one main already holds for a
 * conversation of the same agent in the same folder: thread.models(id) answers from main's model cache under the same key
 * (provider, CLI, folder; thread-models.ts), which lane K (OXE-517) warms shortly after launch. Another folder of the same
 * agent is the fallback. No conversation of that agent at all: no catalog, and only the provider's default is offered;
 * nothing ever starts a CLI to paint this screen.
 */
export function modelSourceThread(threads: readonly ConversationThread[], provider: ThreadProvider | undefined, rootPath: string | undefined): string | undefined {
  if (!provider) return undefined
  const candidates = threads.filter(thread => thread.provider === provider && !thread.archived && !thread.parentThreadId).sort((a, b) => b.updatedAt - a.updatedAt)
  return (candidates.find(thread => thread.rootPath === rootPath) ?? candidates[0])?.id
}

/** Catalogs read in this window, by agent and source conversation, so reopening the picker is instant. */
const catalogs = new Map<string, ThreadModelCatalog>()

/**
 * The model and effort picker of the new-conversation screen (OXE-538), beside Send as in VS Code, Claude and Codex.
 * It paints "Provider default" at once and reads the catalog only when the person opens it.
 */
export function NewConversationModelPicker({ provider, installedProviders, onProviderChange, sourceId, rootPath, value, disabled, onChange }: {
  provider?: ThreadProvider
  installedProviders?: readonly ThreadProvider[]
  onProviderChange?: (next: ThreadProvider) => void
  sourceId?: string
  rootPath?: string
  value: NewConversationModelChoice
  disabled: boolean
  onChange: (next: NewConversationModelChoice) => void
}): ReactElement {
  const { t, i18n: activeI18n } = useTranslation('thread')
  const isPt = activeI18n.language === 'pt-BR'
  const byProviderCredits = useAgentCreditsStore(state => state.byProvider)
  const canQueryProvider = Boolean(provider && typeof window.oxe?.thread?.providerModels === 'function')
  const canLoad = Boolean(sourceId || canQueryProvider)
  const key = `${provider ?? ''}:${sourceId ?? rootPath ?? ''}`
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [state, setState] = useState<{ key: string; catalog?: ThreadModelCatalog; loading: boolean; failed: boolean }>({ key: '', loading: false, failed: false })
  const catalog = state.key === key ? state.catalog ?? catalogs.get(key) : catalogs.get(key)
  const load = (): void => {
    const api = window.oxe?.thread
    if (!provider || (provider !== 'codex' && catalogs.has(key))) { setState({ key, catalog: catalogs.get(key), loading: false, failed: false }); return }
    const request = provider === 'codex' && api?.providerModels
      ? () => api.providerModels!('codex', rootPath, true)
      : sourceId && api?.models
        ? () => provider === 'codex' ? api.models!(sourceId, true) : api.models!(sourceId)
      : api?.providerModels
        ? () => api.providerModels!(provider, rootPath)
        : null
    if (!request) { setState({ key, catalog: catalogs.get(key), loading: false, failed: false }); return }
    setState({ key, loading: !catalogs.has(key), failed: false })
    void request().then(result => {
      if (result.models.length) catalogs.set(key, result)
      else catalogs.delete(key)
      setState(current => current.key === key ? { key, catalog: result, loading: false, failed: false } : current)
    }, () => setState(current => current.key === key ? { key, loading: false, failed: true } : current))
  }
  useEffect(() => {
    if (open) load()
  }, [open, key]) // eslint-disable-line react-hooks/exhaustive-deps
  const model = catalog?.models.find(item => item.id === value.model)
  const label = value.model ? compactModelLabel(model?.label ?? value.model) : t('opening.modelDefault')
  const fullTriggerLabel = `${label}${value.reasoningEffort ? ` · ${effortLabel(t, value.reasoningEffort)}` : ''}`
  const efforts = model?.efforts ?? (catalog?.models.find(item => item.id === catalog.defaultModel)?.efforts ?? [])
  const pick = (next: NewConversationModelChoice): void => { onChange(next); setOpen(false); setQuery('') }
  const railProviders = installedProviders && installedProviders.length > 0 ? installedProviders : THREAD_PROVIDERS
  const filteredModels = (catalog?.models ?? []).filter(item => !query.trim() || `${item.label} ${item.id}`.toLowerCase().includes(query.trim().toLowerCase()))
  const activeQuota = provider ? summarizeProviderQuota(byProviderCredits[provider], isPt) : { usedPct: null, tone: 'none' as const, label: '' }

  return <Popover label={t('opening.modelLabel')} open={open} side="bottom" align="end" sideOffset={8} className={popoverStyles.popover} onOpenChange={next => { setOpen(next); if (!next) setQuery('') }}
    trigger={<Button variant="ghost" size="sm" data-ui="new-conversation-model" className={styles.modelPicker} disabled={disabled || !provider}
      title={fullTriggerLabel} aria-label={`${t('opening.modelLabel')}: ${fullTriggerLabel}`}>
      <SwapLabel text={value.model || value.reasoningEffort ? fullTriggerLabel : t('opening.modelShort')} />
      <ChevronDown size={12} aria-hidden="true" />
    </Button>}>
    <div className={popoverStyles.shell}>
      {onProviderChange && (
        <div className={popoverStyles.rail} role="group" aria-label={t('dialogs.agent')}>
          {railProviders.map(item => {
            const isCurrent = item === provider
            const quota = summarizeProviderQuota(byProviderCredits[item], isPt)
            const tip = quota.label ? `${threadAgentName(item)} · ${quota.label}` : threadAgentName(item)
            return (
              <Button
                key={item}
                variant="ghost"
                size="sm"
                className={popoverStyles.railBtn}
                aria-pressed={isCurrent}
                title={tip}
                aria-label={tip}
                onClick={() => { setQuery(''); onProviderChange(item) }}
              >
                <ProviderQuotaRing usedPct={quota.usedPct} tone={quota.tone} size={30} />
                <AgentProviderIcon provider={item} size={15} />
              </Button>
            )
          })}
        </div>
      )}
      <div className={popoverStyles.pane} role="group" aria-label={t('opening.modelLabel')}>
        {provider && (
          <div className={popoverStyles.paneHead}>
            <div className={popoverStyles.paneTitle}>
              <strong>{threadAgentName(provider)}</strong>
              {activeQuota.label && <small>{activeQuota.label}</small>}
            </div>
          </div>
        )}
        <div className={popoverStyles.paneBody}>
          {(catalog?.models.length ?? 0) > 5 && (
            <TextField aria-label={t('config.filterModels')} placeholder={t('config.searchModels')} value={query} onChange={event => setQuery(event.target.value)} />
          )}
          <div className={styles.modelOptions}>
            <Button variant="ghost" size="sm" aria-pressed={!value.model} data-model="default" onClick={() => pick({})}>
              <span>{t('opening.modelDefault')}</span>{!value.model && <Check size={14} aria-hidden="true" />}
            </Button>
            {state.loading && state.key === key ? <LoadingState label={t('config.loadingModels')} />
              : !canLoad ? <p className={styles.modelNote}>{t('opening.modelNoCatalog')}</p>
              : state.failed && state.key === key ? <p className={styles.modelNote}>{t('config.modelsFailed')}</p>
              : filteredModels.map(item => <Button key={item.id} variant="ghost" size="sm" aria-pressed={value.model === item.id} data-model={item.id}
                onClick={() => pick({ model: item.id, ...(value.reasoningEffort && item.efforts.includes(value.reasoningEffort) ? { reasoningEffort: value.reasoningEffort } : item.defaultEffort ? { reasoningEffort: item.defaultEffort } : {}) })}>
                <span>{item.label}</span>{value.model === item.id && <Check size={14} aria-hidden="true" />}
              </Button>)}
          </div>
        </div>
        {efforts.length > 0 && (
          <div className={popoverStyles.effortFooter}>
            <span className={popoverStyles.effortLabel}>{t('config.chip.effort')}</span>
            <div className={popoverStyles.effortPills} role="group" aria-label={t('config.selectEffort')}>
              {efforts.map(effort => (
                <Button
                  key={effort}
                  variant="ghost"
                  size="sm"
                  className={popoverStyles.effortPill}
                  aria-pressed={value.reasoningEffort === effort}
                  data-effort={effort}
                  onClick={() => pick({ ...value, reasoningEffort: effort })}
                >
                  {effortLabel(t, effort)}
                </Button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  </Popover>
}
