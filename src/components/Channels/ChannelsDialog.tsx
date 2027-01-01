import { agentModeEnabled } from '../../app/agentMode'
import { RuntimePicker, runtimeApi } from '../Agent/RuntimePicker'
import { ChannelProposal } from '../Agent/ChannelProposal'
import { create } from 'zustand'
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactElement } from 'react'
import { Crown, Hash, Pause, Plus, Send, Trash2, Users, X } from 'lucide-react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { THREAD_PROVIDERS, threadProductName } from '../../../shared/threadProviders'
import { CHANNEL_LIMITS, type Channel, type ChannelAccessMode, type ChannelEvent, type ChannelView } from '../../../shared/types/channel'
import type { ThreadProvider } from '../../../shared/types/thread'
import { useOxeAgentsStore } from '../../store/oxe-agents.store'
import { useThreadStore } from '../../store/thread.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, IconButton, InfoHint, Notice, Select, TextArea, TextField, cx } from '../../ui'
import { humanizeError } from '../../utils/humanizeError'
import styles from './Channels.module.css'

const api = () => window.oxe?.channel

interface Draft { text: string; recipients?: Record<string, string>; sending?: boolean; error?: string }

function toMemberHandle(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^@+/, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return cleaned && cleaned.toLowerCase() !== 'everyone' ? cleaned : 'agent'
}

/**
 * C6 · Channels: refined multi-agent channel workspace using Sergipe Atelier tokens (Light & Dark AA).
 * Each member works in its own conversation of the project; answers stream back into the shared channel timeline.
 */
export function ChannelsDialog({
  onClose,
  initialChannelId = null,
  initialFocusCreate = false
}: {
  onClose: () => void
  initialChannelId?: string | null
  initialFocusCreate?: boolean
}): ReactElement {
  const { t } = useTranslation('thread')
  const thread = useThreadStore(state => state.snapshot?.thread)
  const workspaces = useWorkspaceStore(state => state.workspaces)
  const activeWorkspaceId = useWorkspaceStore(state => state.activeWorkspaceId)
  const activeWorkspace = workspaces.find(w => w.id === activeWorkspaceId) ?? workspaces[0] ?? null
  const [loaded, setLoaded] = useState(false)
  const [listFailed, setListFailed] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [channels, setChannels] = useState<Channel[]>([])
  const [selected, setSelected] = useState<string | null>(initialChannelId)
  const [createOpen, setCreateOpen] = useState(initialFocusCreate)
  const [error, setError] = useState('')
  const workspaceId = thread?.workspaceId

  useEffect(() => {
    if (initialChannelId) setSelected(initialChannelId)
  }, [initialChannelId])

  useEffect(() => {
    if (initialFocusCreate) setCreateOpen(true)
  }, [initialFocusCreate])

  const loadChannels = useCallback(async () => {
    const ch = api()
    if (!ch) return [] as Channel[]
    if (typeof ch.listAll === 'function') return ch.listAll()
    if (!workspaceId) return [] as Channel[]
    const next = await ch.list(workspaceId)
    return next.filter(entry => entry.projectId === thread?.projectId)
  }, [workspaceId, thread?.projectId])

  const refresh = useCallback(async () => {
    const ch = api()
    if (!ch || (typeof ch.listAll !== 'function' && !workspaceId)) return
    setError('')
    try {
      setChannels(await loadChannels())
      setListFailed(false)
      setLoaded(true)
    } catch (cause) {
      setError(humanizeError(cause, t('channels.failed')))
    }
  }, [loadChannels, workspaceId, t])

  useEffect(() => {
    const ch = api()
    if (!ch || (typeof ch.listAll !== 'function' && !workspaceId)) return
    let live = true
    loadChannels().then(
      next => {
        if (live) {
          setError('')
          setListFailed(false)
          setChannels(next)
          setLoaded(true)
        }
      },
      cause => {
        if (live) { setLoaded(true); setListFailed(true); setError(humanizeError(cause, t('channels.failed'))) }
      }
    )
    return () => { live = false }
  }, [loadChannels, workspaceId, t])

  const current = channels.find(entry => entry.id === selected) ?? channels[0] ?? null
  const hasListAll = typeof api()?.listAll === 'function'
  const base = thread && !thread.projectId.startsWith('oxeagent:')
    ? { workspaceId: thread.workspaceId, projectId: thread.projectId, rootPath: thread.rootPath }
    : hasListAll
      ? { workspaceId: 'personal', projectId: 'personal', rootPath: activeWorkspace?.rootPath ?? thread?.rootPath ?? '' }
      : thread
        ? { workspaceId: thread.workspaceId, projectId: thread.projectId, rootPath: thread.rootPath }
        : null

  const selectCreated = (created: Channel) => {
    if (agentModeEnabled && initialFocusCreate && document.querySelector('[data-testid="agent-mode"]')) {
      window.dispatchEvent(new CustomEvent('oxe:reload-channels', { detail: created.id }))
      onClose()
      return
    }
    setChannels(previous => [created, ...previous.filter(entry => entry.id !== created.id)])
    setSelected(created.id)
    setCreateOpen(false)
    setError('')
  }

  return (
    <Dialog size={current ? "xl" : "md"} title={t('channels.title')} onClose={onClose} testId="channels-dialog">
      {!base || !api() ? (
        <EmptyState title={t('channels.needProject')} />
      ) : !loaded ? <div aria-busy="true">{t('common.loading')}</div> : listFailed ? (
        <div className={styles.setup}>
          {error && <Notice intent="danger">{error}</Notice>}
          <Button disabled={!error} onClick={() => void refresh()}>{t('channels.retry')}</Button>
        </div>
      ) : !current ? (
        <div className={styles.setup}>
          {error && <Notice intent="danger">{error}</Notice>}
          <p className={styles.emptyBody}>{t('channels.setup')}</p>
          <CreateChannel base={base} onCreated={selectCreated} />
        </div>
      ) : (
        <div className={styles.layout}>
          <aside className={styles.rail} aria-label={t('channels.list')}>
            <div className={styles.railHead}>
              <span className={styles.railTitle}>
                {t('channels.list')}
                <span className={styles.railCount}>{channels.length}</span>
                <InfoHint content={t('channels.description')} side="right" />
              </span>
              <Button
                size="sm"
                variant="secondary"
                aria-haspopup="dialog"
                icon={<Plus size={14} aria-hidden="true" />}
                onClick={() => setCreateOpen(true)}
              >{t('channels.newName')}</Button>
            </div>

            {createOpen && <CreateChannel base={base} onCreated={selectCreated} onDismiss={() => setCreateOpen(false)} />}

            <div className={styles.railList}>
              {channels.map(entry => (
                <Button
                  key={entry.id}
                  variant="ghost"
                  type="button"
                  className={styles.channelItem}
                  title={entry.name}
                  aria-label={entry.name + ', ' + t('channels.members', { count: entry.members.length })}
                  aria-current={entry.id === current?.id ? 'true' : undefined}
                  onClick={() => { setError(''); setSelected(entry.id) }}
                >
                  <Hash size={13} className={styles.channelHash} aria-hidden="true" />
                  <span className={styles.channelItemName}>{entry.name}</span>
                  <span className={styles.channelItemCount}>{entry.members.length}</span>
                </Button>
              ))}

            </div>
          </aside>

          <section className={styles.main}>
            {error && <Notice intent="danger">{error}</Notice>}
            <ChannelPanel key={current.id} channelId={current.id} onChanged={refresh} onError={setError}
              draft={drafts[current.id] ?? { text: '' }}
              updateDraft={draft => setDrafts(previous => ({ ...previous, [current.id]: draft }))} />
          </section>
        </div>
      )}
    </Dialog>
  )
}

function CreateChannel({
  base,
  onCreated,
  onDismiss
}: {
  base: { workspaceId: string; projectId: string; rootPath: string }
  onCreated: (channel: Channel) => void
  onDismiss?: () => void
}) {
  const { t, i18n } = useTranslation('thread')
  const isPt = i18n.language === 'pt-BR'
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const clean = name.trim().replace(/^#+/, '').trim()
  const [accessMode, setAccessMode] = useState<ChannelAccessMode>('ask')
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const ch = api()
    if (!clean || !ch || busy) return
    setBusy(true)
    setError('')
    try {
      const created = await ch.create({ ...base, name: clean, accessMode })
      onCreated(created)
    } catch (cause) {
      setError(humanizeError(cause, t('channels.failed')))
    } finally {
      setBusy(false)
    }
  }

  const form = (
    <form className={styles.createForm} onSubmit={event => void submit(event)}>
      {error && <Notice intent="danger">{error}</Notice>}
      <TextField
        label={t('channels.name')}
        placeholder={isPt ? 'ex.: design-review' : 'e.g. design-review'}
        autoFocus
        disabled={busy}
        value={name}
        maxLength={CHANNEL_LIMITS.maxNameLength}
        onChange={event => setName(event.target.value)}
      />
      <Select
        label={t('channels.channelAccess')}
        value={accessMode}
        disabled={busy}
        onChange={event => setAccessMode(event.target.value as ChannelAccessMode)}
        options={[
          { value: 'read-only', label: t('channels.accessReadOnlyOption') },
          { value: 'ask', label: t('channels.accessAskOption') },
          { value: 'full', label: t('channels.accessFullOption') }
        ]}
      />
      {accessMode === 'full' && <Notice intent="warning">{t('channels.fullWarning')}</Notice>}
      <div className={styles.createActions}>
        {onDismiss && <Button size="sm" variant="secondary" type="button" disabled={busy} onClick={onDismiss}>{t('common.cancel')}</Button>}
        <Button size="sm" variant="primary" type="submit" icon={<Plus size={12} aria-hidden="true" />} loading={busy} disabled={!clean || busy}>
          {t('channels.createChannel')}
        </Button>
      </div>
    </form>
  )
  return onDismiss ? <Dialog size="md" title={t('channels.newName')} hideClose={busy} onClose={() => { if (!busy) onDismiss() }}>{form}</Dialog> : form
}

function eventText(t: TFunction<'thread'>, event: ChannelEvent, view: ChannelView): string {
  if (event.kind === 'note') return t(`channels.note.${event.code ?? 'noMembers'}`)
  if (event.kind === 'assigned') return t('channels.assigned', { member: event.text })
  if (event.kind === 'transferred') return t('channels.transferred', { from: event.author.kind === 'member' ? event.author.label : '?', member: event.text })
  if (event.kind === 'cancelled') return t('channels.cancelled', { member: view.channel.members.find(member => member.id === event.memberId)?.label ?? '?' })
  if (event.kind === 'interrupted' && event.author.kind === 'system') return t('channels.interruptedByClose')
  return event.text
}

const useDrafts = create<Record<string, Draft>>(() => ({}))
export function EmbeddedChannel({ channelId }: { channelId: string }) {
  const [error, setError] = useState('')
  const draft = useDrafts(state => state[channelId])
  return <div className="agent-channel">
    {error && <Notice intent="danger">{error}</Notice>}
    <ChannelPanel key={channelId} channelId={channelId} onChanged={async () => {
      window.dispatchEvent(new Event('oxe:reload-channels'))
    }} onError={setError} draft={draft ?? { text: '' }}
      updateDraft={next => useDrafts.setState({ [channelId]: next })}/>
  </div>
}

function ChannelPanel({ channelId, onChanged, onError, draft, updateDraft }: {
  channelId: string; onChanged: () => Promise<void>; onError: (text: string) => void
  draft: Draft; updateDraft: (draft: Draft) => void
}) {
  const { t, i18n } = useTranslation('thread')
  const isPt = i18n.language === 'pt-BR'
  const messageInputId = useId()
  const [view, setView] = useState<ChannelView | null>(null)
  const { text, sending } = draft
  const retryLock = useRef(false)
  const [retrying, setRetrying] = useState(false)
  const retry = async (retryTaskId: string) => {
    if (retryLock.current || !api()) return
    retryLock.current = true
    setRetrying(true)
    try { await api()!.send(channelId, { retryTaskId }) }
    catch (cause) { onError(humanizeError(cause, t('channels.failed'))) }
    finally { retryLock.current = false; setRetrying(false) }
  }
  const [membersOpen, setMembersOpen] = useState(false)
  const hasMembers = Boolean(view?.channel.members.length)
  const firstMember = useRef(false)
  useEffect(() => {
    if (!hasMembers) return
    if (firstMember.current) {
      firstMember.current = false
      setMembersOpen(false)
      document.getElementById(messageInputId)?.focus()
    }
  }, [hasMembers, messageInputId])
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [pausing, setPausing] = useState(false)
  const loadSeqRef = useRef(0)
  const eventsRef = useRef<HTMLOListElement | null>(null)

  useEffect(() => {
    const ch = api()
    if (!ch) return
    let live = true
    const load = () => {
      const seq = ++loadSeqRef.current
      ch.read(channelId).then(
        next => {
          if (live && seq === loadSeqRef.current) {
            setView(next)
            if (!next.channel.members.length) {
              firstMember.current = true
              setMembersOpen(true)
            }
          }
        },
        cause => {
          if (live && seq === loadSeqRef.current) onError(humanizeError(cause, t('channels.failed')))
        }
      )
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

  const author = (event: ChannelEvent) =>
    event.author.kind === 'person' ? t('channels.you') : event.author.kind === 'system' ? 'OXESpace' : event.author.label
  const memberProvider = (event: ChannelEvent): ThreadProvider | null => {
    if (event.author.kind !== 'member') return null
    const authorLabel = event.author.label
    const found = view.channel.members.find(m => m.id === event.memberId || m.label === authorLabel)
    return found?.provider ?? null
  }

  const lead = view.channel.members.find(item => item.id === view.channel.leadMemberId)
  const { members } = view.channel
  const byName = new Map(members.map(member => [member.label.toLowerCase(), member]))
  const handles = (value: string) => Array.from(value.matchAll(/(?:^|[^\p{L}\p{N}_])@([A-Za-z0-9][A-Za-z0-9_.-]{0,31})/gu),
    match => match[1].replace(/[.-]+$/, '').toLowerCase())
  const edit = (value: string) => {
    const recipients = Object.fromEntries(handles(value).flatMap(label => {
      const id = draft.recipients?.[label] ?? byName.get(label)?.id
      return id ? [[label, id]] : []
    }))
    updateDraft({ text: value, recipients })
  }
  const mentions = handles(text)
  const changed = Object.entries(draft.recipients ?? {}).some(([name, id]) => byName.get(name)?.id !== id)
  const unknown = mentions.some(label => !byName.has(label) && label !== 'everyone' && label !== 'todos')
  const needsRecipient = agentModeEnabled && (changed || unknown || (!mentions.length && !lead))
  const addressedText = agentModeEnabled && !mentions.length && lead ? '@' + lead.label + ' ' + text : text
  const canSend = !needsRecipient && addressedText.length <= CHANNEL_LIMITS.maxText && Boolean(text.trim()) &&
    !/^(?:@[^\s]+\s*)+$/.test(text.trim()) && !sending && members.length > 0
  const send = async (event: FormEvent) => {
    event.preventDefault()
    const ch = api()
    if (!canSend || !ch) return
    updateDraft({ ...draft, sending: true })
    onError('')
    try {
      await ch.send(channelId, agentModeEnabled ? addressedText : text)
      updateDraft({ text: '' })
    } catch (cause) {
      updateDraft({ ...draft, error: humanizeError(cause, t('channels.failed')) })
    }
  }

  const running = view.tasks.filter(task => task.state === 'running' || task.state === 'queued')
  const canPauseChain = typeof api()?.pauseChain === 'function'
  const canDelete = typeof api()?.delete === 'function'
  const canUpdate = typeof api()?.update === 'function'

  const handleAccessModeChange = async (nextMode: ChannelAccessMode) => {
    const ch = api()
    if (!ch?.update) return
    onError('')
    try {
      await ch.update(channelId, { accessMode: nextMode })
      setView(await ch.read(channelId))
      await onChanged()
    } catch (cause) {
      onError(humanizeError(cause, t('channels.failed')))
    }
  }

  const handlePauseChain = async () => {
    const ch = api()
    if (!ch?.pauseChain || pausing) return
    setPausing(true)
    onError('')
    try {
      await ch.pauseChain(channelId)
      setView(await ch.read(channelId))
    } catch (cause) {
      onError(humanizeError(cause, t('channels.failed')))
    } finally {
      setPausing(false)
    }
  }

  const handleDeleteChannel = async () => {
    const ch = api()
    if (!ch?.delete || deleting) return
    setDeleting(true)
    onError('')
    try {
      await ch.delete(channelId)
      setConfirmDelete(false)
      await onChanged()
    } catch (cause) {
      onError(humanizeError(cause, t('channels.failed')))
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className={styles.channel} data-testid="channel-panel">
      <header className={styles.channelHead}>
        <div className={styles.channelTitleGroup}>
          <span className={styles.channelHeadHash} aria-hidden="true"><Hash size={16} /></span>
          <h3 className={styles.channelName}>{view.channel.name}</h3>
        </div>
        <div className={styles.channelActionsGroup}>
          {agentModeEnabled && <ChannelProposal view={view}/>}
          {canUpdate ? (
            <div className={styles.channelAccessWrap}>
              <Select
                aria-label={t('channels.channelAccess')}
                value={view.channel.accessMode ?? 'read-only'}
                onChange={event => void handleAccessModeChange(event.target.value as ChannelAccessMode)}
                options={[
                  { value: 'read-only', label: t('channels.accessReadOnly') },
                  { value: 'ask', label: t('channels.accessAsk') },
                  { value: 'full', label: t('channels.accessFull') }
                ]}
              />
            </div>
          ) : view.channel.accessMode ? (
            <Badge intent="neutral">{t(view.channel.accessMode === 'full' ? 'channels.accessFull' : view.channel.accessMode === 'ask' ? 'channels.accessAsk' : 'channels.accessReadOnly')}</Badge>
          ) : null}
          {running.length > 0 && canPauseChain && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Pause size={13} aria-hidden="true" />}
              loading={pausing}
              onClick={() => void handlePauseChain()}
            >
              {isPt ? 'Pausar cadeia' : 'Pause chain'}
            </Button>
          )}
          <Button
            size="sm"
            variant={membersOpen ? 'secondary' : 'ghost'}
            icon={<Users size={13} aria-hidden="true" />}
            aria-expanded={membersOpen}
            onClick={() => setMembersOpen(open => !open)}
          >
            {hasMembers ? t('channels.members', { count: view.channel.members.length }) : t('channels.listAgents')}
          </Button>
          {canDelete && (
            <IconButton
              size="sm"
              label={t('channels.deleteChannelNamed', { name: view.channel.name })}
              title={t('channels.deleteChannel')}
              icon={<Trash2 size={13} aria-hidden="true" />}
              onClick={() => setConfirmDelete(true)}
            />
          )}
        </div>
      </header>
      {confirmDelete && (
        <ConfirmDialog
          title={t('channels.deleteChannelConfirmTitle', { name: view.channel.name })}
          description={t('channels.deleteChannelConfirmDescription')}
          confirmLabel={t('channels.deleteChannel')}
          cancelLabel={t('common.cancel')}
          danger
          busy={deleting}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => void handleDeleteChannel()}
        />
      )}

      {!hasMembers && !membersOpen && <p className={styles.emptyBody}>{t('channels.firstMember')}</p>}
      {membersOpen && (
        <MemberEditor
          channel={view.channel}
          onChanged={async () => {
            const ch = api()
            if (ch) setView(await ch.read(channelId))
            await onChanged()
          }}
          onError={onError}
        />
      )}

      {(view.channel.members.length > 0 || view.events.length > 0) && <ol ref={eventsRef} className={styles.events} aria-label={t('channels.history')} aria-live="polite">
        {view.events.length === 0 ? (
          <li className={styles.eventsEmpty}>
            <span className={styles.titleRow}>
              <span>{t('channels.noMessagesYet')}</span>
              <InfoHint content={t('channels.noMessagesHint')} />
            </span>
          </li>
        ) : (
          view.events.map(event => {
            const isContent = event.kind === 'message' || event.kind === 'result'
            const isPerson = event.author.kind === 'person'
            const provider = memberProvider(event)
            return (
              <li
                key={event.seq}
                data-kind={event.kind}
                className={cx(
                  isContent ? styles.message : styles.meta,
                  isContent && isPerson && styles.messagePerson
                )}
              >
                <div className={styles.eventHead}>
                  {provider && <AgentProviderIcon provider={provider} size={13} />}
                  <strong>{author(event)}</strong>
                  {event.kind === 'failed' && <Badge intent="danger">{t('channels.failedBadge')}</Badge>}
                </div>
                <p>{eventText(t, event, view)}</p>
                {agentModeEnabled && isContent && <Button variant="ghost" size="sm" disabled={sending} onClick={() => {
                  const quote = event.text.replace(/@/g, '＠')
                  edit(text + '\n> #' + event.seq + ' · ' + author(event) + '\n> ' + quote.replace(/\n/g, '\n> ') + '\n')
                  document.getElementById(messageInputId)?.focus()
                }}>{t('agentMode.reply')}</Button>}
                {agentModeEnabled && runtimeApi() && event.kind === 'failed' && event.taskId && <Button size="sm" variant="secondary"
                  disabled={retrying} onClick={() => void retry(event.taskId!)}>{t('agentMode.retry')}</Button>}
              </li>
            )
          })
        )}
      </ol>}

      {running.length > 0 && (
        <ul className={styles.running} aria-label={t('channels.working')}>
          {running.map(task => (
            <li key={task.id}>
              <span>{t(task.state === 'running' ? 'channels.taskRunning' : 'channels.taskQueued', { member: view.channel.members.find(member => member.id === task.assigneeMemberId)?.label ?? '?' })}</span>
              <IconButton
                size="sm"
                label={t('channels.cancel')}
                icon={<X size={12} aria-hidden="true" />}
                onClick={() => void api()?.cancel(channelId, task.id).catch(cause => onError(humanizeError(cause, t('channels.failed'))))}
              />
            </li>
          ))}
        </ul>
      )}

      {view.channel.members.length > 0 && <form className={styles.composer} onSubmit={event => void send(event)}>
        {draft.error && <Notice intent="danger">{draft.error}</Notice>}
        <div className={styles.fieldGroup}>
          <div className={styles.labelRow}>
            <label htmlFor={messageInputId} className={styles.fieldLabel}>{t('channels.message')}</label>
            <InfoHint content={t('channels.messageHint')} />
          </div>
          {agentModeEnabled && <small aria-live="polite">{changed ? t('agentMode.recipientChanged') : needsRecipient ? t('agentMode.mention') : !mentions.length && lead ? '@' + lead.label : null}</small>}
          <div className={styles.recipients}>
            {agentModeEnabled && <Button type="button" size="sm" variant="ghost" disabled={sending} onClick={() => {
              edit((isPt ? '@todos ' : '@everyone ') + text)
              document.getElementById(messageInputId)?.focus()
            }}>{isPt ? '@todos' : '@everyone'}</Button>}
            {view.channel.members.map(member => <Button key={member.id} type="button" size="sm" variant="secondary" disabled={sending}
              aria-label={t('channels.mention', { name: member.label })}
              onClick={() => {
                const [recipient] = text.split(/\s+/)
                const addressed = recipient === '@everyone' || view.channel.members.some(item => '@' + item.label === recipient)
                edit('@' + member.label + ' ' + (addressed && !agentModeEnabled ? text.slice(recipient.length).trimStart() : text))
                document.getElementById(messageInputId)?.focus()
              }}>@{member.label}</Button>)}
          </div>
          <TextArea
            id={messageInputId}
            placeholder={view.channel.leadMemberId ? undefined : '@' + view.channel.members[0].label}
            value={text}
            maxLength={CHANNEL_LIMITS.maxText}
            rows={2}
            readOnly={sending}
            onChange={event => edit(event.target.value)}
            onKeyDown={event => {
              if (!event.nativeEvent.isComposing && !event.repeat && event.key === 'Enter' && (event.ctrlKey || event.metaKey) && canSend) void send(event)
            }}
          />
        </div>
        <div className={styles.composerFooter}>
          <Button type="submit" variant="primary" size="sm" icon={<Send size={12} aria-hidden="true" />} loading={sending} disabled={!canSend}>
            {t('channels.send')}
          </Button>
        </div>
      </form>}
    </div>
  )
}

function MemberEditor({ channel, onChanged, onError }: { channel: Channel; onChanged: () => Promise<void>; onError: (text: string) => void }) {
  const { t, i18n } = useTranslation('thread')
  const isPt = i18n.language === 'pt-BR'
  const personalAgents = useOxeAgentsStore(state => state.agents)
  const personalAgentsLoaded = useOxeAgentsStore(state => state.loaded)
  const loadPersonalAgents = useOxeAgentsStore(state => state.load)
  useEffect(() => { if (!personalAgentsLoaded) void loadPersonalAgents() }, [personalAgentsLoaded, loadPersonalAgents])
  const [agentSlug, setAgentSlug] = useState('')
  const [label, setLabel] = useState('')
  const [provider, setProvider] = useState<ThreadProvider>('claude')
  const [model, setModel] = useState('')
  const [accessMode, setAccessMode] = useState<ChannelAccessMode | ''>('')
  const [busy, setBusy] = useState(false)

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    onError('')
    try {
      await action()
      await onChanged()
    } catch (cause) {
      onError(humanizeError(cause, t('channels.failed')))
    } finally {
      setBusy(false)
    }
  }

  const handleSelectOxeAgent = (slug: string) => {
    setAgentSlug(slug)
    if (!slug) {
      setLabel('')
      setProvider('claude')
      setModel('')
      return
    }
    const found = personalAgents.find(a => a.slug === slug)
    if (found) {
      const suggested = toMemberHandle(found.slug || found.name)
      if (!label.trim() || personalAgents.some(a => toMemberHandle(a.slug || a.name) === label.trim() || a.name === label.trim())) {
        setLabel(suggested)
      }
      if (found.provider && (THREAD_PROVIDERS as readonly string[]).includes(found.provider)) {
        setProvider(found.provider as ThreadProvider)
      }
      setModel(found.model ?? '')
    }
  }

  const add = (event: FormEvent) => {
    event.preventDefault()
    const ch = api()
    const cleanHandle = toMemberHandle(label)
    if (!label.trim() || !ch) return
    void run(async () => {
      await ch.addMember(channel.id, {
        label: cleanHandle,
        provider,
        ...(model.trim() ? { model: model.trim() } : {}),
        ...(agentSlug ? { agentSlug } : {}),
        ...(accessMode ? { accessMode } : {})
      })
      setAgentSlug('')
      setLabel('')
      setModel('')
      setAccessMode('')
    })
  }

  return (
    <div className={styles.membersCard}>
      {!channel.members.length && <p className={styles.emptyBody}>{t('channels.firstMember')}</p>}
      {channel.members.length > 0 && (
        <ul className={styles.memberList}>
          {channel.members.map(member => (
            <li key={member.id} className={styles.memberRow}>
              <span className={styles.memberIdentity}>
                {member.agentFace?.color && (
                  <span className={styles.memberDot} style={{ background: member.agentFace.color }} aria-hidden="true" />
                )}
                <AgentProviderIcon provider={member.provider} size={14} />
                <strong className={styles.memberHandle}>@{member.label}</strong>
                <span
                  className={styles.memberSub}
                  title={[
                    member.agentName && member.agentName.toLowerCase() !== member.label.toLowerCase() ? member.agentName : '',
                    threadProductName(member.provider),
                    member.model ?? '',
                    member.agentRole ?? ''
                  ].filter(Boolean).join(' · ')}
                >
                  {member.agentName && member.agentName.toLowerCase() !== member.label.toLowerCase() ? `${member.agentName} · ` : ''}
                  {threadProductName(member.provider)}
                  {member.model ? ` · ${member.model}` : ''}
                  {member.agentRole ? ` · ${member.agentRole}` : ''}
                </span>
                {agentModeEnabled && (member.agentId || member.agentSlug) && <RuntimePicker member={member.label} root={channel.rootPath}
                  target={{ kind: 'channelMember', channelId: channel.id, agentId: member.agentId || member.agentSlug! }}/>}
                {member.accessMode && <Badge intent="neutral">{t(member.accessMode === 'full' ? 'channels.accessFull' : member.accessMode === 'ask' ? 'channels.accessAsk' : 'channels.accessReadOnly')}</Badge>}
                {member.id === channel.leadMemberId && (
                  <Badge intent="accent">
                    <Crown size={10} aria-hidden="true" /> {t('channels.lead')}
                  </Badge>
                )}
              </span>
              <IconButton
                size="sm"
                disabled={busy}
                label={t('channels.removeMember', { member: member.label })}
                icon={<Trash2 size={12} aria-hidden="true" />}
                onClick={() => void run(() => api()!.removeMember(channel.id, member.id))}
              />
            </li>
          ))}
        </ul>
      )}

      {channel.members.length > 0 && (
        <Select
          label={t('channels.leadLabel')}
          value={channel.leadMemberId ?? ''}
          disabled={busy}
          onChange={event => void run(() => api()!.setLead(channel.id, event.target.value || null))}
          options={[{ value: '', label: t('channels.noLead') }, ...channel.members.map(member => ({ value: member.id, label: `@${member.label}` }))]}
        />
      )}

      {channel.members.length < CHANNEL_LIMITS.maxMembers && (
        <form className={styles.addMember} onSubmit={add}>
          <div className={styles.addMemberRowPrimary}>
            {personalAgents.length > 0 && (
              <Select
                label={isPt ? 'OxeAgent (opcional)' : 'OxeAgent (optional)'}
                value={agentSlug}
                disabled={busy}
                onChange={event => handleSelectOxeAgent(event.target.value)}
                options={[
                  { value: '', label: isPt ? 'Membro avulso' : 'Custom member' },
                  ...personalAgents.map(agent => ({ value: agent.slug, label: agent.role ? `${agent.name} · ${agent.role}` : agent.name }))
                ]}
              />
            )}
            <TextField
              autoFocus={!channel.members.length}
              label={t('channels.memberName')}
              placeholder={isPt ? 'ex.: frontend-ux' : 'e.g. frontend-ux'}
              value={label}
              maxLength={32}
              disabled={busy}
              onChange={event => setLabel(event.target.value)}
            />
          </div>
          <div className={styles.addMemberRowSecondary}>
            <Select label={t('channels.provider')} value={provider} disabled={busy} onChange={event => setProvider(event.target.value as ThreadProvider)} options={THREAD_PROVIDERS.map(value => ({ value, label: threadProductName(value) }))} />
            <TextField label={t('channels.model')} placeholder={t('channels.modelDefault')} value={model} disabled={busy} onChange={event => setModel(event.target.value)} />
            <Select
              label={t('channels.access')}
              value={accessMode}
              disabled={busy}
              onChange={event => setAccessMode(event.target.value as ChannelAccessMode | '')}
              options={[
                { value: '', label: t('channels.accessDefault') },
                { value: 'read-only', label: t('channels.accessReadOnly') },
                { value: 'ask', label: t('channels.accessAsk') },
                { value: 'full', label: t('channels.accessFull') }
              ]}
            />
            <Button size="sm" variant={channel.members.length ? 'secondary' : 'primary'} type="submit" icon={<Plus size={12} aria-hidden="true" />} loading={busy} disabled={!label.trim() || busy}>
              {t('channels.addMember')}
            </Button>
          </div>
          {accessMode === 'full' && <Notice intent="warning">{t('channels.fullWarning')}</Notice>}
        </form>
      )}
    </div>
  )
}
