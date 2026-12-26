import { reviewRecipient, type ReviewReceipt } from '../../../shared/threadReview'
import type { ConversationThread } from '../../../shared/types/thread'
import { PlaceReviewBatch } from './PlaceReviewBatch'
import { readPlacesCache, writePlacesCache } from './placesCache'
import { observePlaces, type ReadPlaceDiff } from './placesReads'
import { PlaceDiffRows } from './PlaceDiffRows'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { FileText, MessageSquarePlus, WrapText, X } from 'lucide-react'
import { Button, IconButton } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { TextArea } from '../../ui/Field'
import { Badge, Skeleton } from '../../ui/Display'
import { toast } from '../../ui/Toast'
import { i18n } from '../../i18n'
import { commentAnchor, formatDiffComments, type DiffComment } from '../../../shared/types/diff-comments'
import { THREAD_PLACE_LIMITS, type ThreadPlace, type ThreadPlaceWrite } from '../../../shared/types/thread-places'
import type { GitDiff } from '../../../shared/types/git'
import { useDiffCommentsStore } from '../../store/diff-comments.store'
import { useEditorStore } from '../../store/editor.store'
import { useThreadWorkbenchStore } from '../../store/thread-workbench.store'
import { useThreadWorktreeFinishStore } from '../../store/thread-worktree-finish.store'
import { PlaceDriftCard } from './PlaceDriftCard'
import { clockTime, hunkLine, middlePath, orderPlaces, placeGroups, placesBridge, placesStats, shortCommit, showsDriftCard } from './placesModel'
import { contextKey, hunkLineEntries, resolveNotes, reviewTarget, type LineEntry, type Loaded, type ReviewGroup } from './placeReview'
import './PlacesChanges.css'

type DiffFile = GitDiff['files'][number]
type DiffHunk = NonNullable<DiffFile['hunks']>[number]
type Undo = (input: { path: string; hunk?: string; seenMtime: number }) => Promise<void>
/** Return `false` or reject to signal delivery failure (OXE-150). */
export type PlacesSend = (text: string) => void | boolean | Promise<void | boolean>

/** Isolated store scope per conversation so comments in one thread never appear in another (OXE-150 Risco 1). */
export function threadCommentScope(threadId: string, workspaceId?: string): string {
  return workspaceId ? `thread:${workspaceId}:${threadId}` : `thread:${threadId}`
}

interface LineCommentOps {
  comments: DiffComment[]
  onAdd: (filePath: string, entry: LineEntry, body: string) => void
  relocate?: DiffComment
  finishMove: (id: string) => void
  onRemove: (id: string) => void
}

/** What a hunk offers besides undo: a comment sent to the conversation, and the file opened at the hunk's line. */
interface HunkActions { openAt: (path: string, line: number) => void; comment?: PlacesSend; lineComments: LineCommentOps }

function openFolder(path: string): void {
  const app = (window as unknown as { oxe?: { app?: { openIn?: (...args: unknown[]) => Promise<unknown> } } }).oxe?.app
  void app?.openIn?.({ path })?.catch(() => undefined)
}

function openInEditor(threadId: string, workspaceId: string | undefined, rootPath: string, relativePath: string, line: number): void {
  if (!workspaceId) return
  void useEditorStore.getState().openFile({ workspaceId, rootPath, relativePath, line })
  useThreadWorkbenchStore.getState().setView(threadId, { panel: 'files' })
}

export interface PlacesChangesProps {
  reviewThread?: ConversationThread
  threadId: string
  workspaceId?: string
  /** Sends a review request, a hunk comment or a batch of line comments to the conversation; return false or reject on failure. */
  onSend?: PlacesSend
  /** Shows the changes of the latest turn; without it By turn is unavailable. */
  onByTurn?: () => void
}

/**
 * U4.1: the conversation's changes grouped by place (task worktree, main checkout, another checkout, outside), each
 * against its own base; a place whose branch moved carries its drift card (U4.2) and keeps the task's changes apart
 * from the branch switch's. It keeps ChangesPanel's features (CR-F4-D1): All changes · By turn, the +/− count, Ask
 * for a review, Finish the worktree…, line comments sent in one batch (OXE-150) and per hunk Comment and Open in editor.
 */
export function PlacesChanges(props: PlacesChangesProps): ReactElement {
  // Never carry a draft, an in-flight validation or its status to a new owner.
  return <PlacesReview key={JSON.stringify([threadCommentScope(props.threadId, props.workspaceId), props.reviewThread && reviewRecipient(props.reviewThread)])} {...props} />
}

function PlacesReview(props: PlacesChangesProps): ReactElement {
  const { threadId, workspaceId, onSend, onByTurn } = props
  const { t } = useTranslation('thread')
  const { t: tc } = useTranslation('code')
  const initialCache = readPlacesCache(threadId)
  const [places, setPlaces] = useState<ThreadPlace[] | null>(() => initialCache?.places ?? (placesBridge()?.places ? null : []))
  const [capped, setCapped] = useState(() => initialCache?.capped ?? false)
  const [groups, setGroups] = useState<Record<string, Loaded>>(() => initialCache?.groups ?? {})
  const [collisions, setCollisions] = useState<Record<string, string[]>>(() => initialCache?.collisions ?? {})
  const [sendingComments, setSendingComments] = useState(false)
  const [sendNotice, setSendNotice] = useState<{ kind: 'sent' | 'failed' | 'draft'; text: string } | null>(null)
  const [relocate, setRelocate] = useState<string>()
  const validating = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => { validating.current?.abort(); validating.current = null }, [])
  const [wordWrap, setWordWrap] = useState(false)

  const commentScope = threadCommentScope(threadId, workspaceId)
  const allComments = useDiffCommentsStore((s) => s.comments)
  const addDiffComment = useDiffCommentsStore((s) => s.add)
  const removeDiffComment = useDiffCommentsStore((s) => s.remove)
  const clearDiffComments = useDiffCommentsStore((s) => s.clear)
  const scopedComments = useMemo(() => allComments.filter((c) => c.workspaceId === commentScope), [allComments, commentScope])
  const { pending: pendingComments, stale, visible } = useMemo(
    () => resolveNotes(scopedComments, places ?? [], groups), [scopedComments, places, groups])
  const lineComments = useCallback((place: ThreadPlace, group: ReviewGroup, diff: GitDiff): LineCommentOps => ({
    comments: visible.filter(c => c.review?.placeId === place.id && c.review.group === group),
    relocate: stale.find(c => c.id === relocate),
    finishMove: (id) => { removeDiffComment(id); setRelocate(undefined) },
    onAdd: (filePath, entry, body) => {
      const { side, lineNo, content: lineContent, before, after } = entry
      const review = { ...reviewTarget(place, group, diff), before: contextKey(before), after: contextKey(after) }
      addDiffComment({ workspaceId: commentScope, filePath, side, lineNo, lineContent, body, review })
      setSendNotice(null)
    },
    onRemove: removeDiffComment
  }), [visible, stale, relocate, addDiffComment, commentScope, removeDiffComment])

  const held = useMemo(() => {
    const batches = new Map<string, DiffComment[]>()
    for (const note of scopedComments) {
      if (!note.delivery || !note.review || note.sentAt != null) continue
      const id = note.delivery.batchId
      const batch = batches.get(id) ?? []
      batch.push(note)
      batches.set(id, batch)
    }
    return batches
  }, [scopedComments])

  const deliver = async (notes: DiffComment[], checkOnly: boolean): Promise<ReviewReceipt> => {
    const submit = window.oxe.thread?.sendReview
    const thread = props.reviewThread
    if (!submit || !thread || thread.id !== threadId || thread.workspaceId !== workspaceId) return 'refused'
    const previous = notes[0]?.delivery
    if (checkOnly && previous?.count !== notes.length) return 'unknown'
    const batchId = previous?.batchId ?? crypto.randomUUID()
    const store = useDiffCommentsStore.getState()
    const reserved = checkOnly ? notes : store.reserveBatch(scopedComments, notes, batchId)
    if (!reserved.length) return 'refused'
    const text = formatDiffComments(reserved.map(note => ({ ...note, lineNo: note.delivery!.lineNo })))
    const outcome = await submit(threadId, text, { batchId, recipient: reviewRecipient(thread), checkOnly })
      .catch(() => 'unknown' as const)
    if (outcome === 'acknowledged' || (!checkOnly && outcome === 'refused')) store.settleBatch(reserved, outcome)
    return outcome
  }

  const sendLineComments = async (checking?: DiffComment[]): Promise<void> => {
    if (sendingComments || validating.current || !places) return
    if (!checking && ((!onSend && !props.reviewThread) || !pendingComments.length || stale.length)) return
    const request = new AbortController()
    validating.current = request
    setSendingComments(true)
    setSendNotice(null)
    try {
      if (checking) {
        const receipt = await deliver(checking, true)
        if (!request.signal.aborted) setSendNotice(receipt === 'acknowledged'
          ? { kind: 'sent', text: tc('changes.comments.sent', { count: checking.length }) }
          : { kind: 'failed', text: tc('changes.comments.receiptMissing') })
        return
      }
      // Files can change before the watcher fires. Read only the affected checkouts.
      const fresh: Record<string, Loaded> = {}
      const roots: ThreadPlace[] = []
      for (const id of new Set(pendingComments.map(c => c.review!.placeId))) {
        const result = await placesBridge()?.placeDiff?.(threadId, id)
        if (request.signal.aborted) return
        if (!result || result.place.id !== id) throw new Error('Review target unavailable')
        fresh[id] = placeGroups(result) ?? 'failed'
        roots.push(result.place)
      }
      const current = useDiffCommentsStore.getState().comments
      if (scopedComments.some(note => !current.includes(note))) return
      const { pending: batch, stale: changed } = resolveNotes(pendingComments, roots, fresh)
      if (changed.length || batch.some((c, i) => c.lineNo !== pendingComments[i].lineNo)) {
        setGroups(prev => ({ ...prev, ...fresh }))
        setPlaces(prev => prev?.map(p => roots.find(r => r.id === p.id) ?? p) ?? null)
        setSendNotice(changed.length ? null : { kind: 'failed', text: tc('changes.comments.moved') })
        return
      }
      if (props.reviewThread) {
        const receipt = await deliver(batch, false)
        if (receipt === 'unknown') return
        if (receipt === 'refused') {
          if (!request.signal.aborted) setSendNotice({ kind: 'failed', text: tc('changes.comments.unavailable') })
          return
        }
      } else {
        const acknowledged = await onSend!(formatDiffComments(batch))
        if (acknowledged === false) throw new Error('Review not delivered')
        if (acknowledged !== true) {
          if (!request.signal.aborted) setSendNotice({ kind: 'draft', text: tc('changes.comments.drafted') })
          return
        }
        const ids = new Set(batch.map(item => item.id))
        useDiffCommentsStore.getState().settleBatch(scopedComments.filter(note => ids.has(note.id)), 'acknowledged')
      }
      if (!request.signal.aborted) setSendNotice({ kind: 'sent', text: tc('changes.comments.sent', { count: batch.length }) })
    } catch {
      if (!request.signal.aborted) setSendNotice({ kind: 'failed', text: tc('changes.comments.notSent') })
    } finally {
      if (validating.current === request) validating.current = null
      if (!request.signal.aborted) setSendingComments(false)
    }
  }

  const readDiff = useCallback(async (placeId: string, signal?: AbortSignal, shared?: ReadPlaceDiff): Promise<Loaded> => {
    let next: Loaded
    try {
      next = placeGroups(await (shared ? shared(placeId) : placesBridge()?.placeDiff?.(threadId, placeId))) ?? 'failed'
    } catch {
      next = 'failed'
    }
    if (!signal?.aborted) {
      setGroups(current => ({ ...current, [placeId]: next }))
    }
    return next
  }, [threadId])

  useEffect(() => {
    if (places) writePlacesCache(threadId, { places, capped, groups, collisions })
  }, [threadId, places, capped, groups, collisions])

  useEffect(() => {
    const api = placesBridge()
    if (!api?.places) return
    return observePlaces(api, threadId, async (list, diff, signal) => {
      try {
        const result = await list
        if (signal.aborted) return
        const ordered = orderPlaces(result.places)
        setPlaces(ordered)
        setCapped(result.capped)
        const ids = new Set(ordered.map(place => place.id))
        setGroups(current => Object.fromEntries(Object.entries(current).filter(([id]) => ids.has(id))))
        // Publish individual diffs as they finish. Closing the panel stops new IPC.
        let cursor = 0
        async function worker(): Promise<void> {
          while (!signal.aborted && cursor < ordered.length) {
            await readDiff(ordered[cursor++].id, signal, diff)
          }
        }
        async function loadCollisions(): Promise<void> {
          const byFile: Record<string, string[]> = {}
          try {
            const found = await api?.collisions?.(threadId)
            for (const collision of Array.isArray(found) ? found : []) {
              byFile[collision.file] = [...(byFile[collision.file] ?? []), ...collision.others.map(other => other.title)]
            }
          } catch { /* A failed collision lookup must not hide the diff. */ }
          if (!signal.aborted) setCollisions(byFile)
        }
        await Promise.all([worker(), worker(), loadCollisions()])
      } catch {
        if (!signal.aborted) setPlaces([])
      }
    })
  }, [threadId, readDiff])

  if (places === null) return <div className="places-changes" aria-busy="true"><Skeleton lines={4} label={t('places.loading')} /></div>
  const loaded = places.every(place => groups[place.id] !== undefined)
  const stats = placesStats(places.map(place => { const value = groups[place.id]; return value === 'failed' ? null : value }))
  const drifting = places.some(place => showsDriftCard(place))
  const cappedLine = capped ? <p className="places-note">{t('places.capped', { limit: THREAD_PLACE_LIMITS.places })}</p> : null
  const failed = places.some(p => groups[p.id] === 'failed')
  if (loaded && !failed && !stale.length && !held.size && !sendNotice && stats.files === 0 && !drifting) return <div className="places-changes"><p className="places-note">{t('places.empty')}</p>{cappedLine}</div>
  const worktree = places.some(place => place.kind === 'worktree')
  const files = t('places.files', { count: stats.files })
  return <div className="places-changes" data-wrap={wordWrap ? 'true' : undefined}>
    <div className="places-toolbar">
      <div className="places-view" role="radiogroup" aria-label={t('places.view.label')}>
        <Button size="sm" variant="ghost" role="radio" aria-checked="true">{t('places.view.all')}</Button>
        <Button size="sm" variant="ghost" role="radio" aria-checked="false" disabled={!onByTurn} onClick={onByTurn}>{t('places.view.byTurn')}</Button>
      </div>
      <span className="places-toolbar-actions">
        <Button
          size="sm"
          variant={wordWrap ? 'secondary' : 'ghost'}
          aria-pressed={wordWrap}
          title={tc('changes.wordWrap')}
          icon={<WrapText size={14} aria-hidden="true" />}
          onClick={() => setWordWrap(value => !value)}
        >
          {tc('changes.wordWrap')}
        </Button>
        {pendingComments.length > 0 && !stale.length ? (
          <span className="places-comments-group" role="group" aria-label={tc('changes.comments.label')}>
            <IconButton
              size="sm"
              variant="ghost"
              disabled={sendingComments || held.size > 0}
              label={tc('changes.comments.discard')}
              title={tc('changes.comments.discardTitle')}
              icon={<X size={14} aria-hidden="true" />}
              onClick={() => { clearDiffComments(commentScope); setSendNotice(null) }}
            />
            {onSend && !props.reviewThread ? (
              <Button
                variant="primary"
                size="sm"
                loading={sendingComments}
                title={tc('changes.comments.sendTitle')}
                onClick={() => void sendLineComments()}
              >
                {tc('changes.comments.sendCount', { count: pendingComments.length })}
              </Button>
            ) : null}
          </span>
        ) : null}
        <Button size="sm" disabled={!onSend} onClick={() => void onSend?.(t('places.reviewPrompt'))}>{t('places.askReview')}</Button>
        {worktree
          ? <Button size="sm" variant="ghost" onClick={() => useThreadWorktreeFinishStore.getState().ask(threadId, 'archive')}>{t('places.finish')}</Button>
          : null}
      </span>
    </div>
    {loaded && stale.map(note => (
      <div key={note.id} className="place-line-comment-card" data-testid="places-stale-comment">
        <strong>{tc('changes.comments.stale')}</strong>
        <code className="place-note-source">{note.review?.root} {note.filePath}:{note.lineNo} · {note.lineContent}</code>
        <p className="place-line-comment-body">{note.body}</p>
        <div className="place-line-comment-footer">
          <Button size="sm" variant="ghost" onClick={() => removeDiffComment(note.id)}>{tc('changes.comments.remove')}</Button>
          <Button size="sm" aria-pressed={relocate === note.id} onClick={() => setRelocate(relocate === note.id ? undefined : note.id)}>
            {tc(relocate === note.id ? 'changes.comments.cancel' : 'changes.comments.reselect')}
          </Button>
        </div>
      </div>
    ))}
    {props.reviewThread && Array.from(held, ([id, notes]) =>
      <PlaceReviewBatch key={id} thread={props.reviewThread!} notes={notes} busy={sendingComments} checking
        onConfirm={() => void sendLineComments(notes)} />)}
    {props.reviewThread && pendingComments.length > 0 && !stale.length &&
      <PlaceReviewBatch thread={props.reviewThread} notes={pendingComments} busy={sendingComments} checking={false}
        onConfirm={() => void sendLineComments()} />}
    {sendNotice ? (
      <div role="status" className={`places-send-notice${sendNotice.kind === 'failed' ? ' is-failed' : ''}`} data-testid="places-comments-notice" data-kind={sendNotice.kind}>
        <span>{sendNotice.text}</span>
        {!props.reviewThread && sendNotice.kind === 'failed' && pendingComments.length > 0 && !stale.length ? (
          <Button variant="secondary" size="sm" loading={sendingComments} onClick={() => void sendLineComments()}>
            {tc('changes.comments.retry')}
          </Button>
        ) : null}
      </div>
    ) : null}
    {(loaded && !failed) || stats.files > 0 ? (
      <p className="places-summary">
        {stats.places > 1 ? `${files} ${t('places.inPlaces', { count: stats.places })}` : files}
        {' · '}<span className="places-add">+{stats.additions}</span>{' '}<span className="places-del">−{stats.deletions}</span>
      </p>
    ) : null}
    {places.map(place => <PlaceSection key={place.id} threadId={threadId} workspaceId={workspaceId} place={place} groups={groups[place.id]}
      collisions={collisions} onSend={onSend} lineComments={lineComments} reread={async () => { await readDiff(place.id) }} />)}
    {cappedLine}
  </div>
}

function PlaceSection(props: {
  threadId: string; workspaceId?: string; place: ThreadPlace; groups: Loaded | undefined; collisions: Record<string, string[]>
  onSend?: PlacesSend; lineComments: (place: ThreadPlace, group: ReviewGroup, diff: GitDiff) => LineCommentOps; reread: () => Promise<void>
}): ReactElement {
  const { threadId, workspaceId, place, groups, collisions, onSend, lineComments, reread } = props
  const { t } = useTranslation('thread')
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [busy, setBusy] = useState(false)
  const label = t(`places.kind.${place.kind}`)
  const undo: Undo = async input => {
    const api = placesBridge()
    if (!api?.placeUndo) return
    try {
      const result = await api.placeUndo(threadId, place.id, input)
      if (result.ok) {
        const token = result.restoreToken
        toast({
          title: t('places.undone'), intent: 'success',
          action: { label: i18n.t('ui.undo'), run: () => { void api.placeRestore?.(threadId, token).then(() => reread()).catch(() => undefined) } }
        })
      } else {
        toast({ title: result.refusal.code === 'thread.place.stale' ? t('places.stale') : t('places.undoFailed'), intent: 'warning' })
      }
    } catch {
      toast({ title: t('places.undoFailed'), intent: 'danger' })
    }
    await reread()
  }
  const discard = async (): Promise<void> => {
    const api = placesBridge()
    if (!api?.placeDiscard) return
    setBusy(true)
    try {
      const result = await api.placeDiscard(threadId, place.id, { confirmed: true })
      toast(result.ok ? { title: t('places.discarded'), intent: 'success' } : { title: t('places.undoFailed'), intent: 'danger' })
    } catch {
      toast({ title: t('places.undoFailed'), intent: 'danger' })
    } finally {
      setBusy(false)
      setConfirmDiscard(false)
    }
    await reread()
  }
  const branch = place.current?.branch ?? place.base?.branch ?? null
  const actions = (group: ReviewGroup, diff: GitDiff): HunkActions => ({ openAt: (path, line) => openInEditor(threadId, workspaceId, place.path, path, line), comment: onSend, lineComments: lineComments(place, group, diff) })
  const read = groups !== undefined && groups !== 'failed' ? groups : null
  const git = read?.kind === 'git' ? read : null

  return <section className="place-section" aria-label={label} aria-busy={groups === undefined || undefined}>
    <header className="place-head">
      <h3 className="place-title">{label}</h3>
      {branch && place.kind !== 'outside' ? <code className="place-branch">{branch}</code> : null}
      {git ? <Button size="sm" variant="ghost" onClick={() => setConfirmDiscard(true)}>{t('places.discard')}</Button> : null}
      {place.kind === 'outside'
        ? <Button size="sm" variant="ghost" onClick={() => openFolder(place.path)}>{t('places.openFolder')}</Button>
        : null}
    </header>
    <p className="place-sub">{place.kind === 'outside'
      ? t('places.outsideNote')
      : <><code className="place-path" title={place.path}>{middlePath(place.path)}</code>{' · '}{t('places.base', { commit: shortCommit(place.base?.commit) })}</>}</p>
    {showsDriftCard(place) ? <PlaceDriftCard threadId={threadId} place={place} /> : null}
    {groups === undefined ? <Skeleton lines={2} decorative /> : null}
    {groups === 'failed' ? <p className="places-note">{t('places.failed')}</p> : null}
    {read?.kind === 'written' ? <WrittenList files={read.written} collisions={collisions} /> : null}
    {git && git.branchSwitch
      ? <>
        <section className="place-group">
          <h4 className="place-group-title">{t('places.groups.task')}</h4>
          <DiffList files={git.task.files} undo={undo} actions={actions('task', git.task)} collisions={collisions} />
        </section>
        <section className="place-group">
          <h4 className="place-group-title">{t('places.groups.branchSwitch')}</h4>
          <DiffList files={git.branchSwitch.files} actions={actions('branchSwitch', git.branchSwitch)} collisions={collisions} />
        </section>
      </>
      : null}
    {git && !git.branchSwitch ? <DiffList files={git.task.files} undo={undo} actions={actions('task', git.task)} collisions={collisions} /> : null}
    {confirmDiscard
      ? <ConfirmDialog title={t('places.discardTitle', { place: label })} description={t('places.discardText', { path: place.path })}
        confirmLabel={t('places.discardConfirm')} danger busy={busy}
        onConfirm={() => void discard()} onCancel={() => setConfirmDiscard(false)} />
      : null}
  </section>
}

/** CR-F4-D6: a file another conversation also edits carries the collision mark in its row. */
function CollisionMark({ titles }: { titles?: string[] }): ReactElement | null {
  const { t } = useTranslation('thread')
  if (!titles?.length) return null
  return <Badge intent="warning" data-tone="warning">{t('collision.alsoEditedBy', { title: titles.join(', '), interpolation: { escapeValue: false } })}</Badge>
}

function DiffList(props: { files: DiffFile[]; undo?: Undo; actions: HunkActions; collisions: Record<string, string[]> }): ReactElement {
  const { files, undo, actions, collisions } = props
  const { t } = useTranslation('thread')
  const windowed = useMemo(() => {
    let rows = 0
    for (const file of files) for (const hunk of file.hunks ?? []) {
      rows += hunk.lines.length
      if (rows > 400) return true
    }
    return false
  }, [files])
  if (files.length === 0) return <p className="places-note">{t('places.noFiles')}</p>
  return <ul className="place-files">
    {files.map(file => <li key={file.path} className="place-file">
      <div className="place-file-head">
        <code className="place-file-path">{file.path}</code>
        <span className="place-file-counts">+{file.additions} −{file.deletions}</span>
        <CollisionMark titles={collisions[file.path]} />
        {undo
          ? <Button size="sm" variant="ghost" onClick={() => void undo({ path: file.path, seenMtime: file.mtime ?? 0 })}>{t('places.undoFile')}</Button>
          : null}
      </div>
      {(file.hunks ?? []).map(hunk => <HunkView windowed={windowed} key={hunk.header} path={file.path} hunk={hunk} actions={actions}
        undo={undo ? () => void undo({ path: file.path, hunk: hunk.header, seenMtime: file.mtime ?? 0 }) : undefined} />)}
    </li>)}
  </ul>
}

function HunkView(props: { windowed: boolean; path: string; hunk: DiffHunk; undo?: () => void; actions: HunkActions }): ReactElement {
  const { path, hunk, undo, actions } = props
  const { t } = useTranslation('thread')
  const { t: tc } = useTranslation('code')
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [activeLine, setActiveLine] = useState<{ anchor: string; entry: LineEntry; moving?: DiffComment } | null>(null)
  const [lineDraft, setLineDraft] = useState('')
  const line = hunkLine(hunk.header)
  const openLabel = t('places.openAt', { line })
  const entries = useMemo(() => hunkLineEntries(hunk), [hunk])
  const commentsByAnchor = useMemo(() => {
    const map = new Map<string, DiffComment[]>()
    for (const item of actions.lineComments.comments) {
      if (item.filePath !== path) continue
      const key = commentAnchor(item.filePath, item.side, item.lineNo)
      const list = map.get(key)
      if (list) list.push(item)
      else map.set(key, [item])
    }
    return map
  }, [actions.lineComments.comments, path])
  const send = (): void => {
    const body = text.trim()
    if (!body || !actions.comment) return
    void actions.comment(`${t('places.commentPrompt', { path, hunk: hunk.header, interpolation: { escapeValue: false } })}\n${body}`)
    setText('')
    setOpen(false)
  }
  const saveLineComment = (): void => {
    const body = lineDraft.trim()
    if (!activeLine || !body) return
    if (activeLine.moving && activeLine.moving !== actions.lineComments.relocate) return
    actions.lineComments.onAdd(path, activeLine.entry, body)
    if (activeLine.moving) actions.lineComments.finishMove(activeLine.moving.id)
    setLineDraft('')
    setActiveLine(null)
  }
  return <div className="place-hunk">
    <div className="place-file-head">
      <code className="place-hunk-header">{hunk.header}</code>
      <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(value => !value)}>{t('places.comment')}</Button>
      <Button size="sm" variant="ghost" square aria-label={openLabel} title={openLabel} icon={<FileText size={14} aria-hidden="true" />}
        onClick={() => actions.openAt(path, line)} />
      {undo ? <Button size="sm" variant="ghost" onClick={undo}>{t('places.undoHunk')}</Button> : null}
    </div>
    <div className="place-hunk-lines">
      <PlaceDiffRows rows={entries} windowed={props.windowed}>{(entry, index) => {
        const anchor = commentAnchor(path, entry.side, entry.lineNo)
        // A sent comment stays while its line still reads as it did when commented (OXE-129 / OXE-150).
        const visibleComments = (commentsByAnchor.get(anchor) ?? []).filter(
          (item) => item.sentAt == null || item.lineContent === entry.content
        )
        const editing = activeLine?.anchor === anchor && activeLine.entry.content === entry.content && (!activeLine.moving || activeLine.moving === actions.lineComments.relocate)
        const commentBtnLabel = tc('changes.comments.inputLabel', { line: entry.lineNo })
        return <div key={`${entry.side}:${entry.lineNo}:${index}`} className="place-hunk-row">
          <div className="place-hunk-line" data-line-type={entry.type}>
            <IconButton
              size="sm"
              variant="ghost"
              className="place-line-comment-trigger"
              label={commentBtnLabel}
              title={commentBtnLabel}
              data-testid="places-line-comment-btn"
              data-line-no={entry.lineNo}
              data-side={entry.side}
              icon={<MessageSquarePlus size={12} aria-hidden="true" />}
              onClick={() => {
                setActiveLine({ anchor, entry, moving: actions.lineComments.relocate })
                setLineDraft(actions.lineComments.relocate?.body ?? '')
              }}
            />
            <span className="place-hunk-lineno" aria-hidden="true">{entry.lineNo}</span>
            <code className="place-hunk-code">{entry.content}</code>
          </div>
          {visibleComments.map((item) => (
            <div key={item.id} className="place-line-comment-card" data-testid="places-line-comment" data-sent={item.sentAt != null ? 'true' : 'false'}>
              <p className="place-line-comment-body">{item.body}</p>
              <div className="place-line-comment-footer">
                {item.sentAt != null ? (
                  <Badge intent="success" data-testid="places-comment-sent">
                    {tc('changes.comments.sentAt', { time: clockTime(item.sentAt) })}
                  </Badge>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={tc('changes.comments.removeLabel', { line: item.lineNo })}
                  onClick={() => actions.lineComments.onRemove(item.id)}
                >
                  {tc('changes.comments.remove')}
                </Button>
              </div>
            </div>
          ))}
          {editing ? (
            <div className="place-line-composer" data-testid="places-line-composer">
              <TextArea
                label={commentBtnLabel}
                placeholder={tc('changes.comments.placeholder', { line: entry.lineNo })}
                rows={2}
                value={lineDraft}
                onChange={(event) => setLineDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') { event.preventDefault(); setActiveLine(null); setLineDraft('') }
                  else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); saveLineComment() }
                }}
              />
              <div className="place-comment-actions">
                <Button size="sm" variant="ghost" onClick={() => { setActiveLine(null); setLineDraft('') }}>{tc('changes.comments.cancel')}</Button>
                <Button size="sm" variant="primary" disabled={!lineDraft.trim()} onClick={saveLineComment}>{tc('changes.comments.add')}</Button>
              </div>
            </div>
          ) : null}
        </div>
      }}</PlaceDiffRows>
    </div>
    {open
      ? <div className="place-comment">
        <TextArea label={t('places.commentLabel', { path, hunk: hunk.header })} rows={3} value={text} onChange={event => setText(event.target.value)} />
        <div className="place-comment-actions">
          <Button size="sm" variant="primary" disabled={!text.trim() || !actions.comment} onClick={send}>{t('places.commentSend')}</Button>
        </div>
      </div>
      : null}
  </div>
}

function WrittenList(props: { files: ThreadPlaceWrite[]; collisions: Record<string, string[]> }): ReactElement {
  const { t } = useTranslation('thread')
  if (props.files.length === 0) return <p className="places-note">{t('places.noFiles')}</p>
  return <ul className="place-files">
    {props.files.map(file => <li key={file.path} className="place-file">
      <div className="place-file-head">
        <code className="place-file-path">{file.path}</code>
        {file.additions !== undefined || file.deletions !== undefined
          ? <span className="place-file-counts">+{file.additions ?? 0} −{file.deletions ?? 0}</span>
          : null}
        <CollisionMark titles={props.collisions[file.path]} />
      </div>
    </li>)}
  </ul>
}
