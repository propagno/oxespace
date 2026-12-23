import { useState, type ReactElement } from 'react'
import { Check, MessageSquare, Send } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Badge, Button, TextField } from '../../ui'

export interface InlineReviewThread {
  id: string
  author: string
  path?: string
  line?: number
  body: string
  resolved: boolean
  replies: Array<{ id: string; author: string; body: string }>
}

export interface GitHubReviewComposerProps {
  threads: InlineReviewThread[]
  onReply: (threadId: string, body: string) => void
  onToggleResolve: (threadId: string) => void
  onAddThread: (body: string) => void
}

/** Inline PR review threads with quick reply, resolve toggle, and new comment composer. */
export function GitHubReviewComposer({
  threads,
  onReply,
  onToggleResolve,
  onAddThread
}: GitHubReviewComposerProps): ReactElement {
  const { t } = useTranslation('thread')
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({})
  const [newComment, setNewComment] = useState('')

  const sendReply = (threadId: string): void => {
    const text = (replyDrafts[threadId] ?? '').trim()
    if (!text) return
    onReply(threadId, text)
    setReplyDrafts(prev => ({ ...prev, [threadId]: '' }))
  }

  const submitNew = (): void => {
    const text = newComment.trim()
    if (!text) return
    onAddThread(text)
    setNewComment('')
  }

  return (
    <div className="pr-review-threads" data-testid="pr-review-threads">
      {threads.length === 0 ? (
        <p className="pr-tab-muted">{t('prTab.threads.empty')}</p>
      ) : (
        <ul className="pr-thread-list">
          {threads.map(thread => (
            <li key={thread.id} className={`pr-thread-card${thread.resolved ? ' is-resolved' : ''}`}>
              <div className="pr-thread-head">
                <span className="pr-thread-author">
                  <MessageSquare size={12} aria-hidden="true" />
                  <strong>{thread.author}</strong>
                  {thread.path ? <code>{thread.path}{thread.line ? `:${thread.line}` : ''}</code> : null}
                </span>
                <div className="pr-thread-head-actions">
                  {thread.resolved ? <Badge intent="success">{t('prTab.threads.resolved')}</Badge> : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Check size={12} aria-hidden="true" />}
                    data-testid={`pr-thread-resolve-${thread.id}`}
                    onClick={() => onToggleResolve(thread.id)}
                  >
                    {thread.resolved ? t('prTab.threads.reopen') : t('prTab.threads.resolve')}
                  </Button>
                </div>
              </div>
              <p className="pr-thread-body">{thread.body}</p>
              {thread.replies.length > 0 && (
                <ul className="pr-thread-replies">
                  {thread.replies.map(reply => (
                    <li key={reply.id}>
                      <strong>{reply.author}:</strong> <span>{reply.body}</span>
                    </li>
                  ))}
                </ul>
              )}
              {!thread.resolved && (
                <div className="pr-thread-reply-row">
                  <TextField
                    aria-label={t('prTab.threads.replyPlaceholder')}
                    placeholder={t('prTab.threads.replyPlaceholder')}
                    value={replyDrafts[thread.id] ?? ''}
                    onChange={event => setReplyDrafts(prev => ({ ...prev, [thread.id]: event.target.value }))}
                    onKeyDown={event => {
                      if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault()
                        sendReply(thread.id)
                      }
                    }}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Send size={12} aria-hidden="true" />}
                    disabled={!(replyDrafts[thread.id] ?? '').trim()}
                    onClick={() => sendReply(thread.id)}
                  >
                    {t('prTab.threads.reply')}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="pr-thread-reply-row">
        <TextField
          aria-label={t('prTab.threads.addNote')}
          placeholder={t('prTab.threads.addNotePlaceholder')}
          value={newComment}
          onChange={event => setNewComment(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              submitNew()
            }
          }}
        />
        <Button size="sm" variant="secondary" disabled={!newComment.trim()} onClick={submitNew}>
          {t('prTab.threads.reply')}
        </Button>
      </div>
    </div>
  )
}
