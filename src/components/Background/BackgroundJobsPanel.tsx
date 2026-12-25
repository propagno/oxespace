import { useBrowserActivity } from '../../store/browser-activity.store'
import type { ThreadSnapshot } from '../../../shared/types/thread'
import { observedCommands } from './commandObservations'
import { ObservedCommands } from './ObservedCommands'
import { ResourcePanel } from './ResourcePanel'
import { refreshResources } from './useResources'
import { Activity, Check, CircleDot, RotateCw, Square, Trash2, X, Zap } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { BackgroundJob, BackgroundJobStatus } from '../../../shared/types/background'
import type { DelegationRecoveryAction, DelegationTask } from '../../../shared/types/delegation'
import { OPEN_THREAD_EVENT } from '../../app/openThread'
import { selectJobs, selectOutput, useBackgroundStore } from '../../store/background.store'
import { observeCatalog } from '../../store/catalogReads'
import { useThreadStore } from '../../store/thread.store'
import { useTranslation } from 'react-i18next'
import { RichText } from '../../i18n/RichText'
import { shortcutLabel } from '../../keyboard/keybindings'
import { Badge, Button, ConfirmDialog, EmptyState, ErrorState, Notice, Skeleton, toast } from '../../ui'
import { humanizeError } from '../../utils/humanizeError'
import { formatDateTime } from '../../utils/formatTime'
import {
  delegationStateIntent,
  formatDelegationAgent,
  normalizeDelegationState
} from '../Delegation/DelegationTaskTimeline'

export const OPEN_DELEGATIONS_EVENT = 'oxe:open-delegations'

const CANCELABLE_DELEGATION_STATES = new Set<string>([
  'preparing', 'starting', 'provisioning', 'running', 'accepted', 'blocked', 'interrupted', 'review'
])

interface BackgroundJobsPanelProps {
  workspaceId: string
  /**
   * Lane Q: inside a conversation's background panel, whose provider tasks are listed above, an empty local list is
   * one quiet line, not a second big empty state under running rows.
   */
  quietWhenEmpty?: boolean
  /** True when rendered inside OxeChat's auxiliary panel so empty copy stays contextual and avoids stacked empty states. */
  inConversation?: boolean
  conversation?: ThreadSnapshot
  /** Optional handler to open DelegatedWorkDialog directly; falls back to dispatching `oxe:open-delegations`. */
  onOpenDelegations?: (target?: { workspaceId: string; taskId?: string }) => void
}

const STATUS_FILTERS: Array<'all' | BackgroundJobStatus> = ['all', 'running', 'exited', 'failed', 'killed']

// Onda 4: this used to render its own modal shell with backdrop. After moving
// background jobs into the right-side dock (see WorkspaceBackgroundPanel),
// only the list contents live here. The dock wrapper provides the outer chrome.
type JobSource = 'jobs' | 'delegated' | 'resources'

export function BackgroundJobsPanel(props: BackgroundJobsPanelProps): ReactElement {
  const [source, setSource] = useState<JobSource>('jobs')
  // A task or cancellation dialog from the previous workspace must never
  // remain actionable while the new workspace's first page is loading.
  return <WorkspaceJobs key={props.workspaceId} {...props} source={source} setSource={setSource} />
}

function WorkspaceJobs({ workspaceId, quietWhenEmpty = false, inConversation = false, conversation, onOpenDelegations,
  source, setSource }: BackgroundJobsPanelProps & { source: JobSource; setSource(source: JobSource): void }): ReactElement {
  const { t } = useTranslation('code')
  const browserKey=conversation ? 'thread:'+conversation.thread.id : workspaceId
  const operation=useBrowserActivity(state=>state.active.get(browserKey))
  const [clock,setClock]=useState(Date.now)
  useEffect(()=>{
    if(!operation) return
    const timer=setInterval(()=>setClock(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[operation])
  const jobsSelector = useMemo(() => selectJobs(workspaceId), [workspaceId])
  const jobs = useBackgroundStore(jobsSelector)
  const loadJobs = useBackgroundStore((s) => s.loadJobs)
  const loadOutput = useBackgroundStore((s) => s.loadOutput)
  const stopJob = useBackgroundStore((s) => s.stopJob)
  const removeJob = useBackgroundStore((s) => s.removeJob)
  const expandedJobId = useBackgroundStore((s) => s.expandedJobId)
  const setExpanded = useBackgroundStore((s) => s.setExpanded)
  const [filter, setFilter] = useState<'all' | BackgroundJobStatus>('all')
  const [delegated, setDelegated] = useState<DelegationTask[]>([])
  const [delegatedError, setDelegatedError] = useState('')
  const [delegatedLoading, setDelegatedLoading] = useState(false)
  const refreshDelegations = useRef<(() => void) | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [cancellingTask, setCancellingTask] = useState<DelegationTask | null>(null)

  useEffect(() => {
    void loadJobs(workspaceId)
  }, [workspaceId, loadJobs])

  useEffect(() => {
    if (!window.oxe?.delegation?.status) return
    const catalog = observeCatalog(
      () => window.oxe.delegation.status(workspaceId, undefined, 50),
      page => { setDelegated(page.tasks); setDelegatedError(''); setDelegatedLoading(false) },
      error => { setDelegatedError(humanizeError(error)); setDelegatedLoading(false) }
    )
    const refresh = () => { setDelegatedLoading(true); void catalog.refresh() }
    refreshDelegations.current = refresh
    const off = window.oxe.delegation.onChanged?.(event => { if (event.workspaceId === workspaceId) refresh() })
    refresh()
    return () => { refreshDelegations.current = null; catalog.dispose(); off?.() }
  }, [workspaceId])

  const filtered = useMemo(() => {
    if (filter === 'all') return jobs
    return jobs.filter((j) => j.status === filter)
  }, [jobs, filter])

  const counts = useMemo(() => {
    const out: Record<string, number> = { all: jobs.length, running: 0, exited: 0, failed: 0, killed: 0, pending: 0 }
    for (const job of jobs) out[job.status] = (out[job.status] ?? 0) + 1
    return out
  }, [jobs])

  const handleRemove = async (job: BackgroundJob): Promise<void> => {
    setBusy(job.id)
    try {
      await removeJob(workspaceId, job.id)
    } catch (error) {
      toast({ title: t('background.removeFailed', { name: job.label }), description: humanizeError(error), intent: 'danger' })
    } finally {
      setBusy(null)
    }
  }

  const handleStop = async (job: BackgroundJob): Promise<void> => {
    setBusy(job.id)
    try {
      await stopJob(job.id)
      await loadJobs(workspaceId)
    } catch (error) {
      toast({ title: t('background.stopFailed', { name: job.label }), description: humanizeError(error), intent: 'danger' })
    } finally {
      setBusy(null)
    }
  }

  const handleToggleExpanded = (job: BackgroundJob): void => {
    const next = expandedJobId === job.id ? null : job.id
    setExpanded(next)
    if (next) void loadOutput(job.id)
  }

  const openDelegations = (taskId?: string): void => {
    if (onOpenDelegations) {
      onOpenDelegations({ workspaceId, taskId })
      return
    }
    window.dispatchEvent(new CustomEvent(OPEN_DELEGATIONS_EVENT, { detail: { workspaceId, taskId } }))
  }

  const openDelegatedTask = (task: DelegationTask): void => {
    if (task.destinationThreadId) {
      void useThreadStore.getState().select(task.destinationThreadId)
      window.dispatchEvent(new CustomEvent(OPEN_THREAD_EVENT, { detail: { threadId: task.destinationThreadId } }))
      return
    }
    if (task.paneId) {
      window.dispatchEvent(new CustomEvent('oxe:open-pane', { detail: { paneId: task.paneId, workspaceId: task.workspaceId } }))
      return
    }
    openDelegations(task.id)
  }

  const handleDelegationControl = async (task: DelegationTask, action: DelegationRecoveryAction): Promise<void> => {
    if (!window.oxe?.delegation?.control) return
    setBusy(task.id)
    try {
      await window.oxe.delegation.control(workspaceId || task.originWorkspaceId || task.workspaceId, task.id, action)
      refreshDelegations.current?.()
    } catch (error) {
      setDelegatedError(humanizeError(error))
    } finally {
      setBusy(null)
    }
  }

  const events = conversation?.events
  const active = conversation?.thread.status === 'running' || conversation?.thread.status === 'approval'
  const observed = useMemo(() => events ? observedCommands(events, active) : [], [events, active])
  const quiet = !operation && !observed.length && quietWhenEmpty && source === 'jobs' && jobs.length === 0
  const showStatusFilters = source === 'jobs' && !quiet && (!inConversation || jobs.length > 0 || filter !== 'all')
  const countText = source === 'resources' ? t('resources.title') : quiet
    ? t('background.localEmpty')
    : source === 'jobs'
      ? (inConversation && jobs.length === 0 ? '' : t('background.jobs', { count: jobs.length }))
      : t('background.delegatedCount', { count: delegated.length })
  return (
    <section className="bg-jobs-dock" aria-label={t('panels.background')} data-quiet={quiet || undefined}>
      <header className="bg-jobs-dock-toolbar">
        <span className="bg-jobs-dock-count" title={countText}>{countText}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-1)', flex: 'none' }}>
          {source === 'delegated' ? (
            <Button variant="secondary" size="sm" onClick={() => openDelegations()}>
              {t('delegated.manageAll')}
            </Button>
          ) : null}
          <Button
            variant="ghost" size="sm" square
            aria-label={t('background.refresh')}
            title={t('background.refresh')}
            onClick={() => { if (source === 'jobs') { void loadJobs(workspaceId); if (observed.length) void refreshResources() } else if (source === 'resources') void refreshResources(); else refreshDelegations.current?.() }}
          >
            <RotateCw size={12} aria-hidden="true" />
          </Button>
        </div>
      </header>

      <nav className="bg-jobs-source-tabs" aria-label={t('background.source')}>
        <button type="button" aria-current={source === 'jobs' ? 'page' : undefined} onClick={() => setSource('jobs')}>{t('background.localJobs')}</button>
        <button type="button" aria-current={source === 'delegated' ? 'page' : undefined} onClick={() => setSource('delegated')}>
          {t('background.delegated')}
          {delegated.length > 0 ? <span className="bg-jobs-dock-filter-count" aria-hidden="true" data-testid="delegated-work-count">{delegated.length}</span> : null}
        </button>
        <Button size="sm" variant="ghost" type="button" aria-current={source === 'resources' ? 'page' : undefined} onClick={() => setSource('resources')}>{t('resources.tab')}</Button>
      </nav>

      {showStatusFilters ? <nav className="bg-jobs-dock-filters" aria-label={t('background.statusFilter')}>
        {STATUS_FILTERS.map((id) => (
          <button
            key={id}
            type="button"
            className={`bg-jobs-dock-filter${filter === id ? ' active' : ''}`}
            aria-pressed={filter === id}
            onClick={() => setFilter(id)}
          >
            {t(`background.status.${id}`)}
            <span className="bg-jobs-dock-filter-count">{counts[id] ?? 0}</span>
          </button>
        ))}
      </nav> : null}

      {source === 'resources' ? <ResourcePanel /> : source === 'delegated' ? <div className="bg-jobs-dock-list" aria-busy={delegatedLoading}>
        {delegatedError ? <ErrorState compact title={t('background.delegatedFailed')} message={delegatedError} onRetry={() => refreshDelegations.current?.()} /> : null}
        {delegatedLoading && delegated.length === 0 ? <Skeleton lines={3} label={t('background.delegatedLoading')} /> : null}
        {!delegatedLoading && !delegatedError && delegated.length === 0 ? <EmptyState icon={<Activity size={16} />} title={t('background.delegatedEmpty')}>{t('background.delegatedEmptyHint')}</EmptyState> : null}
        {delegated.map(task => {
          const stateKey = normalizeDelegationState(task.state)
          const canResume = (task.recoveryActions ?? []).includes('resume') || (stateKey === 'interrupted' && Boolean(task.nativeSession?.resumable))
          const canCancel = CANCELABLE_DELEGATION_STATES.has(task.state as string) || (task.recoveryActions ?? []).includes('cancel')
          return (
            <article key={task.id} className="bg-jobs-delegated-card">
              <div>
                <strong>{task.objective}</strong>
                <Badge intent={delegationStateIntent(task.state)} data-state={task.state}>
                  {t(`delegated.states.${stateKey}`)}
                </Badge>
              </div>
              <small>{formatDelegationAgent(task)} · {task.branch} · {formatDateTime(task.updatedAt)}</small>
              {task.lastReport ? <p>{task.lastReport}</p> : null}
              {task.error ? <Notice intent="danger">{humanizeError(task.error)}</Notice> : null}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-1)', marginTop: 'var(--space-2)' }}>
                <Button variant="secondary" size="sm" onClick={() => openDelegatedTask(task)}>
                  {t('updates.whatsNew.open', { ns: 'common' })}
                </Button>
                <Button variant="secondary" size="sm" onClick={() => openDelegations(task.id)}>
                  {t('ui.details', { ns: 'common' })}
                </Button>
                {canResume ? (
                  <Button variant="secondary" size="sm" disabled={busy === task.id} onClick={() => { void handleDelegationControl(task, 'resume') }}>
                    {t('delegated.actions.resume')}
                  </Button>
                ) : null}
                {canCancel ? (
                  <Button variant="secondary" size="sm" disabled={busy === task.id} onClick={() => setCancellingTask(task)}>
                    {t('ui.cancel', { ns: 'common' })}
                  </Button>
                ) : null}
              </div>
            </article>
          )
        })}
      </div> : <div className="bg-jobs-dock-list">
        {filter==='all' && operation && <div className="agent-browser-strip">
          <span className="agent-browser-strip-text">{t(`agentBrowser.activity.${operation.state}` as const,
            {action:t(`agentBrowser.operations.${operation.action}` as const),time:operation.elapsedMs})}</span>
          <span>{Math.max(0,Math.floor((clock-operation.since)/1000))}s</span>
          <Button size="sm" variant="secondary" onClick={()=>{
            void window.oxe.browserPreview.setAccess({ownerKey:operation.ownerKey,tabId:operation.tabId,agentAccess:true,allowExternal:false,paused:true})
              .then(()=>useBrowserActivity.getState().clear(operation.ownerKey,operation.tabId))
              .catch(()=>toast({title:t('agentBrowser.controlError')}))
          }}>{t('agentBrowser.pause')}</Button>
        </div>}
        {filter === 'all' && conversation && observed.length > 0 && <ObservedCommands rows={observed} threadId={conversation.thread.id} />}
        {quiet || (filter === 'all' && (operation || observed.length > 0) && !filtered.length) ? null : filtered.length === 0 ? (
          <EmptyState icon={<Activity size={16} />} title={filter === 'all' ? t(inConversation ? 'background.emptyInChat' : 'background.empty') : t('background.emptyStatus', { status: t(`background.status.${filter}`) })}>
            <RichText text={t(inConversation ? 'background.emptyHintInChat' : 'background.emptyHint', { shortcut: shortcutLabel('terminal.slash') ?? 'Ctrl+/' })} />
          </EmptyState>
        ) : (
          filtered.map((job) => (
            <JobCard
              key={job.id}
              job={job}
              busy={busy === job.id}
              expanded={expandedJobId === job.id}
              onToggleExpanded={() => handleToggleExpanded(job)}
              onStop={() => void handleStop(job)}
              onRemove={() => void handleRemove(job)}
            />
          ))
        )}
      </div>}
      {cancellingTask ? (
        <ConfirmDialog
          busy={busy === cancellingTask.id}
          danger
          title={t('delegated.confirmCancel.title')}
          description={t('delegated.confirmCancel.description')}
          confirmLabel={t('delegated.actions.cancel')}
          cancelLabel={t('delegated.confirmCancel.keep')}
          onCancel={() => setCancellingTask(null)}
          onConfirm={() => {
            const target = cancellingTask
            setCancellingTask(null)
            void handleDelegationControl(target, 'cancel')
          }}
        />
      ) : null}
    </section>
  )
}

interface JobCardProps {
  job: BackgroundJob
  busy: boolean
  expanded: boolean
  onToggleExpanded: () => void
  onStop: () => void
  onRemove: () => void
}

function JobCard({ busy, expanded, job, onRemove, onStop, onToggleExpanded }: JobCardProps): ReactElement {
  const { t } = useTranslation('code')
  const output = useBackgroundStore(useMemo(() => selectOutput(job.id), [job.id]))
  const isRunning = job.status === 'running' || job.status === 'pending'
  // A running job's clock keeps moving; a finished one shows how long it took.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!isRunning) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [isRunning])
  const elapsed = formatDuration(job.startedAtMs, job.finishedAtMs ?? now)

  return (
    <div className={`bg-jobs-dock-card status-${job.status}${expanded ? ' expanded' : ''}`}>
      <button
        type="button"
        className="bg-jobs-dock-card-main"
        aria-expanded={expanded}
        onClick={onToggleExpanded}
      >
        <StatusIcon status={job.status} />
        {job.status !== 'pending' && <span className="sr-only">{t(`background.status.${job.status}`)}</span>}
        <div className="bg-jobs-dock-card-body">
          <div className="bg-jobs-dock-card-row">
            {job.status === 'pending' && <Badge intent="neutral">
              {job.queueReason ? t(`background.queueReason.${job.queueReason}`) : t('background.status.pending')}
            </Badge>}
            <strong title={job.label}>{job.label}</strong>
            <span className="bg-jobs-dock-card-elapsed">{elapsed}</span>
            {job.exitCode !== null ? <span className="bg-jobs-dock-card-exit">{t('background.exit', { code: job.exitCode })}</span> : null}
          </div>
          <span className="bg-jobs-dock-card-cwd" title={job.cwd}>{compactPath(job.cwd)}</span>
        </div>
      </button>
      <div className="bg-jobs-dock-card-actions">
        {isRunning ? (
          <button type="button" className="bg-jobs-dock-stop" aria-label={t('background.stopLabel', { name: job.label })} disabled={busy} onClick={(event) => { event.stopPropagation(); onStop() }}>
            <Square size={12} aria-hidden="true" /> {t('background.stop')}
          </button>
        ) : (
          <button
            type="button"
            className="bg-jobs-dock-remove"
            aria-label={t('background.removeLabel', { name: job.label })}
            title={t('background.removeTitle')}
            disabled={busy}
            onClick={(event) => { event.stopPropagation(); onRemove() }}
          >
            <Trash2 size={12} aria-hidden="true" />
          </button>
        )}
      </div>
      {expanded ? (
        <div className="bg-jobs-dock-output">
          <div className="bg-jobs-dock-output-header">
            <span>{t('background.output')}</span>
            <code>{job.command}</code>
          </div>
          {output.length > 0 ? (
            <pre>{formatOutput(output)}</pre>
          ) : (
            <EmptyState compact title={isRunning ? t('background.waitingOutput') : t('background.noOutput')} />
          )}
        </div>
      ) : null}
    </div>
  )
}

function StatusIcon({ status }: { status: BackgroundJobStatus }): ReactElement {
  switch (status) {
    case 'running': return <CircleDot size={12} className="bg-jobs-pulse status-running" aria-hidden="true" />
    case 'exited': return <Check size={12} className="status-exited" aria-hidden="true" />
    case 'failed': return <X size={12} className="status-failed" aria-hidden="true" />
    case 'killed': return <Square size={12} className="status-killed" aria-hidden="true" />
    case 'pending':
    default: return <Zap size={12} aria-hidden="true" />
  }
}

function formatDuration(start: number, end: number): string {
  const ms = end - start
  const sec = Math.max(0, Math.floor(ms / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  if (min < 60) return `${min}m ${rem.toString().padStart(2, '0')}s`
  const hr = Math.floor(min / 60)
  return `${hr}h ${(min % 60).toString().padStart(2, '0')}m`
}

function compactPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  if (parts.length <= 3) return path
  return '…' + path.slice(path.length - parts.slice(-3).join('/').length - 1)
}

function formatOutput(lines: string[]): string {
  return lines.map(stripAnsi).join('\n')
}

function stripAnsi(value: string): string {
  return value
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
}
