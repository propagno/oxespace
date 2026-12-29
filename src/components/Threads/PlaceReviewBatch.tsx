import { useTranslation } from 'react-i18next'
import type { DiffComment } from '../../../shared/types/diff-comments'
import type { ConversationThread } from '../../../shared/types/thread'
import { Button } from '../../ui/Button'

export function PlaceReviewBatch({ thread, notes, busy, checking, onConfirm }: {
  thread: ConversationThread; notes: DiffComment[]; busy: boolean; checking: boolean; onConfirm: () => void
}) {
  const { t } = useTranslation('code')
  const roots = new Map<string, Map<string, DiffComment[]>>()
  for (const note of notes) {
    const root = note.review!.root
    const files = roots.get(root) ?? new Map<string, DiffComment[]>()
    const lines = files.get(note.filePath) ?? []
    lines.push(note)
    files.set(note.filePath, lines)
    roots.set(root, files)
  }
  return <div className="place-review-batch" data-testid="places-review-batch">
    {checking && <span role="status">{t('changes.comments.unconfirmed')}</span>}
    <details key={JSON.stringify([thread.id, thread.provider, thread.accountId, thread.generation, notes.map(n => [n.id, n.lineNo])])}>
      <summary>{t('changes.comments.preview', { count: notes.length })} · {thread.provider} · {thread.title}</summary>
      {Array.from(roots, ([root, files]) => <section key={root}>
        <strong>{root}</strong>
        {Array.from(files, ([file, lines]) => <div key={file}>
          <code>{file}</code>
          {lines.map(note => <p key={note.id}><code>{note.side === 'old' ? '−' : '+'}{note.delivery?.lineNo ?? note.lineNo}</code> {note.body}</p>)}
        </div>)}
      </section>)}
      <Button size="sm" variant="primary" loading={busy} type="button" onClick={onConfirm}>
        {checking ? t('changes.comments.checkReceipt') : t('changes.comments.sendCount', { count: notes.length })}
      </Button>
    </details>
  </div>
}
