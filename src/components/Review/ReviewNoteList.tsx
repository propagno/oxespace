import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useDiffCommentsStore } from '../../store/diff-comments.store'
import { Button, toast } from '../../ui'
import type { ReviewNote } from './reviewNotes'

function NoteRow({ note, location }: { note: ReviewNote; location: number | null }) {
  const { t } = useTranslation('code')
  const [draft, setDraft] = useState<{ base: ReviewNote; text: string } | null>(null)
  const revise = useDiffCommentsStore(state => state.revise)
  const line = note.endLine ? note.lineNo + '–' + note.endLine : String(note.lineNo)
  const moved = location !== note.lineNo && !note.resolvedAt
  return <li>
    <strong>{note.filePath} · {line}</strong>
    {note.resolvedAt && <span>{t('review.resolved')}</span>}
    {draft === null ? <p>{note.body}</p> : <textarea rows={3} aria-label={t('review.editNote')}
      value={draft.text} onChange={event => setDraft({ ...draft, text: event.target.value })}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); setDraft(null) }
      }} />}
    <div>
      {moved && draft === null && (location == null ? <span role="status">{t('review.missingAnchor')}</span> :
        <Button size="sm" variant="secondary" onClick={() => revise(note, {
          lineNo: location, endLine: note.endLine ? note.endLine + location - note.lineNo : undefined
        })}>{t('review.moveNote', { line: location })}</Button>)}
      {draft !== null ? <>
        {draft.base !== note && <span role="status">{t('review.checkNotes')}</span>}
        <Button size="sm" variant="primary" disabled={!draft.text.trim() || draft.base !== note} onClick={() => {
          if (revise(draft.base, { body: draft.text.trim() })) setDraft(null)
          else toast({ title: t('review.checkNotes'), intent: 'warning' })
        }}>{t('review.saveNote')}</Button>
        <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>{t('ui.cancel', { ns: 'common' })}</Button>
      </> : <>
        {!note.resolvedAt && <Button size="sm" variant="ghost" onClick={() => setDraft({ base: note, text: note.body })}>{t('review.editNote')}</Button>}
        <Button size="sm" variant="secondary" onClick={() => revise(note, { resolvedAt: note.resolvedAt ? undefined : Date.now() })}>
          {t(note.resolvedAt ? 'review.reopenNote' : 'review.resolveNote')}
        </Button>
      </>}
    </div>
  </li>
}

export function ReviewNotes({ notes, locations }: { notes: ReviewNote[]; locations: Map<string, number | null> }) {
  const { t } = useTranslation('code')
  const [mounted, setMounted] = useState(false)
  if (!notes.length) return null
  const stale = notes.some(note => !note.resolvedAt && locations.get(note.id) !== note.lineNo)
  return <details className="review-note-list" onToggle={event => { if (event.currentTarget.open) setMounted(true) }}>
    <summary>{t('review.reviewNotes')} · {notes.length}{stale && ' · ' + t('review.checkNotes')}</summary>
    {mounted && <ul>{notes.map(note => <NoteRow key={note.id} note={note} location={locations.get(note.id) ?? null} />)}</ul>}
  </details>
}
