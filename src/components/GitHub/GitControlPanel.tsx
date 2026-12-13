import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Check, ChevronDown, Download, FileCode2, GitBranch, Minus, Plus, RefreshCw, Sparkles, Upload } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { GitControlFile, GitControlStatus } from '../../../shared/types/git'
import { useEditorStore } from '../../store/editor.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import './GitControlPanel.css'
import { Button, EmptyState, ErrorState, IconButton, LoadingState, Spinner, TextArea, TextField } from '../../ui'
import { formatNumber } from '../../utils/formatTime'
import { humanizeError } from '../../utils/humanizeError'

type Props = {
  workspaceId: string; rootPath: string; onOpenFile?: (path: string) => void
  /** Commit message and pull request drafted from a conversation, offered for editing. */
  draft?: () => { message: string; prTitle: string; prBody: string }
}

function splitFilePath(fullPath: string): { name: string; dir: string } {
  const normalized = fullPath.replace(/\\/g, '/')
  const trimmed = normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
  const slash = trimmed.lastIndexOf('/')
  if (slash < 0) return { name: fullPath, dir: '' }
  return {
    name: normalized.endsWith('/') ? `${trimmed.slice(slash + 1)}/` : trimmed.slice(slash + 1),
    dir: trimmed.slice(0, slash)
  }
}

function fileStatusCode(file: GitControlFile): { code: string; tone: 'added' | 'modified' | 'deleted' | 'conflict' } {
  if (file.conflicted) return { code: '!', tone: 'conflict' }
  if (file.untracked) return { code: 'U', tone: 'added' }
  const code = file.status.replace(/\./g, '').slice(0, 2) || 'M'
  if (code.includes('D')) return { code, tone: 'deleted' }
  if (code.includes('A')) return { code, tone: 'added' }
  return { code, tone: 'modified' }
}

const FileGroup = memo(function FileGroup({
  id,
  title,
  files,
  action,
  actionKind,
  bulkActionLabel,
  justMovedPath,
  busy,
  onAction,
  onBulkAction,
  onOpenFile
}: {
  id: string
  title: string
  files: GitControlFile[]
  action?: string
  actionKind?: 'stage' | 'unstage'
  bulkActionLabel?: string
  justMovedPath?: string | null
  busy?: boolean
  onAction?: (path: string) => void
  onBulkAction?: () => void
  onOpenFile?: (path: string) => void
}) {
  const { t } = useTranslation('code')
  if (!files.length) return null
  return (
    <section className="git-control-group" aria-labelledby={`git-control-${id}`}>
      <div className="git-control-group-head">
        <h3 id={`git-control-${id}`}>
          <span>{title}</span>
          <span className="git-control-count">{files.length}</span>
        </h3>
        {bulkActionLabel && onBulkAction && (
          <button
            type="button"
            className="git-control-group-action"
            disabled={busy}
            onClick={onBulkAction}
          >
            {bulkActionLabel}
          </button>
        )}
      </div>
      <div className="git-control-file-list">
        {files.map(file => {
          const { name, dir } = splitFilePath(file.path)
          const { code, tone } = fileStatusCode(file)
          return (
            <div className="git-control-file" data-just-moved={justMovedPath === file.path ? 'true' : undefined} key={`${id}:${file.path}`}>
              <button type="button" className="git-control-file-name" title={t('git.control.open', { path: file.path })} onClick={() => onOpenFile?.(file.path)}>
                <FileCode2 size={13} className="git-control-file-icon" aria-hidden="true" />
                <span className="git-control-file-leaf">{name}</span>
                {dir && <span className="git-control-file-dir">{dir}</span>}
              </button>
              <span className="git-control-file-status" data-tone={tone} title={file.status}>{code}</span>
              {action && (
                <button
                  type="button"
                  className="git-control-file-action"
                  disabled={busy}
                  aria-label={`${action} ${file.path}`}
                  title={`${action} ${file.path}`}
                  onClick={() => onAction?.(file.path)}
                >
                  {actionKind === 'unstage' ? <Minus size={13} aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />}
                </button>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
})

/**
 * The last status each folder's panel read (OXE-501): a panel opened again shows it at once and reads git again
 * behind it (the refresh button spins meanwhile), instead of a loading line for the length of a git status.
 */
const lastStatusByRoot = new Map<string, GitControlStatus>()
const KEPT_ROOTS = 16
function keepStatus(rootPath: string, status: GitControlStatus): void {
  lastStatusByRoot.delete(rootPath)
  lastStatusByRoot.set(rootPath, status)
  if (lastStatusByRoot.size > KEPT_ROOTS) lastStatusByRoot.delete(lastStatusByRoot.keys().next().value as string)
}

/** Provider-agnostic local Git control surface: works with any remote (GitHub, GitLab, Azure DevOps, Bitbucket, local). */
export function GitControlPanel({ workspaceId, rootPath, onOpenFile, draft }: Props) {
  const { t } = useTranslation('code')
  const [status, setStatus] = useState<GitControlStatus | null>(() => lastStatusByRoot.get(rootPath) ?? null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [message, setMessage] = useState('')
  const [pr, setPr] = useState<{ title: string; body: string; draft: boolean } | null>(null)
  const [notice, setNotice] = useState('')
  const [justMovedPath, setJustMovedPath] = useState<string | null>(null)
  const request = useRef(0)
  const movedTimerRef = useRef<number | null>(null)
  const lastRefreshAtRef = useRef(0)
  const busyRef = useRef(false)
  busyRef.current = busy
  const cancelPending = useCallback(() => { request.current++ }, [])
  const markMoved = useCallback((path: string) => {
    if (movedTimerRef.current !== null) window.clearTimeout(movedTimerRef.current)
    setJustMovedPath(path)
    movedTimerRef.current = window.setTimeout(() => {
      movedTimerRef.current = null
      setJustMovedPath(current => (current === path ? null : current))
    }, 350)
  }, [])
  useEffect(() => () => {
    if (movedTimerRef.current !== null) window.clearTimeout(movedTimerRef.current)
  }, [])
  const input = useMemo(() => ({ workspaceId, rootPath }), [workspaceId, rootPath])
  const openFile = useCallback((path: string) => {
    if (onOpenFile) { onOpenFile(path); return }
    const workspace = useWorkspaceStore.getState().workspaces.find(item => item.id === workspaceId)
    if (!workspace) return
    void useWorkspaceStore.getState().updateEditorState({ workspaceId, editorVisible: true, editorExpanded: false, editorWidthPercent: workspace.editorWidthPercent ?? 48 })
    void useEditorStore.getState().openFile({ workspaceId, rootPath, relativePath: path })
  }, [onOpenFile, workspaceId, rootPath])
  const refresh = useCallback(async () => {
    if (document.visibilityState === 'hidden') return
    lastRefreshAtRef.current = Date.now()
    const generation = ++request.current
    setRefreshing(true)
    try {
      const next = await window.oxe.git.getStatus({ workspaceId, rootPath })
      if (generation !== request.current) return
      if (next.error) lastStatusByRoot.delete(rootPath); else keepStatus(rootPath, next)
      setStatus(next); setError(next.error ?? '')
    } catch (cause) { if (generation === request.current) setError(humanizeError(cause)) }
    finally { if (generation === request.current) setRefreshing(false) }
  }, [workspaceId, rootPath])
  useEffect(() => {
    setStatus(lastStatusByRoot.get(rootPath) ?? null); setError('')
    void refresh()
    const timer = window.setInterval(() => void refresh(), 60_000)
    const wake = () => {
      if (Date.now() - lastRefreshAtRef.current < 2_000) return
      void refresh()
    }
    window.addEventListener('focus', wake); document.addEventListener('visibilitychange', wake)
    return () => { cancelPending(); clearInterval(timer); window.removeEventListener('focus', wake); document.removeEventListener('visibilitychange', wake) }
  }, [refresh, cancelPending, rootPath])
  const mutate = useCallback(async (operation: () => Promise<unknown>, movedPath?: string) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true); setError('')
    try { await operation(); await refresh(); if (movedPath) markMoved(movedPath) }
    catch (cause) { setError(humanizeError(cause)) }
    finally { busyRef.current = false; setBusy(false) }
  }, [refresh, markMoved])
  const files = status?.files ?? []
  const { staged, changed, untracked, conflicts } = useMemo(() => {
    const nextStaged: GitControlFile[] = []
    const nextChanged: GitControlFile[] = []
    const nextUntracked: GitControlFile[] = []
    const nextConflicts: GitControlFile[] = []
    for (const file of status?.files ?? []) {
      if (file.conflicted) {
        nextConflicts.push(file)
        continue
      }
      if (file.staged) nextStaged.push(file)
      if (file.untracked) nextUntracked.push(file)
      else if (file.unstaged) nextChanged.push(file)
    }
    return { staged: nextStaged, changed: nextChanged, untracked: nextUntracked, conflicts: nextConflicts }
  }, [status?.files])
  const hasUnstaged = changed.length > 0 || untracked.length > 0
  const hasCommittableContext = staged.length > 0 || hasUnstaged
  const handleStageFile = useCallback((path: string) => {
    void mutate(() => window.oxe.github.stageFile({ ...input, path }), path)
  }, [mutate, input])
  const handleUnstageFile = useCallback((path: string) => {
    void mutate(() => window.oxe.github.unstageFile({ ...input, path }), path)
  }, [mutate, input])
  const handleStageAll = useCallback(() => {
    void mutate(() => window.oxe.github.stageAll(input))
  }, [mutate, input])
  const stagedRef = useRef(staged)
  stagedRef.current = staged
  const handleUnstageAll = useCallback(() => {
    const paths = stagedRef.current.map(file => file.path)
    if (!paths.length) return
    void mutate(async () => {
      for (const path of paths) {
        await window.oxe.github.unstageFile({ ...input, path })
      }
    })
  }, [mutate, input])

  const submitCommit = (): void => {
    if (busy || !staged.length || !message.trim()) return
    void mutate(async () => {
      await window.oxe.github.commit({ ...input, message: message.trim() })
      setMessage('')
    })
  }

  return (
    <div className="git-control" aria-busy={refreshing || busy}>
      {/* Compact Branch & Remote Sync Bar */}
      <header className="git-control-heading">
        <div className="git-control-branch-meta">
          <div className="git-control-branch-row">
            <GitBranch size={13} className="git-control-branch-icon" aria-hidden="true" />
            <strong className="git-control-branch-name">{status?.branch ?? t('git.control.title')}</strong>
            {Boolean(status?.ahead) && (
              <span className="git-control-sync-pill" data-tone="ahead">
                <ArrowUp size={11} aria-hidden="true" />
                {status!.ahead}
              </span>
            )}
            {Boolean(status?.behind) && (
              <span className="git-control-sync-pill" data-tone="behind">
                <ArrowDown size={11} aria-hidden="true" />
                {status!.behind}
              </span>
            )}
          </div>
          {status && !status.error && (
            <div className="git-control-remote-line">
              <span className="git-control-remote-label">{t('git.control.remote')}</span>
              <span aria-hidden="true">·</span>
              <span className="git-control-upstream">{status.upstream ?? t('git.control.noUpstream')}</span>
            </div>
          )}
        </div>

        <div className="git-control-head-actions">
          {status && !status.error && (
            <>
              <IconButton
                size="sm"
                label={t('git.control.fetch')}
                title={t('git.control.fetch')}
                disabled={busy}
                icon={<Download size={13} aria-hidden="true" />}
                onClick={() => void mutate(() => window.oxe.github.fetch(input))}
              />
              {status.upstream && status.behind > 0 && (
                <IconButton
                  size="sm"
                  label={t('git.control.pull')}
                  title={t('git.control.pull')}
                  disabled={busy}
                  icon={<ArrowDown size={13} aria-hidden="true" />}
                  onClick={() => void mutate(() => window.oxe.github.pullFfOnly(input))}
                />
              )}
              <IconButton
                size="sm"
                label={t('git.control.push')}
                title={!status.upstream ? t('git.control.pushNoUpstream') : !status.ahead ? t('git.control.pushNothing') : t('git.control.push')}
                disabled={busy || !status.ahead || !status.upstream}
                icon={<Upload size={13} aria-hidden="true" />}
                onClick={() => void mutate(() => window.oxe.github.push(input))}
              />
            </>
          )}
          <IconButton
            size="sm"
            label={t('git.control.refresh')}
            title={t('git.control.refresh')}
            disabled={refreshing || busy}
            icon={refreshing ? <Spinner size="sm" decorative /> : <RefreshCw size={13} aria-hidden="true" />}
            onClick={() => void refresh()}
          />
        </div>
      </header>

      {/* Scrollable File Tree Region */}
      <div className="git-control-scroll">
        {error && <ErrorState compact title={status ? t('git.control.actionFailed') : t('git.control.statusFailed')} message={error} onRetry={status ? undefined : () => void refresh()} />}
        {status?.truncated && <p role="status" className="git-control-note">{t('git.control.truncated', { count: formatNumber(1000) })}</p>}
        {!status && !error && <LoadingState label={t('git.control.reading')} />}

        {status && !status.error && (
          <>
            <FileGroup id="conflicts" title={t('git.control.conflicts')} files={conflicts} busy={busy} onOpenFile={openFile} />
            {conflicts.length > 0 && <p className="git-control-note">{t('git.control.conflictsHint')}</p>}

            <FileGroup
              id="staged"
              title={t('git.control.staged')}
              files={staged}
              action={t('git.control.unstage')}
              actionKind="unstage"
              bulkActionLabel={staged.length > 0 ? t('git.control.unstageAll') : undefined}
              justMovedPath={justMovedPath}
              busy={busy}
              onAction={handleUnstageFile}
              onBulkAction={handleUnstageAll}
              onOpenFile={openFile}
            />

            <FileGroup
              id="changed"
              title={t('git.control.changes')}
              files={changed}
              action={t('git.control.stage')}
              actionKind="stage"
              bulkActionLabel={hasUnstaged ? t('git.control.stageAll') : undefined}
              justMovedPath={justMovedPath}
              busy={busy}
              onAction={handleStageFile}
              onBulkAction={handleStageAll}
              onOpenFile={openFile}
            />

            <FileGroup
              id="untracked"
              title={t('git.control.untracked')}
              files={untracked}
              action={t('git.control.stage')}
              actionKind="stage"
              bulkActionLabel={!changed.length && untracked.length > 0 ? t('git.control.stageAll') : undefined}
              justMovedPath={justMovedPath}
              busy={busy}
              onAction={handleStageFile}
              onBulkAction={handleStageAll}
              onOpenFile={openFile}
            />

            {!files.length && (
              <div className="git-control-clean">
                <EmptyState compact icon={<Check size={16} />} title={t('git.control.clean')} />
              </div>
            )}

            {draft && status.upstream && (
              <details className="git-control-pr" onToggle={event => { if ((event.currentTarget as HTMLDetailsElement).open && !pr) { const value = draft(); setPr({ title: value.prTitle, body: value.prBody, draft: true }) } }}>
                <summary>{t('git.control.pr')}<ChevronDown size={14} aria-hidden="true" /></summary>
                {pr && (
                  <form onSubmit={event => {
                    event.preventDefault()
                    if (!pr.title.trim()) return
                    void mutate(async () => {
                      const result = await window.oxe.github.createPullRequest({ ...input, title: pr.title.trim(), body: pr.body, draft: pr.draft })
                      if (!result.ok) throw Error(result.message || t('git.control.prFailed'))
                      setNotice(result.message || t('git.control.prCreated'))
                    })
                  }}>
                    <label>{t('git.control.prTitle')}<TextField value={pr.title} maxLength={200} onChange={event => setPr({ ...pr, title: event.target.value })} /></label>
                    <label>{t('git.control.prBody')}<TextArea value={pr.body} rows={6} maxLength={20000} onChange={event => setPr({ ...pr, body: event.target.value })} /></label>
                    <label className="git-control-check"><input type="checkbox" checked={pr.draft} onChange={event => setPr({ ...pr, draft: event.target.checked })} />{t('git.control.prDraft')}</label>
                    {status.ahead ? <p className="git-control-note">{t('git.control.pushFirst', { count: status.ahead })}</p> : null}
                    <Button variant="primary" type="submit" className="git-control-submit" disabled={busy || !pr.title.trim() || Boolean(status.ahead)}>{t('git.control.prCreate')}</Button>
                  </form>
                )}
              </details>
            )}

            {notice && <p role="status" className="git-control-note">{notice}</p>}
          </>
        )}
      </div>

      {/* Anchored Commit Composer */}
      {status && !status.error && hasCommittableContext && (
        <form
          className="git-control-commit"
          onSubmit={event => {
            event.preventDefault()
            submitCommit()
          }}
        >
          <TextArea
            id={`git-control-message-${workspaceId}`}
            aria-label={t('git.control.message')}
            value={message}
            rows={3}
            maxLength={1000}
            placeholder={t('git.control.messagePlaceholder')}
            onChange={event => setMessage(event.target.value)}
            onKeyDown={event => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault()
                submitCommit()
              }
            }}
          />
          <div className="git-control-commit-bar">
            <div className="git-control-commit-helpers">
              {draft && (
                <Button size="sm" variant="secondary" icon={<Sparkles size={12} aria-hidden="true" />} disabled={busy} onClick={() => setMessage(draft().message)}>
                  {t('git.control.draft')}
                </Button>
              )}
              {staged.length === 0 && hasUnstaged && (
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void mutate(() => window.oxe.github.stageAll(input))}>
                  {t('git.control.stageAll')}
                </Button>
              )}
            </div>
            <Button
              variant="primary"
              size="sm"
              type="submit"
              className="git-control-submit"
              disabled={busy || !staged.length || !message.trim()}
              title={!staged.length ? t('git.control.stageAll') : undefined}
            >
              {t('git.control.commit', { count: staged.length })}
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}
