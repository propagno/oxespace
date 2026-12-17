import { FileCode2, SquareArrowOutUpRight, ChevronDown, ChevronRight } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, ErrorState, IconButton, LoadingState } from '../../ui'
import { parseThreadPatch } from '../../../shared/threadPatch'
import type { GitDiffLine } from '../../../shared/types/git'
import type { ThreadArtifact, ThreadFileHunk, ThreadTurnFileStatus } from '../../../shared/types/thread'
import { ThreadPatch } from './ThreadPatch'
import type { ThreadEvent } from '../../../shared/types/thread'
import { changeSummary, threadChanges, turnChanges, type ThreadChangeEntry } from './threadChanges'
import { ThreadHunkReview } from './ThreadHunkReview'
import { humanizeError } from '../../utils/humanizeError'
import { relativeTurnPath } from '../../../shared/threadFilePath'
import { usePathMenu, WithPathMenu } from '../PathMenu/usePathMenu'
import { conversationPathMenu } from '../PathMenu/conversationPathMenu'

/** A changed file's path relative to its checkout, with the checkout named when it is not the conversation's root. */
export function TurnPath({ path, roots }: { path: string; roots: Array<string | null | undefined> }) {
  const { label, checkout } = relativeTurnPath(path, roots)
  return <>{checkout && <span className="thread-file-checkout">{checkout}</span>}<span className="thread-file-path">{label}</span></>
}

/** `root` is the conversation's own checkout; `roots` are others it worked in, such as a worktree. */
export function ThreadFileActivity({ event, root, roots = [], threadId, workspaceId, onOpen }: { event: Extract<ThreadEvent, { type: 'tool' }>; root: string; roots?: Array<string | null | undefined>; threadId: string; workspaceId?: string; onOpen(entry: ThreadChangeEntry): void }) {
  const entries = threadChanges([event])
  const { shown, controls } = useFilePreview(entries, 50)
  return <div className="thread-file-activity">
    {shown.map(entry => <FileActivityRow key={entry.key} entry={entry} root={root} roots={roots} threadId={threadId} workspaceId={workspaceId} onOpen={onOpen} />)}
    {controls}
    {event.state === 'failed' && event.output && <ErrorState compact title={event.output} />}
  </div>
}

/** Review the recorded change in place. Opening the current file is a separate action. */
function FileActivityRow({ entry, root, roots, threadId, workspaceId, onOpen }: { entry: ThreadChangeEntry; root: string; roots: Array<string | null | undefined>; threadId: string; workspaceId?: string; onOpen(entry: ThreadChangeEntry): void }) {
  const { t } = useTranslation('thread')
  const [expanded, setExpanded] = useState(false)
  const verb = (file: ThreadChangeEntry['file']): string => file.state === 'cancelled' ? t('presentation.cancelled') : t(`files.verb.${file.state === 'failed' || file.state === 'running' || file.state === 'unknown' ? file.state
    : file.source === 'tool-input' ? 'toolInput' : file.source === 'working-tree-observation' ? 'observed' : file.kind === 'add' || file.kind === 'delete' || file.kind === 'rename' ? file.kind : 'update'}`)
  const target = conversationPathMenu(entry.file.path, workspaceId, root, roots)
  const { menu, onContextMenu } = usePathMenu(target?.request ?? null, { openInOxespace: target?.copyOnly ? undefined : () => onOpen(entry), copyOnly: target?.copyOnly })
  const { artifactId, path } = entry.file
  const label = relativeTurnPath(path, [root, ...roots]).label
  const toggle = () => setExpanded(value => !value)
  return <div>
    <div className="thread-file-operation">
      <Button variant="ghost" size="sm" className="thread-file-entry" onContextMenu={onContextMenu}
        onClick={artifactId ? toggle : () => onOpen(entry)} title={path}
        aria-expanded={artifactId ? expanded : undefined}>
        <FileCode2 size={14} aria-hidden="true" /><span className="thread-file-verb">{verb(entry.file)}</span>
        <TurnPath path={path} roots={[root, ...roots]} /><FileStats file={entry.file} />
      </Button>
      {menu}
      {artifactId && <IconButton size="sm" className="thread-file-expand" label={t('files.expand', { path: label })}
        aria-expanded={expanded} icon={<ChevronRight size={12} aria-hidden="true" />} onClick={toggle} />}
      {expanded && artifactId && target && !target.copyOnly && entry.file.kind !== 'delete' &&
        <IconButton size="sm" className="thread-file-open" label={t('markdown.openInEditor') + ' · ' + label}
          icon={<SquareArrowOutUpRight size={13} aria-hidden="true" />} onClick={() => onOpen(entry)} />}
    </div>
    {expanded && artifactId && <ThreadInlineEvidence threadId={threadId} artifactId={artifactId} />}
  </div>
}

export function ThreadInlineEvidence({ threadId, artifactId, onComment }: { threadId: string; artifactId: string; onComment?(line: GitDiffLine, body: string): void }) {
  const [revision, setRevision] = useState(0)
  return <FileEvidence key={JSON.stringify([threadId, artifactId, revision])} threadId={threadId} artifactId={artifactId}
    onComment={onComment} onRetry={() => setRevision(value => value + 1)} />
}

function FileEvidence({ threadId, artifactId, onComment, onRetry }: {
  threadId: string; artifactId: string; onComment?(line: GitDiffLine, body: string): void; onRetry(): void
}) {
  const { t } = useTranslation('thread')
  const [artifact, setArtifact] = useState<ThreadArtifact | null>(null)
  const [failed, setFailed] = useState(false)
  const api = window.oxe?.thread
  const error = !api?.artifact ? t('files.restartDiff') : failed ? t('files.diffFailed') : ''
  useEffect(() => {
    if (!api?.artifact) return
    let active = true
    void api.artifact(threadId, artifactId).then(value => { if (active) setArtifact(value) }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [threadId, artifactId, api])
  const parsed = artifact && artifact.source !== 'tool-input' ? parseThreadPatch(artifact.content) : null
  return <div className="thread-inline-evidence">{error ? <ErrorState compact title={error} onRetry={onRetry} retryLabel={t('files.retry')} /> : !artifact ? <LoadingState label={t('files.loadingEvidence')} /> : <>{artifact.truncated && <p>{t('files.incomplete')}</p>}{artifact.source === 'tool-input' && <p>{t('files.toolInput')}</p>}{artifact.source === 'working-tree-observation' && <p>{t('files.observation')}</p>}{parsed?.hunks.length ? <ThreadPatch hunks={parsed.hunks} onComment={onComment} /> : <pre>{artifact.content}</pre>}</>}</div>
}
export function FileStats({ file }: { file: ThreadChangeEntry['file'] }) {
  return file.additions !== undefined && file.deletions !== undefined && !file.truncated ? <span className="thread-file-stats"><span>+{file.additions}</span><span>−{file.deletions}</span></span> : null
}
const CHANGE_PREVIEW_FILES = 3

function useFilePreview(entries: ThreadChangeEntry[], initial: number) {
  const { t } = useTranslation('thread')
  const [limit, setLimit] = useState(initial)
  const more = Math.min(50, entries.length - limit)
  const controls = entries.length > initial && <Button variant="ghost" size="sm" className="thread-change-more"
    aria-expanded={limit > initial} onClick={() => setLimit(more > 0 ? limit + more : initial)}>
    {more > 0 ? t('files.showMore', { count: more }) : t('files.showLess')}
    <span>{Math.min(limit, entries.length)} / {entries.length}</span><ChevronDown size={14} aria-hidden="true" />
  </Button>
  return { shown: entries.slice(0, limit), controls }
}
/** Waits before asking again for a turn's file states that came back empty. */
const STATE_RETRY_MS = [800, 2000, 5000]

// Matches an event's path to a checkpoint path, which is relative to the checkout the turn changed.
const relativeKey = (path: string, roots: Array<string | null | undefined>): string => {
  const label = relativeTurnPath(path, roots).label
  return roots.some(root => root && /^[a-z]:[\\/]/i.test(root)) ? label.toLowerCase() : label
}

export function ThreadTurnChanges({ events, root, roots = [], workspaceId, onOpen, onViewChanges, onUndo, loadFileStates, onUndoFile, loadHunks, onUndoHunk, onComment, openFirst = false }: { openFirst?: boolean; events: ThreadEvent[]; root: string; roots?: Array<string | null | undefined>; workspaceId?: string; onOpen(entry: ThreadChangeEntry): void; onViewChanges?(): void; onUndo?(): Promise<void>; loadFileStates?(): Promise<ThreadTurnFileStatus[]>; onUndoFile?(path: string): Promise<void>; loadHunks?(path: string): Promise<ThreadFileHunk[]>; onUndoHunk?(path: string, hunkId: string): Promise<void>; onComment?(text: string): void }) {
  const { t } = useTranslation('thread')
  const [expanded, setExpanded] = useState(Boolean(openFirst))
  const [undo, setUndo] = useState<'idle' | 'confirm' | 'working'>('idle')
  const [undoError, setUndoError] = useState('')
  // Per-file standing of this turn's checkpoint, keyed by repository-relative path.
  const [fileStates, setFileStates] = useState<Record<string, ThreadTurnFileStatus>>({})
  const [undoingFile, setUndoingFile] = useState<string | null>(null)
  const [reviewing, setReviewing] = useState<string | null>(null)
  // The checkouts the checkpoints were taken in, so a file edited in a worktree still finds its state.
  const [checkoutRoots, setCheckoutRoots] = useState<string[]>([])
  const allRoots = [root, ...roots, ...checkoutRoots]
  const refreshStates = (): void => {
    if (!loadFileStates) return
    void loadFileStates().then(states => {
      const found = [...new Set(states.flatMap(state => state.root ? [state.root] : []))]
      setCheckoutRoots(found)
      setFileStates(Object.fromEntries(states.map(state => [relativeKey(state.path, [root, ...found]), state])))
    }, () => setFileStates({}))
  }
  const entries = useMemo(() => turnChanges(events), [events])
  const hasEntries = entries.length > 0
  // Loaded once when the turn has file entries (and after each undo); the loader is an inline closure, so it is not a dependency.
  // Skip completely for chat-only turns (no entries) so empty turns never fire wasted `thread:turn-files` IPCs or 3× retry storms.
  // A turn that just ended has its checkpoint finalized a moment later; until then there are no states, and the card
  // had no per-file actions for the rest of its life. An empty answer is asked again, a few times, then left alone.
  useEffect(() => {
    if (!loadFileStates || !hasEntries) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = (attempt: number): void => {
      void loadFileStates().then(states => {
        if (!active) return
        const found = [...new Set(states.flatMap(state => state.root ? [state.root] : []))]
        setCheckoutRoots(found)
        setFileStates(Object.fromEntries(states.map(state => [relativeKey(state.path, [root, ...found]), state])))
        if (!states.length && attempt < STATE_RETRY_MS.length) timer = setTimeout(() => load(attempt + 1), STATE_RETRY_MS[attempt])
      }, () => { if (active) setFileStates({}) })
    }
    load(0)
    return () => { active = false; if (timer) clearTimeout(timer) }
  }, [hasEntries]) // eslint-disable-line react-hooks/exhaustive-deps
  // The latest turn shows the change where it is told: the first file still pending opens its first block by itself.
  // Only once, only when its blocks really load, and never over a review the person opened.
  const autoOpened = useRef(false)
  const [openedByItself, setOpenedByItself] = useState<string | null>(null)
  useEffect(() => {
    if (!expanded || !openFirst || autoOpened.current || !loadHunks || !onUndoHunk) return
    const first = [...new Map(entries.map(entry => [entry.file.path, entry])).values()].slice(0, CHANGE_PREVIEW_FILES)
      .map(entry => fileStates[relativeKey(entry.file.path, [root, ...roots, ...checkoutRoots])]).find(status => status?.state === 'pending')
    if (!first) return
    autoOpened.current = true
    let active = true
    void loadHunks(first.path).then(hunks => {
      if (!active || !hunks.length) return
      setOpenedByItself(first.path)
      setReviewing(current => current ?? first.path)
    }, () => undefined)
    return () => { active = false }
  }, [openFirst, fileStates]) // eslint-disable-line react-hooks/exhaustive-deps
  const summary = changeSummary(entries)
  const files = [...new Map(entries.map(entry => [entry.file.path, entry])).values()]
  const { shown, controls } = useFilePreview(files, CHANGE_PREVIEW_FILES)
  if (!entries.length) return events.some(event => event.type === 'turn-diff') ? <p className="thread-turn-timing">{t('files.noRemaining')}</p> : null
  // What this turn changed, from its checkpoint, when every file has it. The events count each file against the
  // last commit: after two turns on one file the second card read both turns' lines.
  const own = (entry: ThreadChangeEntry): { additions: number; deletions: number } | undefined => {
    const status = fileStates[relativeKey(entry.file.path, allRoots)]
    return status?.additions !== undefined && status.deletions !== undefined ? { additions: status.additions, deletions: status.deletions } : undefined
  }
  const owned = files.map(own)
  const turnTotal = owned.every(Boolean) ? { additions: owned.reduce((sum, value) => sum + value!.additions, 0), deletions: owned.reduce((sum, value) => sum + value!.deletions, 0) } : undefined
  const totals = turnTotal ?? (summary.exact ? { additions: summary.additions, deletions: summary.deletions } : undefined)
  return <section className="thread-change-summary" data-ui="turn-changes" aria-label={t('files.label')}>
    <header>
      <Button variant="ghost" size="sm" className="thread-change-toggle" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        <ChevronRight size={13} aria-hidden="true" className="thread-change-chevron" />
        <FileCode2 size={14} aria-hidden="true" />
        <span>{t('dockChanges.turnScope')} · </span><strong>{t('dockChanges.files', { count: summary.files })}</strong>
        {totals ? <span className="thread-file-stats"> (+{totals.additions} −{totals.deletions})</span> : <small>{t('files.operations', { count: summary.operations })}</small>}
      </Button>
      {totals && <span className="thread-sr-only" aria-hidden="true">+{totals.additions}−{totals.deletions}</span>}
      <span className="thread-change-actions">
        {onUndo && (undo === 'idle'
          ? <Button variant="ghost" size="sm" className="thread-change-view" onClick={() => { setUndoError(''); setUndo('confirm') }}>{t('files.undoTurn')}</Button>
          : <span className="thread-change-confirm" role="group" aria-label={t('files.undoGroup')}>
            <Button variant="danger" size="sm" className="thread-change-view is-danger" disabled={undo === 'working'} onClick={() => {
              setUndo('working')
              void onUndo().then(() => setUndo('idle'), cause => { setUndoError(humanizeError(cause, t('files.undoFailed'))); setUndo('idle') })
            }}>{undo === 'working' ? t('files.undoing') : t('files.confirmUndo')}</Button>
            <Button variant="ghost" size="sm" className="thread-change-view" disabled={undo === 'working'} onClick={() => setUndo('idle')}>{t('common.cancel')}</Button>
          </span>)}
        <Button variant="ghost" size="sm" className="thread-change-view" onClick={() => onViewChanges ? onViewChanges() : onOpen(files[0])}>{t('files.view')}</Button>
      </span>
    </header>
    {undoError && <ErrorState compact title={undoError} />}
    {expanded && <>
      <div>{shown.map(entry => {
        const status = fileStates[relativeKey(entry.file.path, allRoots)]
        const label = relativeTurnPath(entry.file.path, allRoots).label
        return <div key={entry.key} className="thread-change-file">
          {/* F33: the path menu on a changed file of the conversation's project. */}
          <WithPathMenu {...(() => { const target = conversationPathMenu(entry.file.path, workspaceId, root, allRoots); return { request: target?.request ?? null, copyOnly: target?.copyOnly } })()} openInOxespace={() => onOpen(entry)}
            render={onContextMenu => <Button variant="ghost" size="sm" onClick={() => onOpen(entry)} onContextMenu={onContextMenu} title={entry.file.path}><span className="thread-change-file-name"><TurnPath path={entry.file.path} roots={allRoots} /></span>{own(entry) ? <FileStats file={{ ...entry.file, ...own(entry), truncated: false }} /> : entries.filter(value => value.file.path === entry.file.path).length === 1 && <FileStats file={entry.file} />}</Button>} />
          {status?.state === 'reverted' && <span className="thread-change-file-state">{t('files.reverted')}</span>}
          {status?.state === 'modified' && <span className="thread-change-file-state" title={t('files.editedLaterTitle')}>{t('files.editedLater')}</span>}
          {status?.state === 'pending' && onUndoFile && <Button variant="secondary" size="sm" className="thread-change-view" disabled={undoingFile !== null || undo === 'working'} aria-label={t('files.undoFileLabel', { path: label })} onClick={() => {
            setUndoError(''); setUndoingFile(status.path)
            void onUndoFile(status.path).then(refreshStates, cause => setUndoError(humanizeError(cause, t('files.undoFileFailed')))).finally(() => setUndoingFile(null))
          }}>{undoingFile === status.path ? t('files.undoing') : t('files.undoFile')}</Button>}
          {status?.state === 'pending' && loadHunks && onUndoHunk && <Button variant="secondary" size="sm" className="thread-change-view" aria-expanded={reviewing === status.path} aria-label={t('files.reviewLabel', { path: label })} onClick={() => { setOpenedByItself(null); setReviewing(reviewing === status.path ? null : status.path) }}>{reviewing === status.path ? t('files.closeReview') : t('files.review')}</Button>}
          {reviewing === status?.path && loadHunks && onUndoHunk && <ThreadHunkReview key={`${status.path}:${openedByItself === status.path}`} firstOnly={openedByItself === status.path} path={status.path} disabled={undoingFile !== null || undo === 'working'} loadHunks={() => loadHunks(status.path)}
            onUndoHunk={async hunkId => { await onUndoHunk(status.path, hunkId); refreshStates() }} onComment={text => onComment?.(text)} />}
        </div>
      })}</div>
      {controls}
    </>}
  </section>
}
