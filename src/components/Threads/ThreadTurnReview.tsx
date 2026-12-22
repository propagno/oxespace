import { useCallback, useEffect, useRef, useState } from 'react'
import { GitCompare } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ThreadSnapshot, ThreadTurnFileStatus } from '../../../shared/types/thread'
import { useThreadStore } from '../../store/thread.store'
import { useThreadWorkbenchStore, type ConversationReview } from '../../store/thread-workbench.store'
import { useTreeKeyboard } from '../../hooks/useTreeKeyboard'
import { humanizeError } from '../../utils/humanizeError'
import { Button, EmptyState, ErrorState, LoadingState } from '../../ui'
import { ThreadHunkReview } from './ThreadHunkReview'
import { TurnPath } from './ThreadFileActivity'
import { threadChanges } from './threadChanges'
import { placesBridge } from './placesModel'
import { WithPathMenu } from '../PathMenu/usePathMenu'
import { parseProjectPath } from '../../lib/projectPath'

const folderName = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '').split('/').at(-1) ?? path

/**
 * Review one turn or the conversation dock's pending files. Each diff belongs to
 * the checkpoint that recorded the file, even after the active checkout changes.
 */
export function ThreadTurnReview({ snapshot, turnId, conversationReview, onShowAll, onComment }: {
  snapshot: ThreadSnapshot
  turnId?: string
  conversationReview?: ConversationReview
  onShowAll(): void
  onComment(text: string): void
}) {
  const { t } = useTranslation('thread')
  const api = window.oxe?.thread
  const id = snapshot.thread.id
  const [turnFiles, setFiles] = useState<ThreadTurnFileStatus[] | null>(null)
  const files = conversationReview?.files ?? turnFiles
  const list = useRef<HTMLUListElement>(null)
  const { ref: treeRef, onKeyDown } = useTreeKeyboard<HTMLUListElement>()
  const setTree = useCallback((node: HTMLUListElement | null) => {
    list.current = node
    treeRef(node)
  }, [treeRef])
  const [selected, setSelected] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!turnId) return
    let active = true
    if (!api?.turnFiles) { setFiles([]); return }
    void api.turnFiles(id, turnId).then(async value => {
      if (!active) return
      if (value.length === 0) {
        const bridge = placesBridge()
        if (bridge?.places) {
          const result = await bridge.places(id).catch(() => null)
          if (!active) return
          const hasDirectFiles = Boolean(result?.places.some(place => (place.files?.length ?? 0) > 0 || place.writes > 0))
          if (hasDirectFiles) { onShowAll(); return }
        }
      }
      setFiles(value)
      setSelected(current => current && value.some(file => file.path === current) ? current : value[0]?.path ?? null)
    }, cause => { if (active) { setFiles([]); setError(humanizeError(cause, t('turnReview.loadFailed'))) } })
    return () => { active = false }
  }, [api, id, turnId, revision, onShowAll])
  const selectedFile = conversationReview?.files[conversationReview.selected]
  const current = selectedFile ?? turnFiles?.find(file => file.path === selected)
  const checkpointTurn = selectedFile?.turnId ?? turnId
  const turn = snapshot.turns?.find(value => value.id === checkpointTurn)
  const turnLabel = turn ? t('turnReview.turn', { number: turn.sequence }) : t('turnReview.thisTurn')
  const heading = conversationReview ? [t('dockChanges.sessionScope'), turn && turnLabel].filter(Boolean).join(' · ') : turnLabel
  useEffect(() => {
    if (selectedFile) list.current?.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest' })
  }, [selectedFile])
  const running = snapshot.thread.status === 'running'
  const checkout = conversationReview ? selectedFile?.root : files?.find(file => file.root)?.root
  const roots = [snapshot.thread.rootPath, checkout]
  // Without a checkpoint, the turn's own events still say which files it touched.
  const reported = turnId && files?.length === 0 ? [...new Set(threadChanges(snapshot.events.filter(event => event.type === 'tool' && event.turnId === turnId)).map(entry => entry.file.path))] : []
  const select = (file: ThreadTurnFileStatus, index: number) => {
    if (conversationReview) useThreadWorkbenchStore.getState().setView(id, { conversationReview: { ...conversationReview, selected: index } })
    else setSelected(file.path)
  }
  return <div className="thread-turn-review">
    <header className="thread-turn-review-heading">
      <div>
        <strong>{heading}</strong>
        <small title={checkout ?? snapshot.thread.rootPath}>{files ? t('turnReview.files', { count: files.length }) : t('common.loading')}{checkout && t('turnReview.in', { folder: folderName(checkout) })}</small>
      </div>
      <Button variant="secondary" size="sm" className="thread-change-view" onClick={onShowAll} title={t('workbench.compare.branches')} icon={<GitCompare size={13} aria-hidden="true" />}>{t('workbench.compare.branches')}</Button>
    </header>
    {error ? <ErrorState compact title={error} />
      : files === null ? <LoadingState label={t('turnReview.loading')} />
      : conversationReview && !files.length ? <EmptyState compact title={t('places.empty')} />
      : !files.length ? <EmptyState compact title={reported.length ? t('turnReview.notRecorded') : t('turnReview.none')}>
        {reported.length > 0 && <span className="thread-turn-review-reported">{reported.map(path => <span key={path} title={path}><TurnPath path={path} roots={[...roots, snapshot.thread.observedLocation?.checkoutRoot]} /></span>)}</span>}
      </EmptyState>
      : <>
        <ul ref={conversationReview ? setTree : list} role={conversationReview ? 'tree' : undefined}
          onKeyDown={conversationReview ? onKeyDown : undefined} className="thread-turn-review-files" aria-label={conversationReview ? t('dockChanges.label') : t('turnReview.files')}>{files.map((file, index) => {
          // F33: the path menu, rooted at the checkout the file is in: the project or a worktree it registered.
          const other = file.root && file.root !== snapshot.thread.rootPath ? file.root : null
          const inProject = parseProjectPath(file.path, other ?? snapshot.thread.rootPath)
          return <li role={conversationReview ? 'none' : undefined} key={JSON.stringify([file.root, file.path])}><WithPathMenu request={inProject ? { workspaceId: snapshot.thread.workspaceId, rootPath: other ?? snapshot.thread.rootPath, relativePath: inProject.relativePath } : null}
            render={onContextMenu => <Button variant="ghost" size="sm"
              role={conversationReview ? 'treeitem' : undefined} aria-selected={conversationReview ? file === current : undefined}
              aria-current={file === current || undefined} title={file.root ? `${file.root.replace(/[\\/]+$/, '')}/${file.path}` : file.path} onClick={() => select(file, index)} onContextMenu={onContextMenu}>
            {conversationReview && other && <span className="thread-file-checkout">{folderName(other)}</span>}
            <span className="thread-change-file-name"><TurnPath path={file.path} roots={roots} /></span>
            {file.state !== 'pending' && <span className="thread-change-file-state">{t(`turnReview.${file.state}`)}</span>}
            {!file.postExists && <span className="thread-change-file-state">{t('turnReview.deleted')}</span>}
            {!file.preExists && file.postExists && <span className="thread-change-file-state">{t('turnReview.added')}</span>}
          </Button>} /></li>
        })}</ul>
        {current && checkpointTurn ? <div className="thread-turn-review-diff">
          {current.state !== 'pending'
            ? <EmptyState compact title={current.state === 'reverted' ? t('turnReview.backToBefore') : t('turnReview.editedAfter')} />
            : !api?.turnFileHunks ? <ErrorState compact title={t('files.restartDiff')} />
            : <ThreadHunkReview key={JSON.stringify([checkpointTurn, current.path, revision])} path={current.path} disabled={running || !api.undoTurnHunk} loadHunks={() => api.turnFileHunks!(id, checkpointTurn, current.path)}
              onUndoHunk={async hunkId => { await api.undoTurnHunk!(id, checkpointTurn, current.path, hunkId); await useThreadStore.getState().refresh(id); setRevision(value => value + 1) }} onComment={onComment} />}
        </div> : <ErrorState compact title={t('files.diffFailed')} />}
      </>}
  </div>
}
