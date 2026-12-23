import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, LifeBuoy, Plus, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { THREAD_PROVIDERS, threadProductName } from '../../../shared/threadProviders'
import type { ConversationThread, ThreadModelCatalog, ThreadModelChoice, ThreadProvider, ThreadSnapshot } from '../../../shared/types/thread'
import { Badge, Button, IconButton, InfoHint, Select } from '../../ui'
import { humanizeError } from '../../utils/humanizeError'

/** At most this many backups (MAX_BACKUP_MODELS in electron/main/services/conversation/provider-failover.ts). */
const MAX_BACKUPS = 8
const label = (choice: ThreadModelChoice) => `${threadProductName(choice.provider)}${choice.model ? ` · ${choice.model}` : ''}`
const same = (a: ThreadModelChoice, b: ThreadModelChoice) => a.provider === b.provider && (a.model ?? '') === (b.model ?? '') && (a.accountId ?? null) === (b.accountId ?? null)

/**
 * B1–B3 · The ordered backups of a conversation, in the model popover. When the provider refuses a turn before it did
 * any work (a limit, an outage), the conversation moves to the first backup that is free and runs the message again;
 * a turn that already worked is never run twice. Saved at once through `thread.setBackupModels`; an empty list turns
 * failover off for the conversation.
 */
export function BackupModelsEditor({ thread, onConfigured, onError }: { thread: ConversationThread; onConfigured: (snapshot: ThreadSnapshot) => void; onError: (message: string) => void }) {
  const { t } = useTranslation('thread')
  const backups = thread.backupModels ?? []
  const [provider, setProvider] = useState<ThreadProvider>(thread.provider)
  const [catalog, setCatalog] = useState<ThreadModelCatalog>({ models: [] })
  const [model, setModel] = useState('')
  const [saving, setSaving] = useState(false)
  const api = window.oxe.thread

  useEffect(() => {
    let live = true
    if (!api?.providerModels) return
    api.providerModels(provider, thread.rootPath).then(value => {
      if (!live) return
      const next = Array.isArray(value?.models) ? value : { models: [] }
      setCatalog(next)
      setModel(next.models[0]?.id ?? '')
    }, () => { if (live) { setCatalog({ models: [] }); setModel('') } })
    return () => { live = false }
  }, [api, provider, thread.rootPath])

  if (!api?.setBackupModels) return null
  const save = async (next: ThreadModelChoice[]) => {
    setSaving(true)
    try { onConfigured(await api.setBackupModels!(thread.id, next)) } catch (cause) { onError(humanizeError(cause, t('backup.failed'))) } finally { setSaving(false) }
  }
  const candidate: ThreadModelChoice = { provider, ...(model ? { model } : {}) }
  const current: ThreadModelChoice = { provider: thread.provider, ...(thread.model ? { model: thread.model } : {}), ...(thread.accountId !== undefined ? { accountId: thread.accountId } : {}) }
  const canAdd = backups.length < MAX_BACKUPS && !backups.some(choice => same(choice, candidate)) && !same(candidate, current)
  const move = (index: number, by: -1 | 1) => { const next = [...backups]; [next[index], next[index + by]] = [next[index + by], next[index]]; void save(next) }

  return <section className="thread-backup-models" aria-label={t('backup.title')} data-testid="thread-backup-models">
    <p className="thread-config-section-label">{t('backup.title')}<InfoHint content={t('backup.hint')} label={t('backup.title')} /></p>
    {backups.length ? <ol className="thread-backup-list">
      {backups.map((choice, index) => <li key={`${choice.provider}|${choice.model ?? ''}|${choice.accountId ?? ''}`}>
        <span>{index + 1}. {label(choice)}</span>
        <IconButton size="sm" label={t('backup.up')} icon={<ArrowUp size={12} aria-hidden="true" />} disabled={saving || index === 0} onClick={() => move(index, -1)} />
        <IconButton size="sm" label={t('backup.down')} icon={<ArrowDown size={12} aria-hidden="true" />} disabled={saving || index === backups.length - 1} onClick={() => move(index, 1)} />
        <IconButton size="sm" label={t('backup.remove', { model: label(choice) })} icon={<X size={12} aria-hidden="true" />} disabled={saving} onClick={() => void save(backups.filter((_, at) => at !== index))} />
      </li>)}
    </ol> : <p className="thread-backup-none">{t('backup.none')}</p>}
    <div className="thread-backup-add">
      <Select aria-label={t('backup.provider')} value={provider} onChange={event => setProvider(event.target.value as ThreadProvider)}
        options={THREAD_PROVIDERS.map(value => ({ value, label: threadProductName(value) }))} />
      <Select aria-label={t('backup.model')} value={model} onChange={event => setModel(event.target.value)}
        options={[{ value: '', label: t('backup.providerDefault') }, ...(catalog?.models ?? []).map(value => ({ value: value.id, label: value.label }))]} />
      <Button size="sm" variant="secondary" icon={<Plus size={12} aria-hidden="true" />} disabled={saving || !canAdd} onClick={() => void save([...backups, candidate])}>{t('backup.add')}</Button>
    </div>
  </section>
}

/** B2–B3 · Next to the model chip while a conversation runs on a backup: which one, and when it goes back. */
export function FailoverChip({ thread }: { thread: ConversationThread }) {
  const { t } = useTranslation('thread')
  const state = thread.failover
  if (!state?.active || !state.original) return null
  const back = state.returnAt ? new Date(state.returnAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null
  const text = back ? t('backup.usingUntil', { model: label(state.active), time: back }) : t('backup.using', { model: label(state.active) })
  return <Badge intent="warning" className="thread-failover-chip" title={t('backup.chipTitle', { original: label(state.original) })} icon={<LifeBuoy size={12} />} data-testid="thread-failover-chip">{text}</Badge>
}
