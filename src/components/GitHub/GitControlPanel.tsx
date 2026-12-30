import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Check, ChevronDown, Download, FileCode2, GitBranch, Minus, Plus, RefreshCw, Sparkles, Upload } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { GitControlFile, GitControlStatus } from '../../../shared/types/git'
import { useEditorStore } from '../../store/editor.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { isElementVisible, useElementVisibility } from '../../hooks/useElementVisibility'
import { pullRequestTarget } from './pullRequestTarget'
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
// Only identical local status reads may share an IPC request. Drop the shared
// handle after settlement, when the last viewer leaves, or on a mutation.
const pendingStatus = new Map<string, Promise<GitControlStatus>>()
const viewers = new Map<string, Set<() => Promise<void>>>()

function readStatus(key: string, workspaceId: string, rootPath: string) {
  const pending = pendingStatus.get(key)
  if (pending) return pending
  const read = Promise.resolve(window.oxe.git.getStatus({ workspaceId, rootPath })).finally(() => {
    if (pendingStatus.get(key) === read) pendingStatus.delete(key)
  })
  pendingStatus.set(key, read)
  return read
}

function watchStatus(key: string, refresh: () => Promise<void>) {
  const subscribers = viewers.get(key) ?? new Set<() => Promise<void>>()
  viewers.set(key, subscribers)
  subscribers.add(refresh)
  return () => {
    subscribers.delete(refresh)
    if (subscribers.size) return
    viewers.delete(key)
    pendingStatus.delete(key)
  }
}

async function refreshAfterWrite(key: string) {
  pendingStatus.delete(key)
  lastStatusByRoot.delete(key)
  await Promise.all(Array.from(viewers.get(key) ?? [], refresh => refresh()))
}
const KEPT_ROOTS = 16
function keepStatus(rootPath: string, status: GitControlStatus): void {
  lastStatusByRoot.delete(rootPath)
  lastStatusByRoot.set(rootPath, status)
  if (lastStatusByRoot.size > KEPT_ROOTS) lastStatusByRoot.delete(lastStatusByRoot.keys().next().value as string)
}

/** Provider-agnostic local Git control surface: works with any remote (GitHub, GitLab, Azure DevOps, Bitbucket, local). */
export function GitControlPanel(props: Props) {
  // Never render the previous checkout's actions or commit text under a new root.
  const cacheKey = JSON.stringify(['local', props.workspaceId, props.rootPath])
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const message = drafts[cacheKey] ?? ''
  const setMessage = (value: string, sent?: string) => setDrafts(current => {
    if (sent !== undefined && current[cacheKey] !== sent) return current
    const next = { ...current }
    if (value) next[cacheKey] = value
    else delete next[cacheKey]
    return next
  })
  return <CheckoutControls key={cacheKey} cacheKey={cacheKey} message={message} setMessage={setMessage} {...props} />
}

function CheckoutControls({ workspaceId, rootPath, onOpenFile, draft, cacheKey, message, setMessage }: Props & { cacheKey: string; message: string; setMessage: (value: string, sent?: string) => void }) {
  const { t } = useTranslation('code')
  const panelRef = useRef<HTMLDivElement>(null)
  const visible = useElementVisibility(panelRef)
  const [prTarget, setPrTarget] = useState<string | null | undefined>(undefined)
  const checkSequence = useRef(0)
  const nextCheck = useCallback(() => ++checkSequence.current, [])
  const [status, setStatus] = useState<GitControlStatus | null>(() => lastStatusByRoot.get(cacheKey) ?? null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [pr, setPr] = useState<{ title: string; body: string; draft: boolean; branch: string | null; upstream?: string | null } | null>(null)
  const [notice, setNotice] = useState('')
  const [justMovedPath, setJustMovedPath] = useState<string | null>(null)
  const request = useRef(0)
  const movedTimerRef = useRef<number | null>(null)
  const lastRefreshAtRef = useRef(0)
  const busyRef = useRef(false)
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
    if (!panelRef.current || !isElementVisible(panelRef.current)) return
    lastRefreshAtRef.current = Date.now()
    const generation = ++request.current
    setRefreshing(true)
    try {
      const next = await readStatus(cacheKey, workspaceId, rootPath)
      if (generation !== request.current) return
      if (next.error) lastStatusByRoot.delete(cacheKey); else keepStatus(cacheKey, next)
      setStatus(next); setError(next.error ?? '')
    } catch (cause) { if (generation === request.current) setError(humanizeError(cause)) }
    finally { if (generation === request.current) setRefreshing(false) }
  }, [workspaceId, rootPath, cacheKey])
  useEffect(() => () => { nextCheck() }, [nextCheck])
  useEffect(() => {
    if (!visible) return
    // Skip the initial read if this root was replaced before its visibility settled.
    const unsubscribe = watchStatus(cacheKey, refresh)
    let current = true
    queueMicrotask(() => { if (current) void refresh() })
    const timer = window.setInterval(() => void refresh(), 60_000)
    const wake = () => {
      if (Date.now() - lastRefreshAtRef.current < 2_000) return
      void refresh()
    }
    window.addEventListener('focus', wake)
    return () => { current = false; unsubscribe(); cancelPending(); clearInterval(timer); window.removeEventListener('focus', wake) }
  }, [refresh, cancelPending, visible, cacheKey])
  const mutate = useCallback(async (operation: () => Promise<unknown>, movedPath?: string) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true); setError('')
    try { await operation(); await refreshAfterWrite(cacheKey); if (movedPath && panelRef.current) markMoved(movedPath) }
    catch (cause) { setError(humanizeError(cause)) }
    finally { busyRef.current = false; setBusy(false) }
  }, [cacheKey, markMoved])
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
  const handleUnstageAll = useCallback(() => {
    const paths = staged.map(file => file.path)
    if (!paths.length) return
    void mutate(async () => {
      for (const path of paths) {
        await window.oxe.github.unstageFile({ ...input, path })
      }
    })
  }, [mutate, input, staged])

  const submitCommit = (): void => {
    if (busy || !staged.length || !message.trim()) return
    void mutate(async () => {
      await window.oxe.github.commit({ ...input, message: message.trim() })
      setMessage('', message)
    })
  }

  return (
    <div ref={panelRef} className="git-control" aria-busy={refreshing || busy}>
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
              <details key={JSON.stringify([cacheKey, status.branch, status.upstream])} className="git-control-pr" onToggle={event => {
                const sequence = nextCheck()
                setPrTarget(undefined)
                if (!event.currentTarget.open) return
                if (!pr || pr.branch !== status.branch || pr.upstream !== status.upstream) {
                  const value = draft()
                  setPr({ title: value.prTitle, body: value.prBody, draft: true, branch: status.branch, upstream: status.upstream })
                }
                if (!window.oxe.github?.getWorkspaceStatus || !window.oxe.github.createPullRequest) { setPrTarget(null); return }
                void window.oxe.github.getWorkspaceStatus(input).then(remote => {
                  if (sequence === checkSequence.current) setPrTarget(pullRequestTarget(status, remote))
                }, () => { if (sequence === checkSequence.current) setPrTarget(null) })
              }}>
                <summary>{t('git.control.pr')}<ChevronDown size={14} aria-hidden="true" /></summary>
                <p role="status" className="git-control-note">{prTarget === undefined ? t('git.control.prChecking') : prTarget || t('git.control.prUnavailable')}</p>
                {pr && prTarget && pr.branch === status.branch && pr.upstream === status.upstream && (
                  <form onSubmit={event => {
                    event.preventDefault()
                    if (!pr.title.trim() || !prTarget || status.ahead) return
                    const sequence = checkSequence.current
                    void mutate(async () => {
                      const [remote, current] = await Promise.all([window.oxe.github.getWorkspaceStatus(input), window.oxe.git.getStatus(input)])
                      if (sequence !== checkSequence.current || !isElementVisible(panelRef.current) || current.ahead || pullRequestTarget(current, remote) !== prTarget) {
                        setPrTarget(null)
                        throw Error(t('git.control.prUnavailable'))
                      }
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
