import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { DelegationState, DelegationTask, DelegationTaskDetails } from '../../../shared/types/delegation'
import { Badge, Button, LoadingState, Notice, TextField, type Intent } from '../../ui'
import { formatDateTime } from '../../utils/formatTime'
import { humanizeError } from '../../utils/humanizeError'

const KNOWN_STATES = new Set<DelegationState>([
  'preparing', 'starting', 'accepted', 'blocked', 'interrupted', 'failed', 'review', 'approved', 'cancelled'
])

const KNOWN_RECEIPT_STAGE_LIST = [
  'requested', 'queued', 'checkout-ready', 'worktree-verified', 'pane-prepared',
  'launch-requested', 'thread-created', 'execution-registered', 'agent-started',
  'submitted-for-review', 'approved', 'cancelled', 'failed', 'resumed'
] as const
type KnownReceiptStage = (typeof KNOWN_RECEIPT_STAGE_LIST)[number]
const KNOWN_RECEIPT_STAGES = new Set<string>(KNOWN_RECEIPT_STAGE_LIST)
const isKnownReceiptStage = (value: string): value is KnownReceiptStage => KNOWN_RECEIPT_STAGES.has(value)

const KNOWN_TIMELINE_KIND_LIST = [
  'created', 'origin-message', 'agent-message', 'session-observed', 'worktree-provision',
  'origin-reconnected', 'origin-takeover-refused', 'adopted', 'cancel', 'resume',
  'retry', 'approve', 'new-session'
] as const
type KnownTimelineKind = (typeof KNOWN_TIMELINE_KIND_LIST)[number]
const KNOWN_TIMELINE_KINDS = new Set<string>(KNOWN_TIMELINE_KIND_LIST)
const isKnownTimelineKind = (value: string): value is KnownTimelineKind => KNOWN_TIMELINE_KINDS.has(value)

const PROVIDER_LABELS: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  'builtin-agent-claude': 'Claude',
  'builtin-agent-codex': 'Codex',
  'builtin-agent-antigravity': 'Antigravity',
  'claude-builtin': 'Claude',
  'codex-builtin': 'Codex',
  'antigravity-builtin': 'Antigravity'
}

const FOLLOW_UP_STATES = new Set<string>(['preparing', 'starting', 'provisioning', 'running', 'accepted', 'blocked', 'review'])

export function normalizeDelegationState(state: string): DelegationState {
  if (state === 'provisioning') return 'preparing'
  if (state === 'running' || state === 'executing') return 'accepted'
  return KNOWN_STATES.has(state as DelegationState) ? (state as DelegationState) : 'preparing'
}

export function delegationStateIntent(state: string): Intent {
  switch (normalizeDelegationState(state)) {
    case 'approved': return 'success'
    case 'review': return 'attention'
    case 'accepted':
    case 'starting':
    case 'preparing': return 'info'
    case 'blocked':
    case 'interrupted': return 'warning'
    case 'failed': return 'danger'
    case 'cancelled': return 'neutral'
  }
}

export function formatDelegationAgent(task: Pick<DelegationTask, 'agentProfileId' | 'nativeSession'>): string {
  const provider = task.nativeSession?.provider?.trim().toLowerCase()
  if (provider && PROVIDER_LABELS[provider]) return PROVIDER_LABELS[provider]
  const raw = (task.agentProfileId ?? '').trim()
  const lower = raw.toLowerCase()
  if (PROVIDER_LABELS[lower]) return PROVIDER_LABELS[lower]
  const stripped = lower.replace(/^builtin-agent-/, '').replace(/-builtin$/, '')
  if (PROVIDER_LABELS[stripped]) return PROVIDER_LABELS[stripped]
  if (!raw) return 'Agent'
  const cleaned = raw.replace(/^builtin-agent-/i, '').replace(/-builtin$/i, '').replace(/[-_]+/g, ' ').trim()
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : raw
}

type StepKey = 'preparing' | 'worktree' | 'running' | 'review' | 'approved'
type StepStatus = 'done' | 'active' | 'paused' | 'failed' | 'pending'

const STEP_KEYS: readonly StepKey[] = ['preparing', 'worktree', 'running', 'review', 'approved']

function computeStepStatuses(state: string, hasWorktree: boolean): StepStatus[] {
  const normalized = normalizeDelegationState(state)
  if (normalized === 'approved') return ['done', 'done', 'done', 'done', 'done']
  if (normalized === 'review') return ['done', 'done', 'done', 'active', 'pending']
  if (normalized === 'accepted') return ['done', 'done', 'active', 'pending', 'pending']
  if (normalized === 'starting') {
    return hasWorktree ? ['done', 'done', 'active', 'pending', 'pending'] : ['done', 'active', 'pending', 'pending', 'pending']
  }
  if (normalized === 'preparing') return ['active', 'pending', 'pending', 'pending', 'pending']
  const halt: StepStatus = normalized === 'failed' ? 'failed' : 'paused'
  return hasWorktree ? ['done', 'done', halt, 'pending', 'pending'] : ['done', halt, 'pending', 'pending', 'pending']
}

export function DelegationStepper({ state, hasWorktree = false }: { state: string; hasWorktree?: boolean }): ReactElement {
  const { t } = useTranslation('code')
  const statuses = computeStepStatuses(state, hasWorktree)
  return (
    <ol className="delegated-stepper" data-ui="delegation-stepper" aria-label={t('delegated.title')}>
      {STEP_KEYS.map((key, index) => {
        const status = statuses[index]
        return (
          <li
            key={key}
            className="delegated-step"
            data-step={key}
            data-step-status={status}
            aria-current={status === 'active' ? 'step' : undefined}
          >
            <span className="delegated-step-dot" aria-hidden="true" />
            <span className="delegated-step-label">{t(`delegated.steps.${key}`)}</span>
          </li>
        )
      })}
    </ol>
  )
}

interface TimelineEntry {
  consumed?: boolean
  cursor?: number
  id: string
  kind: string
  text: string
  createdAt: number
}

export function DelegationTaskTimeline({ scopeId, task, open, onUpdated }: {
  scopeId: string
  task: DelegationTask
  open: boolean
  onUpdated?: () => void
}): ReactElement {
  const { t } = useTranslation('code')
  const [details, setDetails] = useState<DelegationTaskDetails | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const inFlight = useRef(false)
  const [sendError, setSendError] = useState('')
  const [localEvents, setLocalEvents] = useState<TimelineEntry[]>([])
  const [refreshTick, setRefreshTick] = useState(0)

  useEffect(() => {
    if (!open || !scopeId) return
    return window.oxe?.delegation?.onChanged?.(event => {
      if (event.workspaceId === scopeId && event.taskId === task.id) setRefreshTick(value => value + 1)
    })
  }, [open, scopeId, task.id])

  useEffect(() => {
    if (!open || !scopeId || !window.oxe?.delegation?.details) return
    let active = true
    setLoading(true)
    void window.oxe.delegation.details(scopeId, task.id)
      .then(result => {
        if (!active) return
        setDetails(result)
        setLoadError('')
      })
      .catch(cause => {
        if (active) setLoadError(humanizeError(cause))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [open, scopeId, task.id, task.updatedAt, refreshTick])

  const entries = useMemo<TimelineEntry[]>(() => {
    const out: TimelineEntry[] = []
    const checkpointCursors = new Set<number>()
    if (details) {
      for (const cp of details.checkpoints ?? []) {
        checkpointCursors.add(cp.cursor)
        out.push({ id: `cp-${cp.cursor}`, kind: 'checkpoint', text: cp.text, createdAt: cp.createdAt })
      }
      const seen = new Set<number>()
      for (const ev of details.events ?? []) {
        if ((ev.taskId && ev.taskId !== task.id) || seen.has(ev.cursor)) continue
        seen.add(ev.cursor)
        if (ev.kind === 'checkpoint' && checkpointCursors.has(ev.cursor)) continue
        out.push({ id: `ev-${ev.cursor}`, kind: ev.kind, consumed: ev.consumed, cursor: ev.cursor, text: ev.text, createdAt: ev.createdAt })
      }
      for (const [index, rec] of (details.receipts ?? []).entries()) {
        out.push({ id: `rc-${rec.stage}-${rec.createdAt}-${index}`, kind: 'receipt', text: rec.stage, createdAt: rec.createdAt })
      }
    }
    // Match each immediate echo once. Sending the same instruction twice is legitimate.
    const pending = [...localEvents]
    for (const entry of out) {
      if (entry.kind !== 'origin-message') continue
      const match = pending.findIndex(local => local.text === entry.text && entry.createdAt >= local.createdAt)
      if (match >= 0) pending.splice(match, 1)
    }
    out.push(...pending)
    return out.sort((a, b) => a.createdAt - b.createdAt)
  }, [details, localEvents, task.id])

  const labelKind = (kind: string): string => {
    if (kind === 'checkpoint') return t('delegated.sourceKind.checkpoint')
    if (kind === 'receipt') return t('delegated.timeline.receipt')
    if (KNOWN_STATES.has(kind as DelegationState)) return t(`delegated.states.${kind as DelegationState}`)
    if (isKnownTimelineKind(kind)) return t(`delegated.timeline.kinds.${kind}`)
    return kind
  }

  const labelEntryText = (entry: TimelineEntry): string => {
    if (entry.kind === 'receipt' && isKnownReceiptStage(entry.text)) {
      return t(`delegated.timeline.stages.${entry.text}`)
    }
    return entry.text
  }

  const canFollowUp = !(task.state === 'preparing' && task.admission) && FOLLOW_UP_STATES.has(task.state as string)
  const diff = details?.diffSummary

  const handleSend = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmed = draft.trim()
    if (!canFollowUp || !trimmed || inFlight.current || !window.oxe?.delegation?.message) return
    const started = Date.now()
    inFlight.current = true
    setSending(true)
    setSendError('')
    try {
      await window.oxe.delegation.message(scopeId, task.id, trimmed)
      setDraft('')
      setLocalEvents(prev => [...prev, { id: `local-${Date.now()}`, kind: 'origin-message', text: trimmed, createdAt: started }])
      setRefreshTick(n => n + 1)
      onUpdated?.()
    } catch (cause) {
      setSendError(humanizeError(cause))
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }

  return (
    <div className="delegated-timeline-section">
      {diff && (diff.filesChanged > 0 || diff.insertions > 0 || diff.deletions > 0 || diff.summary) ? (
        <div className="delegated-diff-row">
          <Badge intent="info" data-ui="delegation-diff">
            +{diff.insertions} / -{diff.deletions}
            {diff.filesChanged > 0 ? ` · ${t('search.files', { count: diff.filesChanged })}` : ''}
          </Badge>
        </div>
      ) : null}

      {open ? (
        <div className="delegated-timeline">
          <h4>{t('delegated.timelineTitle')} {entries.length > 0 && <Badge>{entries.length}</Badge>}</h4>
          {loading && !details ? <LoadingState label={t('delegated.loading')} /> : null}
          {loadError ? <Notice intent="danger">{loadError}</Notice> : null}
          {entries.length > 0 ? (
            <ul className="delegated-timeline-list">
              {entries.map(entry => (
                <li key={entry.id} className="delegated-timeline-item">
                  <div className="delegated-event-heading">
                    <strong>{labelKind(entry.kind)}</strong>
                    <time>{formatDateTime(entry.createdAt)}</time>
                  </div>
                  {(entry.kind === 'origin-message' || entry.kind === 'agent-message') && (
                    <small title={t('delegated.timeline.deliveryHint', { id: task.id })}>
                      {t(entry.kind === 'origin-message' ? 'delegated.timeline.toAgent' : 'delegated.timeline.toOrigin', {
                        agent: formatDelegationAgent(task) + ' · ' + task.id.slice(0, 8)
                      })} · {entry.cursor === undefined ? t('delegated.timeline.submitted') : t('delegated.timeline.recorded', { cursor: entry.cursor })}
                      {entry.consumed === true && <> · {t('delegated.timeline.acknowledged')}</>}
                    </small>
                  )}
                  <span>{labelEntryText(entry)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {canFollowUp ? (
        <form className="delegated-followup-form" onSubmit={event => { void handleSend(event) }}>
          <TextField
            value={draft}
            onChange={event => setDraft(event.target.value)}
            placeholder={t('delegated.followUpPlaceholder')}
            aria-label={t('delegated.followUpPlaceholder')}
            disabled={sending}
          />
          <Button type="submit" variant="secondary" size="sm" disabled={sending || !draft.trim()}>
            {t('delegated.followUpSend')}
          </Button>
        </form>
      ) : null}
      {sendError ? <Notice intent="danger">{sendError}</Notice> : null}
    </div>
  )
}
