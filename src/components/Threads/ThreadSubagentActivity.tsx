import { useState } from 'react'
import { Bot, ChevronRight, Square, TerminalSquare } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ThreadEvent } from '../../../shared/types/thread'
import { Button, StatusSignal, type SignalState } from '../../ui'
import { SubagentResultCard } from './SubagentResultCard'
import { formatLiveDuration, useLiveNow } from './liveClock'
import './ThreadSubagentActivity.css'

type SubagentEvent = Extract<ThreadEvent, { type: 'subagent' }>
type AgentStatus = SubagentEvent['agents'][number]['status']

function agentSignal(status: AgentStatus | SubagentEvent['state']): SignalState {
  if (status === 'running') return 'working'
  if (status === 'completed') return 'done'
  if (status === 'failed') return 'failed'
  if (status === 'interrupted') return 'interrupted'
  return 'waiting'
}

const ACTIONS = new Set(['spawnAgent', 'sendInput', 'sendMessage', 'followupTask', 'resumeAgent', 'interruptAgent', 'closeAgent', 'wait', 'listAgents'])
/** A title this long or with a line break is cut on the row; the whole text is under Instructions. */
const TITLE_MAX = 96

/** The provider's kind of background work, in words: never its raw id (OXE lane Q). */
export function subagentKindLabel(event: Pick<SubagentEvent, 'action'>, t: (key: string) => string): string {
  if (ACTIONS.has(event.action)) return t(`subagent.actions.${event.action}`)
  if (event.action === 'Background command') return t('subagent.kind.command')
  if (event.action === 'Background agent') return t('subagent.kind.agent')
  return event.action
}

/** What the row says first: the task's own description, else its kind. */
export function subagentTitle(event: Pick<SubagentEvent, 'action' | 'prompt'>, t: (key: string) => string): string {
  const description = event.prompt?.replace(/\s+/g, ' ').trim()
  return description || subagentKindLabel(event, t)
}

/** How long it ran (finished) or has been running (live), from the provider's own times. */
function useElapsed(event: SubagentEvent): string | undefined {
  const live = event.state === 'running' && event.startedAt !== undefined
  const now = useLiveNow(live)
  if (event.startedAt === undefined) return undefined
  if (event.completedAt !== undefined && event.completedAt >= event.startedAt) return formatLiveDuration(event.completedAt - event.startedAt)
  return live ? formatLiveDuration(now - event.startedAt) : undefined
}

/**
 * One background task (a provider subagent or background command) as one quiet row, the way tool calls read: status
 * signal, the task's description, its kind, its time and one state word; output and instructions open inline below.
 * Several agents of one event (Codex spawn/wait) are listed under the row, each with its own signal, joined by a
 * tree connector.
 */
export function ThreadSubagentActivity({
  event,
  compact = false,
  onStop,
  stopping = false,
  onOpenAgent,
  awaitingYou = false
}: {
  event: SubagentEvent
  compact?: boolean
  onStop?: () => void
  stopping?: boolean
  onOpenAgent?: (threadId: string) => void
  /** OXE-585: the task's own prompt is open in the conversation; the row says it waits for the person. */
  awaitingYou?: boolean
}) {
  const { t } = useTranslation('thread')
  const tr = t as unknown as (key: string, options?: Record<string, unknown>) => string
  const kind = subagentKindLabel(event, tr)
  const title = subagentTitle(event, tr)
  const elapsed = useElapsed(event)
  const many = event.agents.length > 1 || (!event.agents.length && event.receiverThreadIds.length > 1)
  const single = event.agents.length === 1 ? event.agents[0] : undefined
  const output = single?.message?.trim()
  const prompt = event.prompt?.trim()
  const longPrompt = Boolean(prompt && (prompt.length > TITLE_MAX || /\n/.test(prompt)))
  const config = [event.model, event.reasoningEffort].filter((value): value is string => Boolean(value)).join(' · ')
  const durationMs = event.startedAt !== undefined && event.completedAt !== undefined && event.completedAt >= event.startedAt ? event.completedAt - event.startedAt : undefined
  const metrics = [event.model, event.reasoningEffort].filter((value): value is string => Boolean(value))
  const waiting = awaitingYou && event.state === 'running'
  const state = waiting ? t('live.waitingInput') : t(`subagent.status.${event.state}`)
  const Icon = event.action === 'Background command' ? TerminalSquare : Bot
  const stop = onStop && event.state === 'running'
  // Only what is not already on the row opens below it.
  const hasBody = many || Boolean(output) || longPrompt || Boolean(config) || Boolean(onOpenAgent && single) || event.receiverThreadIds.length > 0

  return <article className={`thread-task${compact ? ' is-compact' : ''}${stop ? ' has-stop' : ''}`} data-ui="subagent-activity" data-state={event.state}>
    {/* Several agents of one event are the content itself: their list starts open. */}
    <details className="thread-task-row" open={many || undefined}>
      <summary title={prompt || undefined} aria-label={`${title} · ${kind} · ${state}${elapsed ? ` · ${elapsed}` : ''}`}>
        {many ? <Icon size={14} aria-hidden="true" className="thread-task-icon" /> : <StatusSignal state={waiting ? 'needs-you' : agentSignal(event.state)} label={state} size={14} />}
        <span className="thread-task-main"><span className="thread-task-title">{title}</span>{title !== kind && <span className="thread-task-kind">{kind}</span>}</span>
        {elapsed && <time className="thread-task-elapsed">{elapsed}</time>}
        {/* A running task's state is its spinner; a finished one says how it ended, in one quiet word. */}
        {(event.state !== 'running' || waiting) && <span className={`thread-task-state is-${waiting ? 'waiting' : event.state}`}>{state}</span>}
        {hasBody && <ChevronRight size={14} aria-hidden="true" className="thread-task-chevron" />}
      </summary>
      {hasBody && <div className="thread-task-body">
        {config && <p className="thread-task-meta">{config}</p>}
        {many && <ul className="thread-task-agents">{(event.agents.length ? event.agents : event.receiverThreadIds.map(threadId => ({ threadId, status: 'unknown' as AgentStatus, message: undefined }))).map(agent => (
          <li key={agent.threadId}>
            <svg data-ui="subagent-connector" className="thread-task-connector" viewBox="0 0 12 24" width="12" height="24" aria-hidden="true"><path d="M2 0 V12 Q2 16 6 16 H12" fill="none" stroke="currentColor" strokeWidth="1" /></svg>
            {agent.status === 'completed' || agent.status === 'failed'
              ? <SubagentResultCard agentId={agent.threadId} status={agent.status === 'failed' ? 'failed' : 'done'} output={agent.message} durationMs={durationMs} metrics={metrics} collapsibleOutput flat
                onOpenConversation={onOpenAgent ? () => onOpenAgent(agent.threadId) : undefined} />
              : <span className="thread-task-agent">
                <StatusSignal state={agentSignal(agent.status)} label={t(`subagent.state.${agent.status}`)} size={14} />
                <span className="thread-task-agent-id" title={agent.threadId}>{agent.threadId}</span>
                {agent.message && <span className="thread-task-agent-note">{agent.message}</span>}
              </span>}
          </li>
        ))}</ul>}
        {!many && output && <div className="thread-task-section"><span className="thread-task-label">{t('subagent.output')}</span><p className="thread-task-output">{output}</p></div>}
        {!many && !output && <p className="thread-task-meta">{event.state === 'running' ? t('subagent.result.runningSummary') : t('subagent.result.noOutput')}</p>}
        {longPrompt && <div className="thread-task-section"><span className="thread-task-label">{t('subagent.instructions')}</span><p className="thread-task-output">{prompt}</p></div>}
        {!many && single && onOpenAgent && <Button variant="ghost" size="sm" className="thread-task-open" onClick={() => onOpenAgent(single.threadId)}>{t('subagent.result.openConversation')}</Button>}
        {/* The provider's id stays reachable for support, last and quiet, never as the row's name. */}
        {!many && event.receiverThreadIds[0] && <p className="thread-task-id">{t('subagent.taskId', { id: event.receiverThreadIds[0] })}</p>}
      </div>}
    </details>
    {stop && <Button variant="ghost" size="sm" className="thread-task-stop" aria-label={t('subagent.stopLabel', { label: kind })} title={t('subagent.stopTitle')} disabled={stopping} icon={<Square size={10} aria-hidden="true" />} onClick={onStop}>{t('subagent.stop')}</Button>}
  </article>
}

const FINISHED_PREVIEW_LIMIT = 10

/** The background panel's list: running tasks first, then finished ones, newest first, as the same rows. */
export function ThreadBackgroundTaskList({ events, onStop, stoppingId, onOpenAgent }: { events: SubagentEvent[]; onStop?: (event: SubagentEvent) => void; stoppingId?: string; onOpenAgent?: (threadId: string) => void }) {
  const { t } = useTranslation('thread')
  const [showAllFinished, setShowAllFinished] = useState(false)
  const newest = (a: SubagentEvent, b: SubagentEvent) => (b.startedAt ?? 0) - (a.startedAt ?? 0)
  const running = events.filter(event => event.state === 'running').sort(newest)
  const finished = events.filter(event => event.state !== 'running').sort(newest)
  const visibleFinished = showAllFinished ? finished : finished.slice(0, FINISHED_PREVIEW_LIMIT)
  const hiddenFinishedCount = Math.max(0, finished.length - visibleFinished.length)
  const groups = [
    { id: 'running' as const, items: running, total: running.length },
    { id: 'finished' as const, items: visibleFinished, total: finished.length }
  ].filter(group => group.total > 0)
  return <div className="thread-task-list" data-ui="background-tasks">
    {groups.map(group => <section key={group.id} className="thread-task-group" data-group={group.id} aria-label={t(`subagent.groups.${group.id}`)}>
      <h4>{t(`subagent.groups.${group.id}`)}<small>{group.total}</small></h4>
      <div className="thread-task-group-rows">
        {group.items.map(event => <ThreadSubagentActivity key={event.id} event={event} onStop={onStop ? () => onStop(event) : undefined} stopping={stoppingId === event.id} onOpenAgent={onOpenAgent} />)}
      </div>
      {group.id === 'finished' && finished.length > FINISHED_PREVIEW_LIMIT && (
        <Button variant="ghost" size="sm" className="thread-task-more" onClick={() => setShowAllFinished(prev => !prev)}>
          {hiddenFinishedCount > 0 ? t('subagent.showMoreFinished', { count: hiddenFinishedCount }) : t('subagent.showLessFinished')}
        </Button>
      )}
    </section>)}
  </div>
}
