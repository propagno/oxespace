import { Button } from '../../ui'
import { useThreadFolds } from './useThreadFolds'
import { AlertCircle, Check } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ThreadEvent, ThreadTurn } from '../../../shared/types/thread'
import { threadTurnPresentation } from './threadTurnPresentation'
import { formatTurnSeconds, turnTimes } from './ThreadTurnFold'

/** A turn shorter than this, with nothing else to report, has a footer for screen readers only (OXE-534). */
export const QUIET_TURN_SECONDS = 10

/**
 * Outcome, action count, duration and model of a finished turn. On screen only when it says something new: changes,
 * a failure, a warning or a turn longer than QUIET_TURN_SECONDS. Otherwise it stays for screen readers (sr-only), so
 * a 40-turn conversation no longer draws "Finished · 1 action" forty times.
 */
export function ThreadTurnTiming({ threadId, turn, events, uncertainBackground, summarizedActions }: {
  threadId?: string; turn?: ThreadTurn; events: ThreadEvent[]; uncertainBackground?: boolean; summarizedActions?: number
}) {
  const { t } = useTranslation('thread')
  // The time spent waiting for an approval or an answer is the person's, not the agent's.
  const { expanded, toggle } = useThreadFolds(threadId ? 'timing:' + threadId : undefined)
  const key = turn?.id ?? ''
  const minimized = expanded.has(key)
  const times = turnTimes(turn, events)
  const worked = times ? Math.round(times.workedMs / 1000) : undefined, waited = times ? Math.round(times.waitedMs / 1000) : 0
  const summary = threadTurnPresentation(events)
  const status = [...events].reverse().find((event): event is Extract<ThreadEvent, { type: 'completed' }> => event.type === 'completed')?.status ?? turn?.status ?? 'interrupted'
  // A failed turn's card and a stopped turn's line (OXE-532) already say how it ended: one status line, not two.
  if ((status === 'failed' || status === 'interrupted') && events.some(event => event.type === 'completed' && event.status === status)) return null
  const warning = status === 'completed' && (uncertainBackground || summary.failedActions > 0 || summary.unconfirmedActions > 0)
  // Lane Q: background work still running is said once, on the waiting line under the conversation (ThreadLiveActivity),
  // not again here: this footer says how the turn itself ended.
  const outcome = status === 'completed'
    ? uncertainBackground ? t('activity.unconfirmed') : summary.unconfirmedActions ? t('turnTiming.uncertain') : warning ? t('turnTiming.completedWarnings') : t('turnTiming.completed')
    : status === 'failed' ? t('turnTiming.failed') : t('turnTiming.interrupted')
  const changed = events.some(event => (event.type === 'tool' || event.type === 'turn-diff') && Boolean(event.files?.length))
  const quiet = status === 'completed' && !warning && !summary.recoveredActions && !changed && (worked === undefined || worked <= QUIET_TURN_SECONDS)
  // The fold counts raw tool failures. Retries and background tasks can change that total in the footer.
  const repeated = warning && summary.failedActions > 0 && summarizedActions === summary.actionCount &&
    !summary.recoveredActions && !summary.unconfirmedActions && !uncertainBackground &&
    !events.some(event => event.type === 'subagent' && event.state === 'failed')
  const hasDetails = worked !== undefined || turn?.configuration.model || (summary.actionCount > 0 && !warning)
  return <div className={`thread-turn-timing is-${warning ? 'warning' : status}${quiet ? ' sr-only' : ''}`} data-quiet={quiet ? 'true' : undefined}>
    <span className="thread-turn-outcome">{status === 'completed' && !warning ? <Check size={12} /> : <AlertCircle size={12} />}{outcome}</span>
    {summary.recoveredActions > 0 && <span>{t('turnTiming.recovered', { count: summary.recoveredActions })}</span>}
    {!quiet && threadId && turn?.id && hasDetails && <Button variant="ghost" size="sm" type="button" className="thread-timing-toggle" aria-expanded={!minimized} onClick={() => toggle(key)}>
      {t(minimized ? 'turnTiming.expand' : 'turnTiming.collapse')}
    </Button>}
    {(!minimized || warning) && summary.actionCount > 0 && <span className={repeated ? 'sr-only' : undefined}>
      {t('turnTiming.actions', { count: summary.actionCount })}
      {summary.failedActions > 0 ? t('turnTiming.failedCount', { count: summary.failedActions }) : ''}
      {summary.unconfirmedActions > 0 ? t('turnTiming.unconfirmedCount', { count: summary.unconfirmedActions }) : ''}
    </span>}
    {!minimized && worked !== undefined && <span title={waited ? t('turnTiming.workedTitle') : undefined}>{waited ? t('turnTiming.workedWaited', { worked: formatTurnSeconds(worked), waited: formatTurnSeconds(waited) }) : formatTurnSeconds(worked)}</span>}
    {!minimized && turn?.configuration.model && <span>{turn.configuration.model}{turn.configuration.reasoningEffort ? ` · ${turn.configuration.reasoningEffort}` : ''}</span>}
  </div>
}
