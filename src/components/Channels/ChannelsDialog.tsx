import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react'
import { Hash, Plus, Send, Trash2, X } from 'lucide-react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { THREAD_PROVIDERS, threadProductName } from '../../../shared/threadProviders'
import { CHANNEL_LIMITS, type Channel, type ChannelEvent, type ChannelView } from '../../../shared/types/channel'
import type { ThreadProvider } from '../../../shared/types/thread'
import { useThreadStore } from '../../store/thread.store'
import { Badge, Button, Dialog, EmptyState, IconButton, Notice, Select, TextArea, TextField } from '../../ui'
import { humanizeError } from '../../utils/humanizeError'
import styles from './Channels.module.css'

const api = () => window.oxe?.channel

/**
 * C6 · Channels (beta): the project's channels, one channel's history, its members and lead, and a composer.
 * Text typed here is the person's. Each member works in its own conversation of the project (read-only, approvals on
 * request); its answer appears here. A running task can be cancelled.
 */
export function ChannelsDialog({ onClose }: { onClose: () => void }): ReactElement {
  const { t } = useTranslation('thread')
  const thread = useThreadStore(state => state.snapshot?.thread)
  const [channels, setChannels] = useState<Channel[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [error, setError] = useState('')
  const workspaceId = thread?.workspaceId

  const refresh = useCallback(async () => {
    const ch = api()
    if (!workspaceId || !ch) return
    setError('')
    try { const next = await ch.list(workspaceId); setChannels(next.filter(entry => entry.projectId === thread?.projectId)) } catch (cause) { setError(humanizeError(cause, t('channels.failed'))) }
  }, [workspaceId, thread?.projectId, t])

  useEffect(() => {
    const ch = api()
    if (!workspaceId || !ch) return
    let live = true
    ch.list(workspaceId).then(next => { if (live) { setError(''); setChannels(next.filter(entry => entry.projectId === thread?.projectId)) } }, cause => { if (live) setError(humanizeError(cause, t('channels.failed'))) })
    return () => { live = false }
  }, [workspaceId, thread?.projectId, t])

  const current = channels.find(entry => entry.id === selected) ?? channels[0] ?? null

  return <Dialog size="xl" title={t('channels.title')} description={t('channels.description')} onClose={onClose} testId="channels-dialog">
    {!thread ? <EmptyState title={t('channels.needProject')} /> : <div className={styles.layout}>
      <aside className={styles.list} aria-label={t('channels.list')}>
        {channels.map(entry => <Button key={entry.id} variant="ghost" size="sm" icon={<Hash size={12} aria-hidden="true" />} className={styles.item}
          aria-current={entry.id === current?.id ? 'true' : undefined} onClick={() => { setError(''); setSelected(entry.id) }}>{entry.name}</Button>)}
        <CreateChannel onCreated={async created => { await refresh(); setSelected(created.id) }} onError={setError}
          base={{ workspaceId: thread.workspaceId, projectId: thread.projectId, rootPath: thread.rootPath }} />
      </aside>
      <section className={styles.main}>
        {error && <Notice intent="danger">{error}</Notice>}
        {current ? <ChannelPanel key={current.id} channelId={current.id} onChanged={refresh} onError={setError} />
          : <EmptyState title={t('channels.empty')}>{t('channels.emptyHint')}</EmptyState>}
      </section>
    </div>}
  </Dialog>
}

function CreateChannel({ base, onCreated, onError }: { base: { workspaceId: string; projectId: string; rootPath: string }; onCreated: (channel: Channel) => Promise<void>; onError: (text: string) => void }) {
  const { t } = useTranslation('thread')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const ch = api()
    if (!name.trim() || !ch) return
    setBusy(true)
    onError('')
    try { const created = await ch.create({ ...base, name: name.trim() }); setName(''); await onCreated(created) } catch (cause) { onError(humanizeError(cause, t('channels.failed'))) } finally { setBusy(false) }
  }
  return <form className={styles.create} onSubmit={event => void submit(event)}>
    <TextField label={t('channels.newName')} value={name} maxLength={CHANNEL_LIMITS.maxNameLength} onChange={event => setName(event.target.value)} />
    <Button size="sm" variant="secondary" type="submit" icon={<Plus size={12} aria-hidden="true" />} loading={busy} disabled={!name.trim() || busy}>{t('channels.create')}</Button>
  </form>
}

function eventText(t: TFunction<'thread'>, event: ChannelEvent, view: ChannelView): string {
  if (event.kind === 'note') return t(`channels.note.${event.code ?? 'noMembers'}`)
  if (event.kind === 'assigned') return t('channels.assigned', { member: event.text })
  if (event.kind === 'transferred') return t('channels.transferred', { from: event.author.kind === 'member' ? event.author.label : '?', member: event.text })
  if (event.kind === 'cancelled') return t('channels.cancelled', { member: view.channel.members.find(member => member.id === event.memberId)?.label ?? '?' })
  if (event.kind === 'interrupted' && event.author.kind === 'system') return t('channels.interruptedByClose')
  return event.text
}

function ChannelPanel({ channelId, onChanged, onError }: { channelId: string; onChanged: () => Promise<void>; onError: (text: string) => void }) {
  const { t } = useTranslation('thread')
  const [view, setView] = useState<ChannelView | null>(null)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const loadSeqRef = useRef(0)
  const eventsRef = useRef<HTMLOListElement | null>(null)

  useEffect(() => {
    const ch = api()
    if (!ch) return
    let live = true
    const load = () => {
      const seq = ++loadSeqRef.current
      ch.read(channelId).then(next => { if (live && seq === loadSeqRef.current) setView(next) }, cause => { if (live && seq === loadSeqRef.current) onError(humanizeError(cause, t('channels.failed'))) })
    }
    load()
    const off = ch.onChanged(id => { if (id === channelId) load() })
    return () => { live = false; off() }
  }, [channelId, onError, t])

  useEffect(() => {
    const el = eventsRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [view?.events.length])

  if (!view) return null
  const author = (event: ChannelEvent) => event.author.kind === 'person' ? t('channels.you') : event.author.kind === 'system' ? 'OXESpace' : event.author.label
  const canSend = Boolean(text.trim()) && !sending && view.channel.members.length > 0
  const send = async (event: FormEvent) => {
    event.preventDefault()
    const ch = api()
    if (!canSend || !ch) return
    setSending(true)
    onError('')
    try { await ch.send(channelId, text); setText('') } catch (cause) { onError(humanizeError(cause, t('channels.failed'))) } finally { setSending(false) }
  }
  const running = view.tasks.filter(task => task.state === 'running' || task.state === 'queued')
  return <div className={styles.channel} data-testid="channel-panel">
    <MemberEditor channel={view.channel} onChanged={async () => { const ch = api(); if (ch) setView(await ch.read(channelId)); await onChanged() }} onError={onError} />
    <ol ref={eventsRef} className={styles.events} aria-label={t('channels.history')} aria-live="polite">
      {view.events.map(event => <li key={event.seq} data-kind={event.kind} className={event.kind === 'message' || event.kind === 'result' ? styles.message : styles.meta}>
        <strong>{author(event)}</strong>{event.kind === 'failed' && <Badge intent="danger">{t('channels.failedBadge')}</Badge>}
        <p>{eventText(t, event, view)}</p>
      </li>)}
    </ol>
    {running.length > 0 && <ul className={styles.running} aria-label={t('channels.working')}>
      {running.map(task => <li key={task.id}>
        <span>{t(task.state === 'running' ? 'channels.taskRunning' : 'channels.taskQueued', { member: view.channel.members.find(member => member.id === task.assigneeMemberId)?.label ?? '?' })}</span>
        <IconButton size="sm" label={t('channels.cancel')} icon={<X size={12} aria-hidden="true" />} onClick={() => void api()?.cancel(channelId, task.id).catch(cause => onError(humanizeError(cause, t('channels.failed'))))} />
      </li>)}
    </ul>}
    <form className={styles.composer} onSubmit={event => void send(event)}>
      <TextArea label={t('channels.message')} hint={t('channels.messageHint')} value={text} maxLength={CHANNEL_LIMITS.maxText} rows={3} onChange={event => setText(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && canSend) void send(event) }} />
      <Button type="submit" variant="primary" icon={<Send size={12} aria-hidden="true" />} loading={sending} disabled={!canSend}>{t('channels.send')}</Button>
    </form>
  </div>
}

function MemberEditor({ channel, onChanged, onError }: { channel: Channel; onChanged: () => Promise<void>; onError: (text: string) => void }) {
  const { t } = useTranslation('thread')
  const [label, setLabel] = useState('')
  const [provider, setProvider] = useState<ThreadProvider>('claude')
  const [model, setModel] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    onError('')
    try { await action(); await onChanged() } catch (cause) { onError(humanizeError(cause, t('channels.failed'))) } finally { setBusy(false) }
  }
  const add = (event: FormEvent) => {
    event.preventDefault()
    const ch = api()
    if (!label.trim() || !ch) return
    void run(async () => { await ch.addMember(channel.id, { label: label.trim(), provider, ...(model.trim() ? { model: model.trim() } : {}) }); setLabel(''); setModel('') })
  }
  return <details className={styles.members} open={!channel.members.length}>
    <summary>{t('channels.members', { count: channel.members.length })}</summary>
    <ul>
      {channel.members.map(member => <li key={member.id}>
        <span>@{member.label} · {threadProductName(member.provider)}{member.model ? ` · ${member.model}` : ''}</span>
        {member.id === channel.leadMemberId && <Badge intent="accent">{t('channels.lead')}</Badge>}
        <IconButton size="sm" disabled={busy} label={t('channels.removeMember', { member: member.label })} icon={<Trash2 size={12} aria-hidden="true" />} onClick={() => void run(() => api()!.removeMember(channel.id, member.id))} />
      </li>)}
    </ul>
    {channel.members.length > 0 && <Select label={t('channels.leadLabel')} value={channel.leadMemberId ?? ''} disabled={busy} onChange={event => void run(() => api()!.setLead(channel.id, event.target.value || null))}
      options={[{ value: '', label: t('channels.noLead') }, ...channel.members.map(member => ({ value: member.id, label: `@${member.label}` }))]} />}
    {channel.members.length < CHANNEL_LIMITS.maxMembers && <form className={styles.addMember} onSubmit={add}>
      <TextField label={t('channels.memberName')} value={label} maxLength={32} disabled={busy} onChange={event => setLabel(event.target.value)} />
      <Select label={t('channels.provider')} value={provider} disabled={busy} onChange={event => setProvider(event.target.value as ThreadProvider)} options={THREAD_PROVIDERS.map(value => ({ value, label: threadProductName(value) }))} />
      <TextField label={t('channels.model')} placeholder={t('channels.modelDefault')} value={model} disabled={busy} onChange={event => setModel(event.target.value)} />
      <Button size="sm" variant="secondary" type="submit" icon={<Plus size={12} aria-hidden="true" />} loading={busy} disabled={!label.trim() || busy}>{t('channels.addMember')}</Button>
    </form>}
  </details>
}
