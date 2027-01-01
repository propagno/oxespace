import { ChevronRight, CircleAlert, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ThreadEvent, ThreadTurn } from '../../../shared/types/thread'
import { taskNotification } from '../../../shared/native-session-text'
import { i18n } from '../../i18n'
import { Button } from '../../ui'
import type { ThreadTurnFold } from './threadTimelineModel'
import { toolActionKind } from './ThreadActivityGroup'
import { failedTool } from './threadTurnPresentation'

/** `65 s` → `1m 5s`, the same wording as the turn footer and the reasoning label. */
export function formatTurnSeconds(seconds: number): string {
  return seconds >= 60 ? i18n.t('thread:reasoning.minutes', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 }) : i18n.t('thread:reasoning.seconds', { seconds })
}

/**
 * How long a finished turn took, and how much of it was spent waiting for the person (approvals and
 * questions, from each request's creation to its answer). Overlapping requests count once.
 */
export function turnTimes(turn: ThreadTurn | undefined, events: readonly ThreadEvent[] = []): { totalMs: number; waitedMs: number; workedMs: number } | undefined {
  if (typeof turn?.startedAt !== 'number' || typeof turn.completedAt !== 'number') return undefined
  const start = turn.startedAt, end = Math.max(start, turn.completedAt)
  const resolvedAt = new Map<string, number>()
  for (const event of events) if (event.type === 'request-resolved' && typeof event.resolvedAt === 'number') resolvedAt.set(event.id, event.resolvedAt)
  const windows = events.flatMap(event => {
    if (event.type !== 'request') return []
    const from = Math.max(start, event.request.createdAt)
    const to = Math.min(end, event.request.resolvedAt ?? resolvedAt.get(event.id) ?? end)
    return to > from ? [[from, to] as const] : []
  }).sort((a, b) => a[0] - b[0])
  let waitedMs = 0, reach = start
  for (const [from, to] of windows) {
    if (to <= reach) continue
    waitedMs += to - Math.max(from, reach)
    reach = to
  }
  const totalMs = end - start
  return { totalMs, waitedMs, workedMs: totalMs - waitedMs }
}

const KINDS = ['command', 'read', 'search', 'edit', 'other'] as const

/**
 * What a folded turn holds, said on its line (OXE-529): "2 actions · Thought 6s · 1 command · 1 read". The count comes
 * first (the turn line counts actions, AG-10 §2.2); then the thinking time and each kind of action, without zeros.
 */
export function turnFoldLabel(steps: number, work: readonly ThreadEvent[] = []): string {
  const { summary, failure } = turnFoldParts(steps, work)
  return [summary, failure].filter(Boolean).join(' · ')
}

function turnFoldParts(steps: number, work: readonly ThreadEvent[] = []) {
  const thoughtMs = work.reduce((sum, event) => sum + (event.type === 'reasoning' && typeof event.startedAt === 'number' && typeof event.completedAt === 'number' ? Math.max(0, event.completedAt - event.startedAt) : 0), 0)
  const counts = new Map<string, number>()
  let taskNotices = 0
  let failed = 0
  for (const event of work) {
    if (event.type === 'tool') {
      counts.set(toolActionKind(event.name), (counts.get(toolActionKind(event.name)) ?? 0) + 1)
      if (failedTool(event)) failed++
    } else if (event.type === 'message' && event.role === 'user' && taskNotification(event.text)) taskNotices++
  }
  const onlyOther = counts.size === 1 && counts.get('other') === steps && steps > 0
  const summary = [
    ...(steps > 0 ? [i18n.t('thread:turnTiming.actions', { count: steps })] : []),
    ...(thoughtMs >= 1_000 ? [i18n.t('thread:fold.thought', { duration: formatTurnSeconds(Math.round(thoughtMs / 1_000)) })] : []),
    ...(onlyOther ? [] : KINDS.flatMap(kind => counts.get(kind) ? [i18n.t(`thread:fold.holds.${kind}`, { count: counts.get(kind) })] : [])),
    ...(taskNotices > 0 ? [i18n.t('thread:fold.holds.backgroundTask', { count: taskNotices })] : [])
  ].join(' · ')
  return { summary, failure: failed > 0 ? i18n.t('thread:fold.failed', { count: failed }) : '' }
}

/**
 * The intermediate work of a finished turn, folded under one line so the conversation reads as questions and
 * answers. It is a real button: the expanded state is announced, and the rows reappear right below it.
 */
export function ThreadTurnFoldRow({ fold, onToggle }: { fold: ThreadTurnFold; turn?: ThreadTurn; events?: readonly ThreadEvent[]; onToggle: () => void }) {
  const { t } = useTranslation('thread')
  const { summary, failure } = turnFoldParts(fold.steps, fold.work)
  const Indicator = failure ? CircleAlert : Sparkles
  return <Button variant="ghost" size="sm" className="thread-turn-fold" aria-expanded={fold.expanded} onClick={onToggle}
    title={fold.expanded ? t('fold.hide') : t('fold.show')} data-testid="thread-turn-fold" data-ui="turn-line" data-state={fold.expanded ? 'open' : 'closed'} data-has-failure={failure ? 'true' : undefined}>
    <Indicator size={12} aria-hidden="true" className="thread-turn-fold-spark" />
    <span className="thread-turn-fold-summary" title={summary}>{summary}</span>
    {failure && <span className="thread-turn-fold-failure">{summary && ' · '}{failure}</span>}
    <ChevronRight size={13} aria-hidden="true" className="thread-turn-fold-chevron" />
  </Button>
}
