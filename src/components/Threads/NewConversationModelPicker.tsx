import { useState, type ReactElement } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ConversationThread, ThreadModelCatalog, ThreadProvider } from '../../../shared/types/thread'
import { Button, LoadingState, Popover } from '../../ui'
import { effortLabel } from './effortLabel'
import { compactModelLabel } from './threadModelName'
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
export function NewConversationModelPicker({ provider, sourceId, rootPath, value, disabled, onChange }: {
  provider?: ThreadProvider
  sourceId?: string
  rootPath?: string
  value: NewConversationModelChoice
  disabled: boolean
  onChange: (next: NewConversationModelChoice) => void
}): ReactElement {
  const { t } = useTranslation('thread')
  const canQueryProvider = Boolean(provider && typeof window.oxe?.thread?.providerModels === 'function')
  const canLoad = Boolean(sourceId || canQueryProvider)
  const key = `${provider ?? ''}:${sourceId ?? rootPath ?? ''}`
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<{ key: string; catalog?: ThreadModelCatalog; loading: boolean; failed: boolean }>({ key: '', loading: false, failed: false })
  const catalog = state.key === key ? state.catalog ?? catalogs.get(key) : catalogs.get(key)
  const load = (): void => {
    const api = window.oxe?.thread
    if (!provider || catalogs.has(key)) { setState({ key, catalog: catalogs.get(key), loading: false, failed: false }); return }
    const request = sourceId && api?.models
      ? () => api.models!(sourceId)
      : api?.providerModels
        ? () => api.providerModels!(provider, rootPath)
        : null
    if (!request) { setState({ key, catalog: catalogs.get(key), loading: false, failed: false }); return }
    setState({ key, loading: true, failed: false })
    void request().then(result => {
      if (result.models.length) catalogs.set(key, result)
      setState(current => current.key === key ? { key, catalog: result, loading: false, failed: false } : current)
    }, () => setState(current => current.key === key ? { key, loading: false, failed: true } : current))
  }
  const model = catalog?.models.find(item => item.id === value.model)
  const label = value.model ? compactModelLabel(model?.label ?? value.model) : t('opening.modelDefault')
  const efforts = model?.efforts ?? (catalog?.models.find(item => item.id === catalog.defaultModel)?.efforts ?? [])
  const pick = (next: NewConversationModelChoice): void => { onChange(next); setOpen(false) }
  return <Popover label={t('opening.modelLabel')} open={open} side="top" onOpenChange={next => { setOpen(next); if (next) load() }}
    trigger={<Button variant="ghost" size="sm" data-ui="new-conversation-model" className={styles.modelPicker} disabled={disabled || !provider}
      aria-label={`${t('opening.modelLabel')}: ${label}${value.reasoningEffort ? ` · ${effortLabel(t, value.reasoningEffort)}` : ''}`}>
      <span>{label}{value.reasoningEffort ? ` · ${effortLabel(t, value.reasoningEffort)}` : ''}</span>
      <ChevronDown size={12} aria-hidden="true" />
    </Button>}>
    <div className={styles.modelOptions} role="group" aria-label={t('opening.modelLabel')}>
      <Button variant="ghost" size="sm" aria-pressed={!value.model} data-model="default" onClick={() => pick({})}>
        <span>{t('opening.modelDefault')}</span>{!value.model && <Check size={14} aria-hidden="true" />}
      </Button>
      {state.loading && state.key === key ? <LoadingState label={t('config.loadingModels')} />
        : !canLoad ? <p className={styles.modelNote}>{t('opening.modelNoCatalog')}</p>
        : state.failed && state.key === key ? <p className={styles.modelNote}>{t('config.modelsFailed')}</p>
        : catalog?.models.map(item => <Button key={item.id} variant="ghost" size="sm" aria-pressed={value.model === item.id} data-model={item.id}
          onClick={() => pick({ model: item.id, ...(value.reasoningEffort && item.efforts.includes(value.reasoningEffort) ? { reasoningEffort: value.reasoningEffort } : item.defaultEffort ? { reasoningEffort: item.defaultEffort } : {}) })}>
          <span>{item.label}</span>{value.model === item.id && <Check size={14} aria-hidden="true" />}
        </Button>)}
      {efforts.length > 0 && <>
        <p className={styles.modelNote}>{t('config.chip.effort')}</p>
        {efforts.map(effort => <Button key={effort} variant="ghost" size="sm" aria-pressed={value.reasoningEffort === effort} data-effort={effort}
          onClick={() => pick({ ...value, reasoningEffort: effort })}><span>{effortLabel(t, effort)}</span>{value.reasoningEffort === effort && <Check size={14} aria-hidden="true" />}</Button>)}
      </>}
    </div>
  </Popover>
}
