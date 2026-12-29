import { Check, ChevronDown, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, ConfirmDialog, ErrorState, IconButton, Spinner } from '../../ui'
import type { ThreadSnapshot, ThreadTurnFileStatus } from '../../../shared/types/thread'
import { useThreadWorkbenchStore } from '../../store/thread-workbench.store'
import { humanizeError } from '../../utils/humanizeError'
import { changePathKey, threadEventFileDeltas, threadWorkingRoot } from './threadChanges'

/** One file a turn changed that is still as the turn left it: not undone, not edited since, not kept. */
export interface PendingChange { turnId: string; path: string; root?: string; additions?: number; deletions?: number }

export interface PendingChangesReconcileOptions {
  /** Real git diff totals per normalized path (reconciles multi-turn edits against HEAD). */
  gitDiff?: ReadonlyMap<string, { additions: number; deletions: number }>
  /** Per-file cumulative event totals and turn counts (preserves multi-turn files when an older checkpoint is marked `modified`). */
  eventDeltas?: ReadonlyMap<string, { path: string; additions?: number; deletions?: number; turns: number }>
  /** Roots for normalizing Windows/POSIX paths. */
  roots?: readonly (string | undefined)[]
}

/** How many of the latest turns are checked; older turns are reviewed in place. */
const TURNS_CHECKED = 20

const keptKey = (threadId: string): string => `oxe.thread.kept:${threadId}`
const changeKey = (change: PendingChange): string => `${change.turnId}|${change.path}`

/** Files kept ("reviewed") in this conversation. Stored per viewer; storage can be missing, so failures mean none. */
function readKept(threadId: string): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(keptKey(threadId)) ?? '[]') as string[]) } catch { return new Set() }
}

function writeKept(threadId: string, kept: Set<string>): void {
  try { localStorage.setItem(keptKey(threadId), JSON.stringify([...kept].slice(-2000))) } catch { /* private mode */ }
}

/**
 * Collects the changes still pending review across the latest finished turns: newest turn first, deduplicated
 * to one entry per normalized file path, minus what the person kept. When a file was edited across multiple
 * turns, consolidates its +/− lines from git diff (when available) or accumulated turn deltas so earlier
 * turns' additions are never lost and re-edited files never vanish while a later turn's checkpoint settles.
 */
export function pendingChanges(
  results: Array<{ turnId: string; files: Array<{ path: string; root?: string; state: string; additions?: number; deletions?: number }> }>,
  kept: ReadonlySet<string>,
  options: PendingChangesReconcileOptions = {}
): PendingChange[] {
  const { gitDiff, eventDeltas, roots } = options
  // Checkpoint paths are relative to their own checkout. Older checkpoints omit the root.
  const checkout = (root?: string) => changePathKey((root ?? roots?.[0] ?? '').replace(/[\\/]+$/, ''))
  const fileKey = (file: { root?: string; path: string }) =>
    JSON.stringify([checkout(file.root), changePathKey(file.path, file.root || roots)])
  // Count how many turns in `results` touched each file and sum any reported per-turn deltas.
  const turnStats = new Map<string, { turns: number; additions: number; deletions: number; hasStats: boolean }>()
  for (const { files } of results) {
    const seenInTurn = new Set<string>()
    for (const file of files) {
      const key = fileKey(file)
      if (seenInTurn.has(key)) continue
      seenInTurn.add(key)
      const current = turnStats.get(key) ?? { turns: 0, additions: 0, deletions: 0, hasStats: false }
      current.turns += 1
      if (file.additions !== undefined || file.deletions !== undefined) {
        current.additions += file.additions ?? 0
        current.deletions += file.deletions ?? 0
        current.hasStats = true
      }
      turnStats.set(key, current)
    }
  }

  const out: PendingChange[] = []
  const seen = new Set<string>()
  const reversed = [...results].reverse()
  for (const { turnId, files } of reversed) {
    for (const file of files) {
      const key = fileKey(file)
      if (seen.has(key)) continue
      const pathKey = changePathKey(file.path, file.root || roots)
      const eventInfo = eventDeltas?.get(pathKey)
      const stats = turnStats.get(key)
      // A file marked `modified` in an older turn because a later turn of this conversation also edited it
      // stays visible even if the later turn's checkpoint is absent or still settling.
      const reeditedInLaterTurn = file.state === 'modified' && (eventInfo?.turns ?? 0) > 1
      if (file.state !== 'pending' && !reeditedInLaterTurn) continue
      seen.add(key)
      if (kept.has(`${turnId}|${file.path}`)) continue

      const multiTurn = (stats?.turns ?? 0) > 1 || (eventInfo?.turns ?? 0) > 1
      const gitEntry = checkout(file.root) === checkout() ? gitDiff?.get(pathKey) : undefined
      let additions = file.additions
      let deletions = file.deletions
      if (gitEntry && (multiTurn || (additions === undefined && deletions === undefined))) {
        additions = gitEntry.additions
        deletions = gitEntry.deletions
      } else if (multiTurn) {
        if (eventInfo && (eventInfo.additions !== undefined || eventInfo.deletions !== undefined)) {
          additions = eventInfo.additions
          deletions = eventInfo.deletions
        } else if (stats?.hasStats) {
          additions = stats.additions
          deletions = stats.deletions
        }
      }
      out.push({
        turnId,
        path: file.path,
        ...(file.root ? { root: file.root } : {}),
        ...(additions !== undefined ? { additions } : {}),
        ...(deletions !== undefined ? { deletions } : {})
      })
    }
  }
  return out
}

interface LoadedTurnStates {
  key: string
  results: Array<{ turnId: string; files: ThreadTurnFileStatus[] }>
  gitSummaryFiles: Array<{ path: string; additions: number; deletions: number }>
}

/**
 * Every file the agent changed that has not been reviewed yet, above the composer, across turns — as the
 * changed-files list above VS Code's chat input. Keep marks a file reviewed; Undo restores it from that
 * turn's checkpoint, which refuses when the file changed afterwards.
 */
const summaries = new Map<string, Promise<LoadedTurnStates['gitSummaryFiles']>>()

function summaryFor(workspaceId: string, rootPath: string) {
  const key = JSON.stringify([workspaceId, rootPath])
  const pending = summaries.get(key)
  if (pending) return pending
  const request = window.oxe.git.getDiffSummary({ workspaceId, rootPath, base: 'HEAD', includeUncommitted: true })
    .then(summary => summary.files, () => []).finally(() => summaries.delete(key))
  summaries.set(key, request)
  return request
}

export function ThreadDockChanges({ snapshot, running, onViewChanges }: { snapshot: ThreadSnapshot; running: boolean; onViewChanges?(path?: string): void }) {
  const { t } = useTranslation('thread')
  const api = window.oxe?.thread
  const threadId = snapshot.thread.id
  const workspaceId = snapshot.thread.workspaceId
  const workingRoot = threadWorkingRoot(snapshot.thread)
  const threadRootPath = snapshot.thread.rootPath
  const [turnStates, setTurnStates] = useState<LoadedTurnStates | null>(null)
  const [keptMap, setKeptMap] = useState<{ threadId: string; keys: Set<string> } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [confirmUndoAll, setConfirmUndoAll] = useState(false)
  const listId = useId()
  const roots = useMemo(() => [workingRoot, threadRootPath], [workingRoot, threadRootPath])
  // The dock stays mounted to preserve review state but is hidden during streaming.
  const eventDeltas = useMemo(() => running ? undefined : threadEventFileDeltas(snapshot.events ?? [], roots), [running, snapshot.events, roots])
  const finished = (snapshot.turns ?? []).filter(turn => turn.status !== 'running').slice(-TURNS_CHECKED).map(turn => turn.id)
  const finishedKey = finished.join('|')
  const stateKey = `${threadId}::${finishedKey}`

  const loadSeqRef = useRef(0)
  const load = useCallback(async (): Promise<void> => {
    if ((!api?.turnsFiles && !api?.turnFiles) || running) return
    const seq = ++loadSeqRef.current
    const turnIds = finishedKey ? finishedKey.split('|') : []
    if (!turnIds.length) {
      setTurnStates({ key: stateKey, results: [], gitSummaryFiles: [] })
      return
    }
    const loadSingleTurns = (): Promise<Array<{ turnId: string; files: ThreadTurnFileStatus[] }>> =>
      api.turnFiles
        ? Promise.all(turnIds.map(turnId => api.turnFiles!(threadId, turnId).then(files => ({ turnId, files: Array.isArray(files) ? files : [] }), () => ({ turnId, files: [] }))))
        : Promise.resolve(turnIds.map(turnId => ({ turnId, files: [] })))
    const turnFilesPromise: Promise<Array<{ turnId: string; files: ThreadTurnFileStatus[] }>> = api.turnsFiles
      ? api.turnsFiles(threadId, turnIds).then(
        byTurn => byTurn && typeof byTurn === 'object'
          ? turnIds.map(turnId => ({ turnId, files: Array.isArray(byTurn[turnId]) ? byTurn[turnId] : [] }))
          : loadSingleTurns(),
        () => loadSingleTurns()
      )
      : loadSingleTurns()
    const results = await turnFilesPromise
    if (seq !== loadSeqRef.current) return
    setTurnStates({ key: stateKey, results, gitSummaryFiles: [] })
  }, [api, running, finishedKey, stateKey, threadId, workspaceId, workingRoot])

  useEffect(() => {
    if (running) return
    const timer = setTimeout(() => { void load() }, 150)
    return () => { clearTimeout(timer); loadSeqRef.current++ }
  }, [load, running])

  const ready = turnStates?.key === stateKey ? turnStates.results : undefined
  useEffect(() => {
    if (!ready || running || !open || !workspaceId || !workingRoot || !window.oxe?.git?.getDiffSummary) return
    let current = true
    const timer = setTimeout(() => {
      void summaryFor(workspaceId, workingRoot).then(gitSummaryFiles => {
        if (current) setTurnStates(state => state?.results === ready ? { ...state, gitSummaryFiles } : state)
      })
    }, 100)
    return () => { current = false; clearTimeout(timer) }
  }, [ready, open, running, workspaceId, workingRoot])

  const changes = useMemo(() => {
    if (!eventDeltas || !turnStates || turnStates.key !== stateKey) return []
    const gitDiff = new Map<string, { additions: number; deletions: number }>()
    for (const file of turnStates.gitSummaryFiles) {
      gitDiff.set(changePathKey(file.path, roots), { additions: file.additions, deletions: file.deletions })
    }
    const kept = keptMap?.threadId === threadId ? keptMap.keys : readKept(threadId)
    return pendingChanges(turnStates.results, kept, { gitDiff, eventDeltas, roots })
  }, [turnStates, stateKey, threadId, keptMap, roots, eventDeltas])

  if (!changes.length || running) return null
  const keep = (selected: PendingChange[]): void => {
    const kept = new Set(keptMap?.threadId === threadId ? keptMap.keys : readKept(threadId))
    for (const change of selected) kept.add(changeKey(change))
    writeKept(threadId, kept)
    setKeptMap({ threadId, keys: kept })
  }
  const undo = async (selected: PendingChange[]): Promise<void> => {
    if (!api?.undoTurnFile) return
    setError('')
    setBusy(selected.length === 1 ? changeKey(selected[0]) : 'all')
    try {
      // Newest turn first, so each restore finds the file as that turn left it.
      for (const change of selected) await api.undoTurnFile(threadId, change.turnId, change.path)
    } catch (cause) {
      setError(humanizeError(cause, t('dockChanges.undoFailed')))
    } finally {
      setBusy(null)
      await load()
    }
  }
  const viewChanges = (change?: PendingChange) => {
    if (onViewChanges) return change ? onViewChanges(change.path) : onViewChanges()
    // Reuse the exact pending set, including its order and Keep exclusions. Only hunks need a read.
    const checkpoints = new Map(turnStates?.results.flatMap(({ turnId, files }) =>
      files.map(file => [changeKey({ turnId, path: file.path }), { ...file, turnId }] as const)))
    const files = changes.map(item => checkpoints.get(changeKey(item))!)
    useThreadWorkbenchStore.getState().setView(threadId, {
      panel: 'changes', conversationReview: { files, selected: change ? changes.indexOf(change) : 0 }
    })
  }
  const files = changes.length
  const multipleCheckouts = changes.some(change => change.root !== changes[0].root)
  const totalAdditions = changes.reduce((sum, change) => sum + (change.additions ?? 0), 0)
  const totalDeletions = changes.reduce((sum, change) => sum + (change.deletions ?? 0), 0)

  // A header with one toggle and the actions beside it: controls are never nested inside the toggle.
  return <section className="thread-dock-changes" data-ui="working-set" data-testid="thread-dock-changes" data-open={open ? 'true' : undefined} data-has-error={error ? 'true' : undefined} aria-label={t('dockChanges.label')}>
    <div className="thread-dock-changes-header">
      <Button variant="ghost" size="sm" className="thread-dock-changes-toggle" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(value => !value)}>
        <ChevronDown size={14} aria-hidden="true" className="thread-dock-changes-chevron" />
        <span className="thread-dock-changes-summary">
          <span>{t('dockChanges.sessionScope')} · </span><strong>{t('dockChanges.files', { count: files })}</strong>
          {totalAdditions > 0 && <>{' '}<span className="thread-working-set-add">+{totalAdditions}</span></>}
          {totalDeletions > 0 && <>{' '}<span className="thread-working-set-del">−{totalDeletions}</span></>}
        </span>
      </Button>
      <span className="thread-dock-changes-actions">
        <Button variant="ghost" size="sm" aria-label={t('dockChanges.keepAll')} title={t('dockChanges.keepAll')} disabled={busy !== null} icon={<Check size={13} aria-hidden="true" />} onClick={() => keep(changes)}><span className="thread-dock-changes-action-label">{t('dockChanges.keepAll')}</span></Button>
        <Button variant="ghost" size="sm" aria-label={t('dockChanges.undoAll')} title={t('dockChanges.undoAll')} disabled={busy !== null || !api?.undoTurnFile} icon={busy === 'all' ? <Spinner size="sm" decorative /> : <Undo2 size={13} aria-hidden="true" />} onClick={() => setConfirmUndoAll(true)}><span className="thread-dock-changes-action-label">{t('dockChanges.undoAll')}</span></Button>
        <Button variant="secondary" size="sm" onClick={() => viewChanges()}>{t('files.view')}</Button>
      </span>
    </div>
    {error && <ErrorState compact title={error} />}
    <ul id={listId} hidden={!open}>{open && changes.map(change => <li key={changeKey(change)} data-ui="working-set-file">
      <Button type="button" variant="ghost" size="sm" className="thread-dock-changes-path" title={change.root ? `${change.root.replace(/[\\/]+$/, '')}/${change.path}` : change.path} onClick={() => viewChanges(change)}>
        {multipleCheckouts && change.root && <span className="thread-file-checkout">{change.root.split(/[\\/]/).filter(Boolean).at(-1)}</span>}
        {change.path}
      </Button>
      {((change.additions ?? 0) > 0 || (change.deletions ?? 0) > 0) && <span className="thread-working-set-stats">
        {(change.additions ?? 0) > 0 && <span className="thread-working-set-add">+{change.additions}</span>}
        {(change.additions ?? 0) > 0 && (change.deletions ?? 0) > 0 && ' '}
        {(change.deletions ?? 0) > 0 && <span className="thread-working-set-del">−{change.deletions}</span>}
      </span>}
      <IconButton size="sm" label={t('dockChanges.keep', { path: change.path })} title={t('dockChanges.keep', { path: change.path })} disabled={busy !== null} icon={<Check size={13} aria-hidden="true" />} onClick={() => keep([change])} />
      <IconButton size="sm" label={t('dockChanges.undo', { path: change.path })} title={t('dockChanges.undo', { path: change.path })} disabled={busy !== null || !api?.undoTurnFile} icon={busy === changeKey(change) ? <Spinner size="sm" label={t('dockChanges.undoing')} /> : <Undo2 size={13} aria-hidden="true" />} onClick={() => void undo([change])} />
    </li>)}</ul>
    {confirmUndoAll && <ConfirmDialog
      title={t('dockChanges.undoAllTitle', { count: files })}
      description={t('dockChanges.undoAllDescription', { count: files })}
      confirmLabel={t('dockChanges.undoAllConfirm')}
      cancelLabel={t('common.cancel')}
      danger
      busy={busy === 'all'}
      onConfirm={() => { setConfirmUndoAll(false); void undo(changes) }}
      onCancel={() => setConfirmUndoAll(false)}
    />}
  </section>
}
