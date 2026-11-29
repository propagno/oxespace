import { AlertCircle } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { i18n } from '../../i18n'
import { Button, Spinner } from '../../ui'
import type { ThreadEvent, ThreadSnapshot } from '../../../shared/types/thread'
import { useThreadStateCheck } from './useThreadStateCheck'
import { threadToolSummary } from '../../../shared/threadToolSummary'
import { useThreadViewModeStore } from '../../store/thread-view-mode.store'
import { formatLiveDuration, useLiveNow } from './liveClock'

type Tool = Extract<ThreadEvent, { type: 'tool' }>
type ActivityEvent = Extract<ThreadEvent, { type: 'activity' }>

const duration = formatLiveDuration

function runningToolLabel(tool: Tool, verbose = true): string {
  const t = i18n.t.bind(i18n)
  if (tool.name === 'commandExecution' || tool.name === 'Bash') return verbose ? tool.detail ? t('thread:live.runningCommandDetail', { detail: threadToolSummary(tool) }) : t('thread:live.runningCommand') : t('thread:live.runningACommand')
  if (tool.name === 'Read') return t('thread:live.reading')
  if (tool.name === 'Grep' || tool.name === 'Glob') return t('thread:live.searching')
  if (tool.name === 'fileChange' || tool.name === 'Edit' || tool.name === 'Write') return t('thread:live.editing')
  return t('thread:live.using', { tool: tool.name })
}

/** A running tool is slow past three times its usual run in this conversation, and never before this. */
export const SLOW_TOOL_MIN_MS = 30_000

/** The median run of earlier calls of the same tool in this conversation; null when there are none. */
export function usualToolRun(events: ThreadEvent[], name: string): number | null {
  const runs = events.filter((event): event is Tool => event.type === 'tool' && event.name === name && event.state === 'completed' && event.startedAt !== undefined && event.completedAt !== undefined)
    .map(event => event.completedAt! - event.startedAt!).filter(run => run >= 0).sort((a, b) => a - b)
  return runs.length ? runs[Math.floor(runs.length / 2)] : null
}

export { BACKGROUND_TRUST_MS } from '../../../shared/threadBackground'
import { BACKGROUND_TRUST_MS } from '../../../shared/threadBackground'

export interface LiveActivity {
  label: string
  elapsed: string
  signalAge: string
  stale: boolean
  awaitingInput: boolean
  /** A request the person can answer is on screen: its card already says what is awaited. */
  actionableRequest: boolean
  reconnecting: boolean
  /** False once the turn is over and only background work is being waited for. */
  turnRunning: boolean
  /** The label only says the agent is thinking, which the status line above the conversation already says. */
  thinkingOnly: boolean
  /** Provider ids of the background tasks still listed as running. */
  taskIds: string[]
  /** How long the running tool has been running, when it reported its start. */
  toolElapsed?: string
  /** The running tool is taking much longer than it usually does here. */
  slowTool: boolean
}

/** A status is evidence of a provider event or transport data, never an inferred thought. */
export function deriveThreadLiveActivity(snapshot: ThreadSnapshot, now: number, verbose = true): LiveActivity | null {
  const thread = snapshot.thread
  // A background task whose end the provider never reported would otherwise keep this panel (and
  // its clock) alive for good; after this long it is no longer shown as active.
  const background = snapshot.events.filter(event => event.type === 'subagent' && event.state === 'running' && (event.startedAt === undefined || now - event.startedAt < BACKGROUND_TRUST_MS))
  const turnRunning = thread.status === 'running' || thread.status === 'approval'
  if (!turnRunning && !background.length) return null
  const turn = snapshot.turns?.at(-1)
  const backgroundStart = Math.min(...background.map(event => event.type === 'subagent' ? event.startedAt ?? now : now))
  // With the turn finished, the clock measures the background work, not a turn that is over.
  const startedAt = turnRunning ? turn?.startedAt ?? thread.updatedAt : Number.isFinite(backgroundStart) ? backgroundStart : thread.updatedAt
  let startIndex = -1
  for (let index = snapshot.events.length - 1; index >= 0; index--) {
    const event = snapshot.events[index]
    if (event.type === 'message' && event.role === 'user') { startIndex = index; break }
  }
  const events = snapshot.events.slice(Math.max(0, startIndex))
  const tools = events.filter((event): event is Tool => event.type === 'tool')
  const activity = events.filter((event): event is ActivityEvent => event.type === 'activity').at(-1)
  const runningTool = [...tools].reverse().find(event => event.state === 'running')
  const awaitingInput = thread.status === 'approval' || events.some(event => event.type === 'request' && event.request.state === 'pending')
  const actionableRequest = (snapshot.pendingRequests?.length ?? events.filter(event => event.type === 'request' && event.request.state === 'pending').length) > 0 || events.some(event => event.type === 'approval' && !events.some(other => other.type === 'approval-resolved' && other.id === event.id))
  const connection = thread.connection
  const lastSignal = connection?.lastNativeSignalAt && connection.lastNativeSignalAt >= startedAt ? connection.lastNativeSignalAt : undefined
  const signalAgeMs = now - (lastSignal ?? startedAt)
  const t = i18n.t.bind(i18n)
  let label = t('thread:live.waitingUpdate')
  if (awaitingInput) label = thread.status === 'approval' && !actionableRequest && signalAgeMs >= 60_000 ? t('thread:live.requestUnavailable') : t('thread:live.waitingInput')
  else if (connection?.state === 'degraded' || connection?.state === 'reconnecting') label = t('thread:live.reconnecting')
  else if (background.length && !turnRunning) {
    // Lane Q: one task is named by its description; several are counted (the count is this line's alone, OXE-556).
    const only = background.length === 1 && background[0].type === 'subagent' ? background[0].prompt?.replace(/\s+/g, ' ').trim() : undefined
    label = only ? t('thread:live.waitingBackgroundNamed', { name: only }) : t('thread:live.waitingBackground', { count: background.length })
  }
  else if (runningTool) label = runningToolLabel(runningTool, verbose)
  else if (activity?.phase === 'preparing') label = t('thread:live.preparing')
  else if (connection?.state === 'starting' || activity?.phase === 'connecting' && connection?.state !== 'connected') label = t('thread:live.connecting')
  else if (activity?.phase === 'responding' && now - activity.at < 15_000) label = t('thread:live.receiving')
  else if (activity?.phase === 'reasoning') label = t('thread:live.analyzing')
  const thinkingOnly = label === t('thread:live.analyzing')
  const toolRunMs = !awaitingInput && runningTool?.startedAt !== undefined ? now - runningTool.startedAt : undefined
  const usual = runningTool ? usualToolRun(snapshot.events, runningTool.name) : null
  const slowTool = toolRunMs !== undefined && toolRunMs >= Math.max(SLOW_TOOL_MIN_MS, (usual ?? 0) * 3)
  return {
    label, elapsed: duration(now - startedAt),
    ...(toolRunMs !== undefined ? { toolElapsed: duration(toolRunMs) } : {}),
    slowTool,
    signalAge: !turnRunning ? t('thread:live.backgroundReported') : lastSignal ? t('thread:live.lastSignal', { age: duration(signalAgeMs) }) : t('thread:live.noSignal', { age: duration(signalAgeMs) }),
    // Quiet background work is normal; only a running turn that goes silent is a doubt worth showing.
    stale: turnRunning && signalAgeMs >= 60_000 && (!awaitingInput || !actionableRequest),
    awaitingInput,
    actionableRequest,
    turnRunning,
    thinkingOnly,
    taskIds: turnRunning ? [] : background.flatMap(event => event.type === 'subagent' ? event.receiverThreadIds : []),
    reconnecting: connection?.state === 'degraded' || connection?.state === 'reconnecting'
  }
}

/**
 * The running turn's card. Its clock is the conversation's shared tick (liveClock). A turn silent for a minute offers
 * Stop and Keep waiting on the card itself (OXE-532); Keep waiting quiets the doubt for another silent minute.
 */
export function ThreadLiveActivity({ snapshot, onStop }: { snapshot: ThreadSnapshot; onStop?: () => void }) {
  const { t } = useTranslation('thread')
  const now = useLiveNow()
  const [stopping, setStopping] = useState(false)
  const [waitingSince, setWaitingSince] = useState<{ threadId: string; at: number } | null>(null)
  const viewMode = useThreadViewModeStore(state => state.mode)
  const derived = deriveThreadLiveActivity(snapshot, now, viewMode === 'verbose')
  const keptWaiting = waitingSince?.threadId === snapshot.thread.id && now - waitingSince.at < 60_000
  const activity = derived && keptWaiting && derived.stale ? { ...derived, stale: false } : derived
  const check = useThreadStateCheck(snapshot, activity?.awaitingInput ?? false)
  const terminalObserved = check.observation && ['completed', 'failed', 'interrupted'].includes(check.observation.state)
  const isVerbose = viewMode === 'verbose'
  // The turn is over and only the provider's background work is awaited.
  const backgroundOnly = Boolean(activity && !activity.turnRunning)
  // Waiting on a request whose card is on screen: that card is the status, a banner above it would repeat it.
  if (!activity || activity.awaitingInput && activity.actionableRequest && !activity.stale) return null
  // Raw provider telemetry (turn timer and last provider signal) stays hidden in normal mode and appears only in
  // verbose/diagnostic mode. While the agent is only thinking in normal mode, the reasoning row already says so.
  if (activity.thinkingOnly && !isVerbose && !activity.stale) return null
  const primaryLabel = activity.stale && !activity.awaitingInput
    ? terminalObserved
      ? t('live.resultAvailable')
      : check.observation?.state === 'running'
        ? t('live.confirmsActive')
        : check.observation?.state === 'awaiting-input'
          ? t('live.waitingProviderInput')
          : t('live.waitingConfirmed')
    : !isVerbose && activity.turnRunning && !activity.awaitingInput && !activity.reconnecting
      ? `${t('status.running')} · ${activity.label}`
      : activity.label
  return <section className={`thread-live-activity${activity.stale ? ' is-stale' : ''}${activity.awaitingInput ? ' is-awaiting-input' : ''}${activity.reconnecting ? ' is-reconnecting' : ''}`} data-ui="live-activity" data-mode={viewMode} aria-label={t('live.label')}>
    <div className="thread-live-activity-main">
      {activity.stale || activity.awaitingInput ? <AlertCircle size={14} aria-hidden="true" /> : <Spinner size="sm" decorative />}
      <span role="status"><strong title={backgroundOnly ? `${primaryLabel} · ${t('live.backgroundReported')}` : primaryLabel}>{primaryLabel}</strong>
        {/* Lane Q: waiting for background work is one line, its clock on it ("Waiting for 2 background tasks · 1m 33s"). */}
        {backgroundOnly && <span className="thread-live-activity-tool"> · {activity.elapsed}</span>}
        {activity.toolElapsed && <span className="thread-live-activity-tool"> · {activity.toolElapsed}</span>}
        {activity.slowTool && !activity.stale && <span className="thread-live-activity-slow" title={t('live.slowTitle')}>{t('live.slow')}</span>}</span>
      {/* The provider's last signal is the clock's tooltip; it is said on screen only once the turn has been silent long enough to matter (OXE-532, 60 s). */}
      {isVerbose && activity.turnRunning && <time title={`${t('live.turnTitle')} · ${activity.signalAge}`} aria-label={t('live.turnElapsed', { time: activity.elapsed })}>{t('live.turn', { time: activity.elapsed })}</time>}
      {backgroundOnly && activity.taskIds.length > 0 && <Button variant="ghost" size="sm" className="thread-live-activity-stop" disabled={stopping} onClick={() => {
        setStopping(true)
        void Promise.allSettled(activity.taskIds.map(taskId => window.oxe.thread?.stopTask?.(snapshot.thread.id, taskId))).finally(() => setStopping(false))
      }}>{stopping ? t('live.stopping') : t('live.stopWaiting')}</Button>}
    </div>
    {activity.stale && !terminalObserved && <div className="thread-live-activity-meta">{isVerbose && <span>{activity.signalAge}</span>}<span>{t('live.mayBeActive')}</span></div>}
    {activity.stale && activity.turnRunning && !terminalObserved && <div className="thread-live-activity-meta" data-ui="live-activity-actions">
      {onStop && <Button variant="secondary" size="sm" onClick={onStop}>{t('live.stopTurn')}</Button>}
      <Button variant="ghost" size="sm" onClick={() => setWaitingSince({ threadId: snapshot.thread.id, at: now })}>{t('live.keepWaiting')}</Button>
    </div>}
    {activity.stale && <div className="thread-live-activity-meta" role="status">
      {check.checking ? <span>{t('live.checking')}</span> : check.observation && <span>{check.observation.state === 'running' ? t('live.confirmsActiveFull') : check.observation.state === 'awaiting-input' ? t('live.waitingInputFull') : check.observation.state === 'completed' || check.observation.state === 'failed' || check.observation.state === 'interrupted' ? t('live.reportsState', { state: t(`live.state.${check.observation.state}`) }) : t('live.notConfirmed')}</span>}
    </div>}
  </section>
}
