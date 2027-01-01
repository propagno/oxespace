import { canOffer } from './composerCapabilities'
import { AttachmentPreview, attachmentMediaUrl } from './AttachmentPreview'
import { promptPreview } from './promptPreview'
import { memo, useLayoutEffect, useState } from 'react'
import { liveTurnKey } from '../../../shared/threadStreaming'
import { threadTiming } from '../../lib/threadTiming'
import { threadAgentName } from '../../../shared/threadProviders'
import { Check, Clock3, Copy, FileText, Folder, GitCompareArrows, Image as ImageIcon, MessageSquareText, Paperclip, Pencil, Share2, Split, TerminalSquare } from 'lucide-react'
import { Button, Checkbox, Dialog, IconButton, TextArea, Tooltip } from '../../ui'
import { editablePrompt } from '../../../shared/threadPromptEdit'
import { useTranslation } from 'react-i18next'
import { i18n } from '../../i18n'
import { formatDateTime, formatNumber, formatRelative } from '../../utils/formatTime'
import type { ThreadDelivery, ThreadEvent, ThreadSnapshot, ThreadTurn } from '../../../shared/types/thread'
import { parsePastedTextBlocks, stripPastedTextWrappers, type ParsedPastedTextBlock } from '../../../shared/types/composer-context'
import { formatNativeUserText, taskNoticeState, taskNotification, taskNotificationId } from '../../../shared/native-session-text'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { ThreadMarkdown } from './ThreadMarkdown'
import { PathLink } from './PathLink'
import { ThreadDeliveryNote } from './ThreadDeliveryNote'
import { ThreadHistoricalQuestions } from './ThreadHistoricalQuestions'
import { threadTurnPresentation } from './threadTurnPresentation'
import { FloatingHoverCard } from '../Media/FloatingHoverCard'
import { useThreadMediaGallery } from '../Media/ThreadMediaGalleryContext'
import './ThreadMessagesChrome.css'

const IMAGE_ATTACHMENT_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif|bmp|svg)$/i
function isImageAttachment(attachment: { mimeType?: string; name?: string }): boolean {
  return Boolean(attachment.mimeType?.startsWith('image/') || (attachment.name && IMAGE_ATTACHMENT_EXT_RE.test(attachment.name)))
}

export function authText(text: string): boolean { return /^Failed to authenticate:|^OAuth token (?:has expired|revoked)/i.test(text) }

/**
 * OXE-534: the agent's name heads its first answer of the conversation only; the next turns of the same agent do not
 * repeat it (a conversation has one agent). Found once per events array, however many rows ask.
 */
const firstAnswerOf = new WeakMap<readonly ThreadEvent[], string | null>()
function firstAnswerId(events: readonly ThreadEvent[]): string | null {
  let id = firstAnswerOf.get(events)
  if (id === undefined) {
    id = events.find((value): value is Extract<ThreadEvent, { type: 'message' }> => value.type === 'message' && value.role === 'assistant' && Boolean(value.text) && !authText(value.text))?.id ?? null
    firstAnswerOf.set(events, id)
  }
  return id
}

const kilobytes = (bytes: number): string => i18n.t('thread:message.kilobytes', { size: formatNumber(Math.ceil(bytes / 1024)) })

/** The answer still arriving: this is the trailing assistant message of an active turn, with no later work or reply after it. */
export function answerStreaming(event: Extract<ThreadEvent, { type: 'message' }>, turnEvents: ThreadEvent[], running: boolean): boolean {
  if (!running || event.role !== 'assistant') return false
  // OXE-511: a turn that has finished streams no more. While the next turn ran, its last answer was drawn as a
  // streaming one (blocks it had never cached, plain for a worker round trip): the earlier answer shrank and grew back
  // by 5 px on Enter, 0.030 of the turn's layout shift (probe-163, first turn).
  if (turnEvents.some(item => item.type === 'completed')) return false
  const index = turnEvents.findIndex(item => item.type === 'message' && item.id === event.id)
  if (index === -1) return false
  for (let i = index + 1; i < turnEvents.length; i++) {
    const next = turnEvents[i]
    if (next.type === 'message' || next.type === 'tool' || next.type === 'reasoning' || next.type === 'subagent' || next.type === 'request' || next.type === 'approval') {
      return false
    }
  }
  return true
}

function PastedTextBlock({ block }: { block: ParsedPastedTextBlock }) {
  const { t } = useTranslation('thread')
  const [expanded, setExpanded] = useState(false)
  return <div className="thread-long-prompt" data-testid="thread-pasted-block">
    <div className="thread-pasted-block-meta" title={t('composer.pastedMeta', { lines: formatNumber(block.lineCount), chars: formatNumber(block.charCount) })}>
      <FileText size={12} aria-hidden="true" />
      <span>{t('composer.pastedTextChip', { count: block.lineCount })}</span>
    </div>
    {expanded
      ? <ThreadMarkdown text={block.content} streaming={false} />
      : <p className="thread-long-prompt-preview">{promptPreview(block.content, 'paste')}</p>}
    <Button variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? t('message.showLess') : t('message.showFull')}</Button>
  </div>
}

export const ThreadMessageBody = memo(function ThreadMessageBody({ text, role, threadId, turnId, streaming = false }: {
  text: string
  role: 'user' | 'assistant'
  threadId?: string
  turnId?: string
  streaming?: boolean
}) {
  const { t } = useTranslation('thread')
  const [expanded, setExpanded] = useState(false)
  if (role === 'assistant') return <ThreadMarkdown text={text} streaming={streaming} threadId={threadId} turnId={turnId} />
  const parsed = parsePastedTextBlocks(text)
  if (parsed && parsed.pastedBlocks.length > 0) {
    const bodyText = parsed.text
    const longBody = bodyText.length > 800 || bodyText.split('\n').length > 12
    return <div className="thread-pasted-message">
      {bodyText ? (longBody ? <div className="thread-long-prompt">
        {expanded ? <ThreadMarkdown text={bodyText} streaming={streaming} /> : <p className="thread-long-prompt-preview">{promptPreview(bodyText, 'prompt')}</p>}
        <Button variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? t('message.showLess') : t('message.showFull')}</Button>
      </div> : <ThreadMarkdown text={bodyText} streaming={streaming} />) : null}
      {parsed.pastedBlocks.map((block, index) => <PastedTextBlock key={index} block={block} />)}
    </div>
  }
  const longPrompt = text.length > 800 || text.split('\n').length > 12
  if (!longPrompt) return <ThreadMarkdown text={text} streaming={streaming} />
  return <div className="thread-long-prompt">
    {expanded ? <ThreadMarkdown text={text} streaming={streaming} /> : <p className="thread-long-prompt-preview">{promptPreview(text, 'prompt')}</p>}
    <Button variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? t('message.showLess') : t('message.showFull')}</Button>
  </div>
})

/**
 * The prompt card's own parts (AG-10 §2.1, OXE-167): Copy prompt on every prompt and Edit prompt on the one
 * editablePrompt names, shown under the pointer or with focus inside; the editor in the card; and, once edited, the
 * "Edited · resent below" line in place of Edit (the old turn and its changes stay where they are).
 */
function PromptCardTools({ event, turnId, changedFiles, threadId, editable, edited, undoIncomplete, copied, text, action, onCopy }: {
  event: Extract<ThreadEvent, { type: 'message' }>
  turnId: string
  changedFiles: boolean
  threadId?: string
  editable: boolean
  edited: boolean
  undoIncomplete: boolean
  copied: boolean
  text: string
  action: (run: () => Promise<unknown>) => Promise<void>
  onCopy: (id: string, text: string) => void
}) {
  const { t } = useTranslation('thread')
  const [editing, setEditing] = useState<string | null>(null)
  const [restoreFiles, setRestoreFiles] = useState(false)
  const api = window.oxe?.thread
  const canEdit = !edited && editable && Boolean(api?.editPrompt)
  if (editing !== null && threadId && canEdit) {
    const send = (): void => {
      if (!editing.trim()) return
      const value = editing
      void action(() => api!.editPrompt!(threadId, turnId, value, { restoreFiles: !undoIncomplete && restoreFiles })).then(() => setEditing(null))
    }
    return <div className="thread-prompt-editor">
      <TextArea
        label={t('message.editPrompt')}
        value={editing}
        rows={3}
        onChange={changed => setEditing(changed.target.value)}
        onKeyDown={keyEvent => {
          if (keyEvent.key === 'Escape') {
            keyEvent.preventDefault()
            setEditing(null)
          } else if (keyEvent.key === 'Enter' && (keyEvent.ctrlKey || keyEvent.metaKey)) {
            keyEvent.preventDefault()
            if (editing.trim()) send()
          }
        }}
      />
      {changedFiles && undoIncomplete && <p role="status">{t('message.undoIncomplete')}</p>}
      {changedFiles && !undoIncomplete && <Checkbox label={t('message.undoTurnChanges')} checked={restoreFiles} onChange={changed => setRestoreFiles(changed.target.checked)} />}
      <div className="thread-prompt-editor-actions">
        <Button size="sm" variant="secondary" onClick={() => setEditing(null)}>{t('common.cancel')}</Button>
        <Button size="sm" variant="primary" disabled={!editing.trim()} onClick={send}>{t('composer.send')}</Button>
      </div>
    </div>
  }
  return <>
    {edited && <p className="thread-prompt-edited">{t('message.promptEdited')}</p>}
    <div className="thread-prompt-actions">
      <IconButton label={t('message.copyPrompt')} icon={copied ? <Check size={14} className="oxe-confirm" /> : <Copy size={14} />} onClick={() => onCopy(event.id, text)} />
      {canEdit && <IconButton label={t('message.editPrompt')} icon={<Pencil size={14} />} onClick={() => { setRestoreFiles(false); setEditing(text) }} />}
    </div>
  </>
}

// Large histories share one index for all mounted rows. The weak key releases
// it when the store replaces the immutable list.
const turnIndexes = new WeakMap<ThreadTurn[], Map<string, ThreadTurn>>()
function turnOf(turns: ThreadTurn[] | undefined, id: string): ThreadTurn | undefined {
  if (!turns || turns.length < 64) return turns?.find(turn => turn.id === id)
  let index = turnIndexes.get(turns)
  if (!index) {
    index = new Map(turns.map(turn => [turn.id, turn]))
    turnIndexes.set(turns, index)
  }
  return index.get(id)
}

interface MessageProps {
  event: Extract<ThreadEvent, { type: 'message' }>
  /** The turn this message belongs to (the prompt's turn shares its id). */
  turnId?: string
  preview?: boolean
  turnEvents: ThreadEvent[]
  snapshot: ThreadSnapshot | null
  running: boolean
  pending: boolean
  copied: boolean
  /** Suggested replies; only passed for the latest assistant message. */
  quickReplies: { label: string; value: string }[]
  action: (run: () => Promise<unknown>) => Promise<void>
  onCopy: (id: string, text: string) => void
  onQuickReply: (value: string) => void
  /** Adds the text to the composer as a Markdown quote (optional; right-click menu also quotes). */
  onQuote?: (text: string) => void
  /** Forks the conversation from this point. */
  onFork?: () => void
}

/** One user or assistant message of the timeline, with its attachments, delivery state and actions. */
export const ThreadMessageRow = memo(function ThreadMessageRow({ event, preview, turnId, turnEvents, snapshot, running, pending, copied, quickReplies, action, onCopy, onQuickReply, onFork }: MessageProps) {
  const { t } = useTranslation('thread')
  const hidden = event.role === 'assistant' && authText(event.text)
  useLayoutEffect(() => {
    if (snapshot && event.role === 'assistant' && event.text && !hidden && threadTiming?.pending(snapshot.thread.id, event.id) &&
        document.visibilityState === 'visible' && typeof requestAnimationFrame === 'function') {
      threadTiming.commit(snapshot.thread.id, liveTurnKey(snapshot), event.id, event.text.length, requestAnimationFrame)
    }
  }, [event, snapshot, hidden])
  if (hidden) return null
  const notice = event.role === 'user' ? taskNotification(event.text) : null
  if (notice) {
    // OXE-558: the provider's status in the interface's words, and the task by its description when the conversation knows it.
    const status = t(`message.taskState.${taskNoticeState(notice.status)}`)
    const taskId = taskNotificationId(event.text)
    const task = taskId ? (snapshot?.events ?? turnEvents).find((item): item is Extract<ThreadEvent, { type: 'subagent' }> => item.type === 'subagent' && item.receiverThreadIds.includes(taskId)) : undefined
    const name = task?.prompt?.replace(/\s+/g, ' ').trim() || notice.summary
    return <p className="thread-task-notice" role="note"><Clock3 size={12} aria-hidden="true" />{name ? t('message.taskNoticeSummary', { status, summary: name }) : t('message.taskNotice', { status })}</p>
  }
  const answer = event.role === 'assistant' && event.phase !== 'intermediate'
  const final = answer && threadTurnPresentation(turnEvents).finalMessageId === event.id
  const record = turnOf(snapshot?.turns, turnId ?? event.id)
  const choice = (record as (ThreadTurn & { runtimeChoice?: import('../../../shared/types/agent-runtime').AgentRuntimeChoice }) | undefined)?.runtimeChoice
  const provider = choice?.provider ?? snapshot?.thread.provider ?? 'claude'
  const showAvatar = event.role === 'assistant' && firstAnswerId(choice ? turnEvents : snapshot?.events ?? turnEvents) === event.id
  const isStreaming = event.phase !== 'final' && answerStreaming(event, turnEvents, running)
  const turnHasCompleted = turnEvents.some(item => item.type === 'completed')
  const eventIndex = event.role === 'assistant' ? turnEvents.findIndex(item => item.type === 'message' && item.id === event.id) : -1
  const followedByWorkOrReply = eventIndex !== -1 && turnEvents.slice(eventIndex + 1).some(item =>
    item.type === 'tool' || item.type === 'subagent' || item.type === 'request' || item.type === 'approval' || (item.type === 'message' && item.role === 'assistant')
  )
  // Show the footer (Copy, Fork, timestamp) only on the final assistant answer of a finished turn (or imported idle history without a completed marker), never on mid-turn progress commentary.
  const showFooter = answer && !isStreaming && (final || (!running && !turnHasCompleted && !followedByWorkOrReply))
  const delivery = event.role === 'user' ? snapshot?.deliveries?.[event.id] : undefined
  const messageTimeMs = showFooter ? (turnId ? record?.completedAt ?? record?.startedAt : undefined) ?? snapshot?.thread.updatedAt : undefined
  return <MessageCard preview={preview} event={event} turnId={turnId} threadId={snapshot?.thread.id} provider={provider} runtimeModel={choice?.model}
    canShare={canOffer(snapshot?.thread.capabilities?.features?.exportEvidence)} messageTimeMs={messageTimeMs} showAvatar={showAvatar} isStreaming={isStreaming} final={final} showFooter={showFooter}
    editable={event.role === 'user' && !running && editablePrompt(snapshot)?.messageId === event.id} edited={Boolean(record?.editedInto)}
    changedFiles={event.role === 'user' && turnEvents.some(value => value.type === 'tool' && Boolean(value.files?.length))}
    undoIncomplete={Boolean(record?.undoIncomplete)} delivery={delivery?.state === 'delivered' ? undefined : delivery}
    running={running} pending={pending} copied={copied} quickReplies={quickReplies} action={action}
    onCopy={onCopy} onQuickReply={onQuickReply} onFork={showFooter ? onFork : undefined} />
})

/** Only row-local data crosses the memo boundary. A subsequent answer can
 * replace the snapshot without rebuilding this card or retaining the old snapshot. */
const MessageCard = memo(function MessageCard({ event, turnId, threadId, provider, runtimeModel, messageTimeMs, showAvatar, isStreaming, final, showFooter,
  preview, canShare, editable, edited, changedFiles, undoIncomplete, delivery, running, pending, copied, quickReplies, action, onCopy, onQuickReply, onFork
}: Omit<MessageProps, 'turnEvents' | 'snapshot' | 'onQuote'> & {
  threadId?: string
  runtimeModel?: string
  provider: ThreadSnapshot['thread']['provider']
  messageTimeMs?: number
  showAvatar: boolean
  isStreaming: boolean
  final: boolean
  canShare: boolean
  showFooter: boolean
  editable: boolean
  edited: boolean
  changedFiles: boolean
  undoIncomplete: boolean
  delivery?: ThreadDelivery
}) {
  const { t } = useTranslation('thread')
  const gallery = useThreadMediaGallery()
  const api = window.oxe?.thread
  useLayoutEffect(() => {
    threadTiming?.rowCommitted(event.role)
    if (threadId) threadTiming?.mounted(threadId)
  })
  const answer = event.role === 'assistant' && event.phase !== 'intermediate'
  const displayText = event.role === 'user' && event.id.startsWith('native:') ? formatNativeUserText(event.text) : event.text
  if (!displayText && !event.historicalQuestions?.length && !event.attachments?.length) return null
  const cleanCopySource = event.role === 'user' ? stripPastedTextWrappers(displayText) : displayText
  const copyText = event.historicalQuestions?.length ? [cleanCopySource, t('message.recovered'), ...event.historicalQuestions.flatMap(question => [question.title, ...(question.options ?? []).map(option => `- ${option}`)])].filter(Boolean).join('\n\n') : cleanCopySource
  // OXE-534: a reader names who said each message, as the screen does once per conversation.
  const author = event.role === 'user' ? t('message.authorYou') : t('message.authorAgent', { agent: threadAgentName(provider) })
  const relativeTime = messageTimeMs ? formatRelative(messageTimeMs).replace(/^(\p{L})/u, char => char.toUpperCase()) : ''
  const exactDateTime = messageTimeMs
    ? formatDateTime(messageTimeMs, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : ''
  return <article className={`thread-message thread-message-${event.role}${final ? ' is-final-response' : ''}`} data-ui={event.role === 'user' ? 'prompt-card' : undefined} data-streaming={isStreaming ? 'true' : undefined} aria-label={preview ? t('view.sendingMessage') : author}>
    {showAvatar && (
      <div className="thread-agent-label">
        <span className="thread-agent-avatar" aria-hidden="true">
          <AgentProviderIcon provider={provider} size={15} />
        </span>
        <span className="thread-agent-name">{threadAgentName(provider)}{runtimeModel && ' · ' + runtimeModel}</span>
      </div>
    )}
    {event.role === 'user' && event.attachments?.length ? (
      <ul className="thread-sent-attachments" aria-label={t('message.attachments')}>
        {event.attachments.map(attachment => {
          if (isImageAttachment(attachment) && threadId) {
            const thumbUrl = attachmentMediaUrl(threadId, attachment.id, 160)
            const hoverUrl = attachmentMediaUrl(threadId, attachment.id, 960)
            const fullUrl = attachmentMediaUrl(threadId, attachment.id)
            return (
              <li key={attachment.id} className="thread-sent-attachment-tile" data-testid="sent-attachment-tile">
                <FloatingHoverCard
                  maxWidth={540}
                  preferredSide="top"
                  testId="sent-attachment-hover"
                  content={() => (
                    <div className="thread-attachment-hover">
                      <AttachmentPreview src={hoverUrl} original={fullUrl} name={attachment.name} hover />
                      <div className="thread-attachment-hover-footer">
                        <span className="thread-attachment-hover-name">{attachment.name}</span>
                      </div>
                    </div>
                  )}
                >
                  <Button
                    variant="ghost"
                    type="button"
                    className="thread-sent-attachment-btn"
                    aria-label={attachment.name}
                    title={attachment.name}
                    onClick={() => gallery?.openItem({
                      id: `attachment:${attachment.id}`,
                      kind: 'image',
                      name: attachment.name,
                      mediaUrl: fullUrl,
                      thumbUrl,
                      previewUrl: hoverUrl,
                      sizeBytes: attachment.bytes,
                      mimeType: attachment.mimeType,
                      source: 'attachment',
                      turnId,
                      eventId: event.id
                    })}
                  >
                    <AttachmentPreview src={thumbUrl} original={fullUrl} name={attachment.name} />
                  </Button>
                </FloatingHoverCard>
              </li>
            )
          }
          return (
            <li key={attachment.id} title={attachment.name}>
              <ImageIcon size={14} aria-hidden="true" />
              <span>{attachment.name}</span>
              <small>{kilobytes(attachment.bytes)}</small>
            </li>
          )
        })}
      </ul>
    ) : null}
    {event.phase === 'steer' && <small>{t('presentation.steer')}</small>}
    {event.textTruncated && <p role="status">{t('presentation.clipped', { count: event.originalLength ?? event.text.length })}</p>}
    <ThreadMessageBody text={displayText} role={event.role} streaming={isStreaming} threadId={threadId} turnId={turnId} />
    {event.role === 'user' && event.origin === 'execute-plan' && <p className="thread-prompt-origin">{t('plan.run')}</p>}
    {event.role === 'user' && event.author && <p className="thread-prompt-origin" data-author={event.author.kind}>{event.author.kind === 'agent' ? t('message.fromAgent', { name: event.author.label }) : t('message.fromDelegation')}</p>}
    {event.role === 'user' && event.context?.length ? <ul className="thread-sent-context" aria-label={t('message.context')}>{event.context.map(file => {
      const ContextIcon = file.path === '@changes' ? GitCompareArrows : file.path.startsWith('@terminal') ? TerminalSquare : file.path.startsWith('@folder:') ? Folder : file.path.startsWith('@thread:') ? MessageSquareText : FileText
      return <li key={file.path} title={t(file.truncated ? 'message.bytesTruncated' : 'message.bytes', { bytes: formatNumber(file.bytes) })}>
        <ContextIcon size={12} aria-hidden="true" />
        {threadId && file.path && !file.path.startsWith('@')
          ? <PathLink raw={file.path} threadId={threadId} turnId={turnId} />
          : <span>{file.path}</span>}
        {file.truncated && <small>{t('message.truncated')}</small>}
      </li>
    })}</ul> : null}
    {event.role === 'user' && event.brief ? <details className="thread-sent-brief"><summary>{t('message.brief')}</summary><pre>{event.brief}</pre></details> : null}
    {threadId && (preview || delivery) ? <ThreadDeliveryNote delivery={delivery} disabled={pending} onResend={() => void action(() => api!.send(threadId, event.text, event.attachments?.map(attachment => attachment.id) ?? []))} /> : null}
    {event.historicalQuestions?.length ? <ThreadHistoricalQuestions questions={event.historicalQuestions} /> : null}
    {answer && quickReplies.length > 0 && <div className="thread-quick-replies" aria-label={t('message.suggested')}><small>{t('message.suggestedHint')}</small><div>{quickReplies.map(option => <Button variant="secondary" size="sm" key={option.value} onClick={() => onQuickReply(option.value)}>{option.label}</Button>)}</div></div>}
    {event.role !== 'user' && event.attachments?.length ? <div className="thread-message-attachments" aria-label={t('message.attachments')}>{event.attachments.map(attachment => <span key={attachment.id}><Paperclip size={12} />{attachment.name}<small>{kilobytes(attachment.bytes)}</small></span>)}</div> : null}
    {event.role === 'user' && !preview && <PromptCardTools event={event} turnId={turnId ?? event.id} threadId={threadId} changedFiles={changedFiles} editable={editable} edited={edited} undoIncomplete={undoIncomplete} copied={copied} text={cleanCopySource} action={action} onCopy={onCopy} />}
    {showFooter && <div className="thread-message-actions" data-copied={copied ? 'true' : undefined}>
      <IconButton data-action="copy" size="sm" label={copied ? t('message.copiedLabel') : final ? t('message.copyFinal') : t('message.copyResponse')} title={copied ? t('message.copied') : final ? t('message.copyFinal') : t('message.copyResponse')} onClick={() => onCopy(event.id, copyText)} icon={copied ? <Check size={14} strokeWidth={1.8} className="oxe-confirm" aria-hidden="true" /> : <Copy size={14} strokeWidth={1.65} aria-hidden="true" />} />
      {canShare && copyText && <ShareAnswer key={event.id} text={copyText} onCopy={value => onCopy(event.id, value)} />}
      {onFork && <IconButton data-action="fork" size="sm" label={t('message.forkFromHere')} title={t('message.forkFromHere')} disabled={running || pending} onClick={onFork} icon={<Split size={14} strokeWidth={1.65} className="thread-message-fork-icon" aria-hidden="true" />} />}
      {relativeTime && messageTimeMs !== undefined && (
        <Tooltip content={exactDateTime} side="top">
          <time className="thread-message-timestamp" dateTime={new Date(messageTimeMs).toISOString()} tabIndex={0}>{relativeTime}</time>
        </Tooltip>
      )}
    </div>}
  </article>
})


/** A local draft lets the reader redact the response before copying it. */
function ShareAnswer({ text, onCopy }: { text: string; onCopy: (value: string) => void }) {
  const { t } = useTranslation('thread')
  const [draft, setDraft] = useState<string | null>(null)
  const close = () => setDraft(null)
  return <>
    <IconButton data-action="share" size="sm" label={t('message.shareResponse')} title={t('message.shareResponse')}
      icon={<Share2 size={14} aria-hidden="true" />} onClick={() => setDraft(text)} />
    {draft !== null && <Dialog title={t('message.shareResponse')} size="md" onClose={close}
      actions={{ primary: { label: t('message.copy'), disabled: !draft.trim(), onClick: () => { onCopy(draft); close() } } }}>
      <TextArea aria-label={t('message.sharePreview')} value={draft} rows={8} spellCheck={false} onChange={event => setDraft(event.target.value)} />
    </Dialog>}
  </>
}
