import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, GitBranch, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { DelegationRecoveryAction, DelegationTask } from '../../../shared/types/delegation'
import type { Workspace } from '../../../shared/types/workspace'
import { rootPathKey } from '../../../shared/utils/path'
import { useThreadStore } from '../../store/thread.store'
import { DelegationCreateDialog } from './DelegationCreateDialog'
import {
  DelegationStepper,
  DelegationTaskTimeline,
  delegationStateIntent,
  formatDelegationAgent,
  normalizeDelegationState
} from './DelegationTaskTimeline'
import './DelegatedWorkDialog.css'
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, LoadingState, Notice, SearchInput, Select } from '../../ui'
import { humanizeError } from '../../utils/humanizeError'
import { formatDateTime } from '../../utils/formatTime'

const CANCELABLE_STATES = new Set<string>([
  'preparing', 'starting', 'provisioning', 'running', 'accepted', 'blocked', 'interrupted', 'review'
])

function currentPlatform(): string {
  if (typeof window !== 'undefined' && window.oxe?.app?.platform) return window.oxe.app.platform
  if (typeof navigator !== 'undefined' && /Win|Mac/i.test(navigator.platform)) return 'win32'
  return 'linux'
}

interface ScopeOption {
  id: string
  name: string
  rootPath: string
}

function originMatchesTask(origin: { kind: 'pane' | 'thread'; id: string }, task: DelegationTask): boolean {
  const originKey = origin.kind === 'thread' ? `thread:${origin.id}` : origin.id
  const taskOriginThreadId = (task as DelegationTask & { originThreadId?: string }).originThreadId
  if (origin.kind === 'thread') {
    return taskOriginThreadId === origin.id || task.originPaneId === originKey || task.originPaneId === origin.id
  }
  return task.originPaneId === origin.id
}

function cardRecoveryActions(task: DelegationTask): DelegationRecoveryAction[] {
  const base = (task.recoveryActions ?? []).filter(action => !['open', 'continue'].includes(action))
  if (CANCELABLE_STATES.has(task.state as string) && !base.includes('cancel')) {
    return [...base, 'cancel']
  }
  return base
}

function renderDependencyLine(task: DelegationTask, t: TFunction<'code'>) {
  const deps = task.dependencies ?? []
  if (!deps.length) return null
  const failed = deps.find(d => ['failed', 'cancelled', 'interrupted'].includes(d.state))
  if (failed) {
    const obj = failed.objective.length > 60 ? failed.objective.slice(0, 59) + '…' : failed.objective
    return <p className="delegated-work-dependency text-danger">{t('delegated.blocked', { objective: obj })}</p>
  }
  const waiting = deps.filter(d => d.state !== 'approved')
  if (!waiting.length) return null
  const firstObj = waiting[0].objective.length > 60 ? waiting[0].objective.slice(0, 59) + '…' : waiting[0].objective
  if (waiting.length === 1) {
    return <p className="delegated-work-dependency text-secondary">{t('delegated.waitsForOne', { objective: firstObj })}</p>
  }
  return <p className="delegated-work-dependency text-secondary" title={waiting.map(d => d.objective).join(', ')}>{t('delegated.waitsForMany', { first: firstObj, count: waiting.length - 1 })}</p>
}

export function DelegatedWorkDialog({ workspaces, workspaceId, focusTaskId, origin, onClose, onOpen }: {
  workspaces: Workspace[]; workspaceId: string; focusTaskId?: string | null; origin?: { kind: 'pane' | 'thread'; id: string }
  onClose(): void; onOpen(task: DelegationTask): Promise<boolean>
}) {
  const { t, i18n } = useTranslation('code')
  const threadProjects = useThreadStore(state => state.projects)
  const hiddenProjects = useThreadStore(state => state.hiddenProjects)
  const threads = useThreadStore(state => state.threads)

  const scopeOptions = useMemo<ScopeOption[]>(() => {
    const platform = currentPlatform()
    const hidden = new Set(hiddenProjects)
    const candidates: ScopeOption[] = []
    for (const workspace of workspaces) {
      candidates.push({ id: workspace.id, name: workspace.name, rootPath: workspace.rootPath ?? '' })
    }
    for (const project of threadProjects) {
      if (project.hidden || hidden.has(project.projectId)) continue
      const rootPath = project.contexts?.[0]?.rootPath ?? ''
      const folderName = rootPath.split(/[\\/]/).filter(Boolean).at(-1)
      candidates.push({
        id: `thread:${project.projectId}`,
        name: project.displayName || project.identityLabel || folderName || project.projectId,
        rootPath
      })
    }

    const byRoot = new Map<string, ScopeOption>()
    const byId = new Set<string>()
    const out: ScopeOption[] = []

    const addOrPrefer = (entry: ScopeOption): void => {
      const key = entry.rootPath ? rootPathKey(entry.rootPath, platform) : ''
      if (key) {
        const existing = byRoot.get(key)
        if (existing) {
          if (entry.id === workspaceId && existing.id !== workspaceId) {
            const idx = out.indexOf(existing)
            if (idx >= 0) out[idx] = entry
            byRoot.set(key, entry)
            byId.delete(existing.id)
            byId.add(entry.id)
          }
          return
        }
        byRoot.set(key, entry)
      }
      if (byId.has(entry.id)) return
      byId.add(entry.id)
      out.push(entry)
    }

    for (const candidate of candidates) addOrPrefer(candidate)

    if (workspaceId && !byId.has(workspaceId)) {
      const threadMatch = threads.find(th => th.workspaceId === workspaceId || `thread:${th.projectId}` === workspaceId)
      const fallbackName = threadMatch?.rootPath.split(/[\\/]/).filter(Boolean).at(-1)
        ?? (workspaceId.startsWith('thread:') ? workspaceId.slice('thread:'.length) : workspaceId)
      out.unshift({ id: workspaceId, name: fallbackName, rootPath: threadMatch?.rootPath ?? '' })
    }
    return out
  }, [workspaces, threadProjects, hiddenProjects, threads, workspaceId])

  const [selectedWorkspace, setSelectedWorkspace] = useState(() => workspaceId || scopeOptions[0]?.id || '')
  const [tasks, setTasks] = useState<DelegationTask[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [query, setQuery] = useState(focusTaskId ?? ''), [error, setError] = useState('')
  const [busy, setBusy] = useState(false), [creating, setCreating] = useState(false)
  const [confirming, setConfirming] = useState<{ task: DelegationTask; action: 'new-session' | 'cancel' } | null>(null)
  const [openDetails, setOpenDetails] = useState<Record<string, boolean>>({})
  const [refreshVersion, setRefreshVersion] = useState(0)
  const request = useRef(0)

  useEffect(() => { if (focusTaskId) setQuery(focusTaskId) }, [focusTaskId])
  useEffect(() => {
    if (workspaceId) {
      setSelectedWorkspace(workspaceId)
    } else if ((!selectedWorkspace || !scopeOptions.some(opt => opt.id === selectedWorkspace)) && scopeOptions[0]) {
      setSelectedWorkspace(scopeOptions[0].id)
    }
  }, [workspaceId, scopeOptions, selectedWorkspace])

  const effectiveWorkspace = scopeOptions.some(opt => opt.id === selectedWorkspace)
    ? selectedWorkspace
    : (scopeOptions[0]?.id ?? selectedWorkspace)

  useEffect(() => {
    if (!effectiveWorkspace) { setTasks([]); setCursor(null); setBusy(false); return }
    let active = true
    const refresh = async () => {
      const version = ++request.current
      setBusy(true)
      try {
        const page = await window.oxe.delegation.status(effectiveWorkspace, undefined, 50)
        if (active && version === request.current) { setTasks(page.tasks); setCursor(page.nextCursor ?? null); setError('') }
      } catch (cause) { if (active) setError(humanizeError(cause)) }
      finally { if (active && version === request.current) setBusy(false) }
    }
    setTasks([]); setCursor(null)
    void refresh()
    const off = window.oxe.delegation.onChanged(event => { if (event.workspaceId === effectiveWorkspace) void refresh() })
    return () => { active = false; request.current++; off() }
  }, [effectiveWorkspace, refreshVersion])

  const act = async (task: DelegationTask, action: DelegationRecoveryAction) => {
    setBusy(true); setError('')
    try {
      await window.oxe.delegation.control(effectiveWorkspace || task.originWorkspaceId || task.workspaceId, task.id, action)
      const page = await window.oxe.delegation.status(effectiveWorkspace, undefined, 50)
      setTasks(page.tasks); setCursor(page.nextCursor ?? null)
    } catch (cause) { setError(humanizeError(cause)) }
    finally { setBusy(false) }
  }

  const filtered = tasks.filter(task => `${task.id} ${task.objective} ${task.branch} ${task.state} ${task.nativeSession?.nativeSessionId ?? ''}`.toLowerCase().includes(query.toLowerCase()))
  if (creating && origin) return <DelegationCreateDialog workspaceId={effectiveWorkspace || workspaceId} origin={origin} onClose={() => setCreating(false)} />

  const disabledDelegateTitle = !origin
    ? (i18n.language === 'pt-BR'
        ? 'Selecione uma conversa ou terminal para delegar'
        : 'Select a conversation or terminal to delegate')
    : undefined

  return <><Dialog size="lg" title={t('delegated.title')} description={t('delegated.description')} onClose={onClose}>
    <div className="delegated-work-toolbar">
      <Select aria-label={t('delegated.project')} value={effectiveWorkspace} onChange={event => setSelectedWorkspace(event.target.value)}>
        {scopeOptions.map(option => <option value={option.id} key={option.id}>{option.name}</option>)}
      </Select>
      <SearchInput
        aria-label={t('delegated.search')}
        clearLabel={t('nav.clearSearch', { ns: 'common' })}
        placeholder={t('delegated.searchPlaceholder')}
        value={query}
        onChange={setQuery}
      />
      <Button variant="primary" icon={<Plus size={14} aria-hidden="true" />} disabled={!origin} title={disabledDelegateTitle} onClick={() => setCreating(true)}>{t('delegate.title')}</Button>
    </div>
    {error && <Notice intent="danger" className="delegated-work-error">{error}</Notice>}
    <div className="delegated-work-list" aria-busy={busy}>
      {!filtered.length && (busy
        ? <LoadingState label={t('delegated.loading')} />
        : <EmptyState compact title={query ? t('delegated.noMatches') : t('delegated.empty')} />)}
      {filtered.map(task => {
        const stateKey = normalizeDelegationState(task.state)
        const isThreadSurface = task.surface === 'thread' || Boolean(task.destinationThreadId)
        const isTerminal = stateKey === 'cancelled' || stateKey === 'approved'
        const isCrossProjectTarget = Boolean(
          task.originWorkspaceId && task.originWorkspaceId !== task.workspaceId
          && task.originProjectId && task.project && task.originProjectId !== task.project
        )
        const canControl = Boolean(effectiveWorkspace) && (
          effectiveWorkspace === (task.originWorkspaceId ?? task.workspaceId)
          || workspaceId === (task.originWorkspaceId ?? task.workspaceId)
          || !isCrossProjectTarget
        )
        const canReconnect = Boolean(origin) && !isTerminal && canControl && !originMatchesTask(origin!, task)
        const actions = canControl ? cardRecoveryActions(task) : []
        const isOpen = Boolean(openDetails[task.id])
        return (
          <article key={task.id} className="delegated-work-card">
            <header className="delegated-work-card-header">
              <strong>{task.objective}</strong>
              <Badge intent={delegationStateIntent(task.state)} data-state={task.state}>{t(`delegated.states.${stateKey}`)}</Badge>
            </header>
            <DelegationStepper state={task.state} hasWorktree={Boolean(task.path || task.checkout)} />
            <p className="delegated-work-branch"><GitBranch size={13} aria-hidden="true" /><code>{task.branch}</code></p>
            {renderDependencyLine(task, t)}
            <p className="delegated-work-meta">{formatDelegationAgent(task)} · {isThreadSurface ? t('delegated.surfaceThread') : t('delegated.surfaceTerminal')} · {formatDateTime(task.updatedAt)}</p>
            {task.lastReport && <p className="delegated-work-report">{task.lastReport}</p>}
            {task.error && <Notice intent="danger">{humanizeError(task.error)}</Notice>}
            <div className="delegated-work-actions">
              <Button size="sm" variant="secondary" disabled={!task.destinationThreadId && !task.paneId} onClick={() => {
                void onOpen(task).then(opened => { if (!opened) setError(isThreadSurface ? t('delegated.openConversationFailed') : t('delegated.terminalGone')) })
              }}>{isThreadSurface ? t('delegated.openConversation') : t('delegated.openTerminal')}</Button>
              {canReconnect && origin && (
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => {
                  setBusy(true); setError('')
                  void window.oxe.delegation.adopt(effectiveWorkspace || workspaceId, task.id, origin.kind === 'thread' ? `thread:${origin.id}` : origin.id)
                    .catch(cause => setError(humanizeError(cause))).finally(() => setBusy(false))
                }}>{origin.kind === 'thread' ? t('delegated.reconnectConversation') : t('delegated.reconnectTerminal')}</Button>
              )}
              {actions.map(action => (
                <Button size="sm" variant="secondary" data-action={action} key={action} disabled={busy} onClick={() => {
                  if (action === 'new-session' || action === 'cancel') setConfirming({ task, action })
                  else void act(task, action)
                }}>{t(`delegated.actions.${action as 'resume'}`)}</Button>
              ))}
            </div>
            <details
              className="delegated-work-details"
              onToggle={event => {
                const nextOpen = event.currentTarget.open
                setOpenDetails(prev => prev[task.id] === nextOpen ? prev : { ...prev, [task.id]: nextOpen })
              }}
            >
              <summary className="delegated-work-summary">
                <ChevronRight size={14} className="delegated-work-chevron" aria-hidden="true" />
                <span>{t('delegated.details')}</span>
              </summary>
              <div className="delegated-work-details-body">
                <DelegationTaskTimeline
                  scopeId={effectiveWorkspace || task.workspaceId}
                  task={task}
                  open={isOpen}
                  onUpdated={() => setRefreshVersion(v => v + 1)}
                />
                <dl>
                  <dt>{t('delegated.taskId')}</dt><dd>{task.id}</dd>
                  <dt>{t('delegated.sessionId')}</dt><dd>{task.nativeSession?.nativeSessionId ?? t('delegated.notObserved')}</dd>
                  <dt>{t('delegate.worktree')}</dt><dd>{task.path}</dd>
                  <dt>{t('delegated.baseCommit')}</dt><dd>{task.baseSha}</dd>
                  <dt>{t('delegated.origin')}</dt><dd>{task.originCwd ?? task.cwd}</dd>
                  <dt>{t('delegated.handoffRevision')}</dt><dd>{task.knowledgeBundle?.revision ?? 1}</dd>
                </dl>
                <div className="delegated-work-knowledge">
                  <h4>{t('delegated.knowledge')}</h4>
                  {task.knowledgeBundle?.sources.length
                    ? <ul>{task.knowledgeBundle.sources.map((source, index) => <li key={`${source.kind}-${index}`}><strong>{t(`delegated.sourceKind.${source.kind}`)}</strong><span>{source.label}</span></li>)}</ul>
                    : <p>{t('delegated.noKnowledge')}</p>}
                </div>
                <pre>{task.context ?? task.handoff}</pre>
              </div>
            </details>
          </article>
        )
      })}
    </div>
    {cursor && <Button variant="secondary" className="delegated-work-more" disabled={busy} onClick={() => {
      const version = ++request.current
      setBusy(true)
      void window.oxe.delegation.status(effectiveWorkspace, cursor, 50).then(page => {
        if (version !== request.current) return
        setTasks(current => [...new Map([...current, ...page.tasks].map(task => [task.id, task])).values()]); setCursor(page.nextCursor ?? null)
      }).catch(cause => setError(humanizeError(cause))).finally(() => { if (version === request.current) setBusy(false) })
    }}>{t('delegated.loadMore')}</Button>}
  </Dialog>
  {confirming && <ConfirmDialog busy={busy}
    {...(confirming.action === 'new-session'
      ? { title: t('delegated.confirmNew.title'), confirmLabel: t('delegated.confirmNew.confirm'), description: t('delegated.confirmNew.description') }
      : { title: t('delegated.confirmCancel.title'), confirmLabel: t('delegated.actions.cancel'), cancelLabel: t('delegated.confirmCancel.keep'), danger: true, description: t('delegated.confirmCancel.description') })}
    onCancel={() => setConfirming(null)} onConfirm={() => { const { task, action } = confirming; setConfirming(null); void act(task, action) }} />}
  </>
}
