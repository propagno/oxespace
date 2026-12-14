import { AlertCircle } from 'lucide-react'
import { Suspense, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { i18n } from '../../i18n'
import { Button } from '../../ui'
import { chunk, lazyFrom } from '../../lib/chunk'
import { useThreadMediaGallery } from '../Media/ThreadMediaGalleryContext'
import { OxeMotionMark } from '../Brand/OxeLogo'
import type { ThreadEvent, ThreadSnapshot } from '../../../shared/types/thread'
import { taskNotification } from '../../../shared/native-session-text'
import { useThreadStateCheck } from './useThreadStateCheck'
import { threadToolSummary } from '../../../shared/threadToolSummary'
import { useThreadViewModeStore } from '../../store/thread-view-mode.store'
import { formatLiveDuration, useLiveNow } from './liveClock'

const LazyMediaThumbStrip = lazyFrom(chunk(() => import('../Media/MediaThumbStrip')), m => m.MediaThumbStrip)

type Tool = Extract<ThreadEvent, { type: 'tool' }>
type ActivityEvent = Extract<ThreadEvent, { type: 'activity' }>

const duration = formatLiveDuration

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'fileChange'])
const GENERIC_SUMMARIES = new Set(['Open details to inspect this action', 'Waiting for your answers'])

function shortToolTarget(tool: Tool): string {
  const filePath = tool.files?.[0]?.path?.trim()
  let raw = filePath || threadToolSummary(tool).trim()
  if (!raw || GENERIC_SUMMARIES.has(raw)) return ''
  if (FILE_TOOLS.has(tool.name) || filePath) {
    const normalized = raw.replace(/\\/g, '/').replace(/\/+$/, '')
    const base = normalized.split('/').at(-1)
    if (base) raw = base
  }
  const clean = raw.replace(/\s+/g, ' ').trim()
  return clean.length > 64 ? `${clean.slice(0, 63)}…` : clean
}

function runningToolLabel(tool: Tool, verbose = true): string {
  const t = i18n.t.bind(i18n)
  const target = shortToolTarget(tool)
  if (tool.name === 'commandExecution' || tool.name === 'Bash') {
    if (verbose) return tool.detail ? t('thread:live.runningCommandDetail', { detail: threadToolSummary(tool) }) : t('thread:live.runningCommand')
    return target ? `${t('thread:live.runningACommand')} · ${target}` : t('thread:live.runningACommand')
  }
  if (tool.name === 'Read') return target ? `${t('thread:live.reading')} · ${target}` : t('thread:live.reading')
  if (tool.name === 'Grep' || tool.name === 'Glob') return target ? `${t('thread:live.searching')} · ${target}` : t('thread:live.searching')
  if (tool.name === 'fileChange' || tool.name === 'Edit' || tool.name === 'Write') return target ? `${t('thread:live.editing')} · ${target}` : t('thread:live.editing')
  const base = t('thread:live.using', { tool: tool.name })
  return target ? `${base} · ${target}` : base
}

/** A running tool is slow past three times its usual run in this conversation, and never before this. */
export const SLOW_TOOL_MIN_MS = 30_000
/** Initial preparing window before transitioning into analyzing when no explicit provider phase has arrived yet. */
export const CALM_PHASE_PREPARING_MS = 2_500
/** Calm silent window during which an active turn shows purposeful preparing/analyzing phases instead of anxious waiting copy. */
export const CALM_PHASE_SILENCE_MS = 25_000
/** Antigravity naturally spends longer thinking/running batched commands between ACP frames; avoid premature stall alarms. */
export const ANTIGRAVITY_STALE_MS = 10 * 60_000

/** The median run of earlier calls of the same tool in this conversation; null when there are none. */
export function usualToolRun(events: ThreadEvent[], name: string): number | null {
  const runs = events.filter((event): event is Tool => event.type === 'tool' && event.name === name && event.state === 'completed' && event.startedAt !== undefined && event.completedAt !== undefined)
    .map(event => event.completedAt! - event.startedAt!).filter(run => run >= 0).sort((a, b) => a - b)
  return runs.length ? runs[Math.floor(runs.length / 2)] : null
}

export { BACKGROUND_TRUST_MS } from '../../../shared/threadBackground'
import { ThreadBackgroundStop } from './ThreadBackgroundStop'
import { tailRun } from '../../store/threadStreamIdentity'
import { activeBackgroundTask, liveBackgroundCount, runningTaskTargets, threadActivity } from '../../../shared/threadBackground'

export type LiveActivityPhase = 'preparing' | 'thinking' | 'working' | 'waiting'

export interface LiveActivity {
  label: string
  /** High-level motion choreography phase for styling the live indicator without tight coupling to child props. */
  phase: LiveActivityPhase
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
  /** An inline streaming reasoning ("Thinking…") block is currently at the tail of the active turn. */
  inlineReasoningActive: boolean
  /** Provider ids of the background tasks still listed as running. */
  taskIds: string[]
  occurrences: Map<string, string>
  /** How long the running tool has been running, when it reported its start. */
  toolElapsed?: string
  /** The running tool is taking much longer than it usually does here. */
  slowTool: boolean
}

const VISIBLE_TAIL_EVENTS = new Set<ThreadEvent['type']>(['message', 'tool', 'reasoning', 'plan', 'subagent', 'request', 'approval', 'completed'])

// Text-only tail extensions cannot change the set of running tasks. Cache
// candidates, not their freshness, so an expired task still drops on time.
type BackgroundTask = Extract<ThreadEvent, { type: 'subagent' }>
const tasksByHistory = new WeakMap<object, BackgroundTask[]>()
function backgroundCandidates(events: ThreadEvent[]): BackgroundTask[] {
  const identity = tailRun(events) ?? events
  const cached = tasksByHistory.get(identity)
  if (cached) return cached
  const tasks = events.filter((event): event is BackgroundTask => event.type === 'subagent' && event.state === 'running')
  tasksByHistory.set(identity, tasks)
  return tasks
}

/** A status is evidence of a provider event or transport data, never an inferred thought. */
export function deriveThreadLiveActivity(snapshot: ThreadSnapshot, now: number, verbose = true): LiveActivity | null {
  const thread = snapshot.thread
  // A background task whose end the provider never reported would otherwise keep this panel (and
  // its clock) alive for good; after this long it is no longer shown as active.
  const candidates = backgroundCandidates(snapshot.events)
  const terminalParent = thread.status === 'interrupted' || thread.status === 'failed'
  const background = terminalParent && !liveBackgroundCount(thread, now) ? [] : candidates.filter(event => activeBackgroundTask(event, now))
  const taskCount = Math.max(background.length, liveBackgroundCount(thread, now))
  const turnRunning = thread.status === 'running' || thread.status === 'approval'
  // A paged-out task may have only a summary. A visible task with a missing
  // or expired signal must never have its lifetime renewed by that summary.
  const summaryOnly = !turnRunning && !background.length && threadActivity(thread, now, snapshot.pendingRequests?.length) === 'background'
    && (!candidates.length || Boolean(thread.background?.signals) || Boolean(snapshot.page?.hasMore))
  if (!turnRunning && !background.length && !summaryOnly) return null
  const turn = snapshot.turns?.at(-1)
  const backgroundStart = Math.min(...background.map(event => event.startedAt ?? event.signalAt!))
  // With the turn finished, the clock measures the background work, not a turn that is over.
  const startedAt = turnRunning ? turn?.startedAt ?? thread.updatedAt : Number.isFinite(backgroundStart) ? backgroundStart : thread.updatedAt
  let startIndex = -1
  for (let index = snapshot.events.length - 1; index >= 0; index--) {
    const event = snapshot.events[index]
    if (event.type === 'message' && event.role === 'user' && event.phase !== 'steer' && !taskNotification(event.text)) { startIndex = index; break }
  }
  const events = snapshot.events.slice(Math.max(0, startIndex))
  const tools = events.filter((event): event is Tool => event.type === 'tool')
  const activity = events.filter((event): event is ActivityEvent => event.type === 'activity').at(-1)
  const runningTool = [...tools].reverse().find(event => event.state === 'running')
  const awaitingInput = thread.status === 'approval' || snapshot.pendingRequests?.some(request => request.state === 'pending') || events.some(event => event.type === 'request' && event.request.state === 'pending')
  const actionableRequest = (snapshot.pendingRequests?.length ?? events.filter(event => event.type === 'request' && event.request.state === 'pending').length) > 0 || events.some(event => event.type === 'approval' && !events.some(other => other.type === 'approval-resolved' && other.id === event.id))
  const connection = thread.connection
  const lastSignal = connection?.lastNativeSignalAt && connection.lastNativeSignalAt >= startedAt ? connection.lastNativeSignalAt : undefined
  const signalAgeMs = now - (lastSignal ?? startedAt)
  const turnElapsedMs = Math.max(0, now - startedAt)
  const lastToolCompletedAt = tools.reduce((latest, tool) => (tool.completedAt !== undefined && tool.completedAt > latest ? tool.completedAt : latest), startedAt)
  const lastToolStartedAt = tools.reduce((latest, tool) => (tool.startedAt !== undefined && tool.startedAt > latest ? tool.startedAt : latest), startedAt)
  const lastActivityAt = Math.max(startedAt, lastSignal ?? startedAt, activity?.at ?? startedAt, lastToolCompletedAt, lastToolStartedAt)
  const quietMs = Math.max(0, now - lastActivityAt)
  const lastVisibleEvent = [...events].reverse().find(event => VISIBLE_TAIL_EVENTS.has(event.type))
  const inlineReasoningActive = Boolean(
    turnRunning &&
    !runningTool &&
    !awaitingInput &&
    !background.length &&
    lastVisibleEvent?.type === 'reasoning' &&
    lastVisibleEvent.completedAt === undefined &&
    lastVisibleEvent.text.trim().length > 0
  )
  const t = i18n.t.bind(i18n)
  let label = t('thread:live.waitingUpdate')
  let phase: LiveActivityPhase = 'waiting'
  if (summaryOnly) {
    label = t('thread:live.waitingBackground', { count: liveBackgroundCount(thread, now) || 1 })
    phase = 'working'
  } else if (awaitingInput) {
    label = thread.status === 'approval' && !actionableRequest && signalAgeMs >= 60_000 ? t('thread:live.requestUnavailable') : t('thread:live.waitingInput')
    phase = 'waiting'
  } else if (connection?.state === 'degraded' || connection?.state === 'reconnecting') {
    label = t('thread:live.reconnecting')
    phase = 'waiting'
  } else if (background.length && !turnRunning) {
    // Lane Q: one task is named by its description; several are counted (the count is this line's alone, OXE-556).
    const only = taskCount === 1 && background[0].type === 'subagent' ? background[0].prompt?.replace(/\s+/g, ' ').trim() : undefined
    label = only ? t('thread:live.waitingBackgroundNamed', { name: only }) : t('thread:live.waitingBackground', { count: taskCount })
    phase = 'working'
  } else if (runningTool) {
    label = runningToolLabel(runningTool, verbose)
    phase = 'working'
  } else if (background.length) {
    const only = taskCount === 1 && background[0].type === 'subagent' ? background[0].prompt?.replace(/\s+/g, ' ').trim() : undefined
    label = only ? t('thread:live.waitingBackgroundNamed', { name: only }) : t('thread:live.waitingBackground', { count: taskCount })
    phase = 'working'
  } else if (activity?.phase === 'preparing') {
    label = t('thread:live.preparing')
    phase = 'preparing'
  } else if (activity?.phase === 'connecting' && activity.summary) {
    label = activity.summary
    phase = 'waiting'
  } else if (connection?.state === 'starting' || activity?.phase === 'connecting' && connection?.state !== 'connected') {
    label = t('thread:live.connecting')
    phase = 'preparing'
  } else if (activity?.phase === 'responding' && now - activity.at < 15_000) {
    label = t('thread:live.receiving')
    phase = 'working'
  } else if (activity?.phase === 'reasoning') {
    label = t('thread:live.analyzing')
    phase = 'thinking'
  } else if (turnRunning && quietMs < CALM_PHASE_SILENCE_MS) {
    // Progressive calm phases for the first 25s of an active turn so silent thinking never drops into anxious waiting copy at 1s.
    if (turnElapsedMs < CALM_PHASE_PREPARING_MS && tools.length === 0) {
      label = t('thread:live.preparing')
      phase = 'preparing'
    } else {
      label = t('thread:live.analyzing')
      phase = 'thinking'
    }
  }
  const thinkingOnly = label === t('thread:live.analyzing')
  const toolRunMs = !awaitingInput && runningTool?.startedAt !== undefined ? now - runningTool.startedAt : undefined
  const usual = runningTool ? usualToolRun(snapshot.events, runningTool.name) : null
  const slowTool = toolRunMs !== undefined && toolRunMs >= Math.max(SLOW_TOOL_MIN_MS, (usual ?? 0) * 3)
  const isAntigravity = thread.provider === 'antigravity'
  const stale = turnRunning
    && (!awaitingInput || !actionableRequest)
    && (isAntigravity ? (!runningTool && quietMs >= ANTIGRAVITY_STALE_MS) : signalAgeMs >= 60_000)
  return {
    label,
    phase: stale ? 'waiting' : phase,
    elapsed: summaryOnly ? '' : duration(now - startedAt),
    ...(toolRunMs !== undefined ? { toolElapsed: duration(toolRunMs) } : {}),
    slowTool,
    signalAge: !turnRunning ? t('thread:live.backgroundReported') : lastSignal ? t('thread:live.lastSignal', { age: duration(signalAgeMs) }) : t('thread:live.noSignal', { age: duration(signalAgeMs) }),
    // Quiet background work is normal; only a running turn that goes silent is a doubt worth showing.
    stale,
    awaitingInput,
    actionableRequest,
    turnRunning,
    thinkingOnly,
    inlineReasoningActive,
    occurrences: new Map(background.flatMap(task => runningTaskTargets(task).map(id => [id, JSON.stringify([task.id, task.startedAt])] as const))),
    taskIds: turnRunning ? [] : Array.from(new Set(background.flatMap(runningTaskTargets))),
    reconnecting: connection?.state === 'degraded' || connection?.state === 'reconnecting'
  }
}

/**
 * The running turn's card. Its clock is the conversation's shared tick (liveClock). A turn silent for a minute offers
 * Stop and Keep waiting on the card itself (OXE-532); Keep waiting quiets the doubt for another silent minute.
 */
export function ThreadLiveActivity({ snapshot, onStop }: { snapshot: ThreadSnapshot; onStop?: () => void }) {
  const { t } = useTranslation('thread')
  // Read the same external clock used by all rows before deciding whether to subscribe.
  const at = useLiveNow(false)
  const hasTasks = backgroundCandidates(snapshot.events).some(event => activeBackgroundTask(event, at))
  const now = useLiveNow(snapshot.thread.status === 'running' || snapshot.thread.status === 'approval' ||
    threadActivity(snapshot.thread, at) === 'background' || hasTasks)
  const sessionKey = JSON.stringify([snapshot.thread.id, snapshot.thread.generation, snapshot.turns?.at(-1)?.id])
  const [hiddenKey, setHiddenKey] = useState<string | null>(null)
  const [waitingSince, setWaitingSince] = useState<{ key: string; at: number } | null>(null)
  const viewMode = useThreadViewModeStore(state => state.mode)
  const gallery = useThreadMediaGallery()
  const liveMedia = useMemo(() => {
    const items = gallery?.items
    if (!items?.length) return []
    let startIndex = -1
    for (let index = snapshot.events.length - 1; index >= 0; index--) {
      const event = snapshot.events[index]
      if (event.type === 'message' && event.role === 'user' && event.phase !== 'steer' && !taskNotification(event.text)) {
        startIndex = index
        break
      }
    }
    const activeEvents = snapshot.events.slice(Math.max(0, startIndex))
    const activeEventIds = new Set(
      activeEvents.flatMap(event => ('id' in event && typeof event.id === 'string' ? [event.id] : []))
    )
    const activeTurnId = snapshot.turns?.at(-1)?.id
    return items.filter(
      item => (item.eventId && activeEventIds.has(item.eventId)) || (activeTurnId && item.turnId === activeTurnId)
    )
  }, [gallery?.items, snapshot.events, snapshot.turns])
  const derived = deriveThreadLiveActivity(snapshot, now, viewMode === 'verbose' || viewMode === 'debug')
  const trackingKey = JSON.stringify([sessionKey, derived?.taskIds, snapshot.thread.background?.running])
  const keptWaiting = waitingSince?.key === sessionKey && now - waitingSince.at < 60_000
  const activity = derived && keptWaiting && derived.stale ? { ...derived, stale: false } : derived
  const check = useThreadStateCheck(snapshot, activity?.awaitingInput ?? false)
  const observation = check.observation?.state
  const terminal = activity?.turnRunning && (observation === 'completed' || observation === 'failed' || observation === 'interrupted')
  const isVerbose = viewMode === 'verbose' || viewMode === 'debug'
  if (!activity || activity.awaitingInput && activity.actionableRequest && !activity.stale) return null
  if (!isVerbose && activity.inlineReasoningActive && activity.thinkingOnly && !activity.stale && !activity.reconnecting && !activity.awaitingInput && !terminal) return null

  const backgroundOnly = !activity.turnRunning
  const hidden = backgroundOnly && hiddenKey === trackingKey
  const primaryLabel = terminal ? t('live.reportsState', { state: t(`live.state.${observation}`) })
    : activity.awaitingInput || activity.reconnecting || !activity.stale ? activity.label
    : check.checking ? t('live.checking')
    : observation === 'running' ? t('live.confirmsActive')
    : observation === 'awaiting-input' ? t('live.waitingInputFull')
    : t('live.waitingConfirmed')
  const needsAttention = activity.awaitingInput || observation === 'awaiting-input'
  const uncertain = activity.stale && !terminal && observation !== 'running'
  const liveDuration = backgroundOnly || !isVerbose ? activity.elapsed : activity.toolElapsed
  const canStop = snapshot.thread.capabilities?.features.subagentLifecycle?.enabled && window.oxe.thread?.stopTask
  return <section className={`thread-live-activity${uncertain ? ' is-stale' : ''}${needsAttention ? ' is-awaiting-input' : ''}${activity.reconnecting ? ' is-reconnecting' : ''}`}
    data-ui="live-activity" data-mode={viewMode} data-phase={activity.phase} aria-label={t('live.label')}>
    <div className="thread-live-activity-main">
      {!hidden && (uncertain || needsAttention || terminal ? <AlertCircle size={14} aria-hidden="true" />
        : <OxeMotionMark size={16} phase={activity.phase === 'waiting' ? 'thinking' : activity.phase} />)}
      <span role="status" aria-live={backgroundOnly ? 'off' : undefined} className={hidden ? 'sr-only' : undefined}>
        <strong className={!activity.stale && !needsAttention && !terminal && !hidden ? 'oxe-text-shimmer' : undefined}
          title={backgroundOnly ? `${primaryLabel} · ${t('live.backgroundReported')}` : primaryLabel}>{primaryLabel}</strong>
      </span>
      {!hidden && !terminal && <>
        {liveDuration && <span className="thread-live-activity-tool"> · {liveDuration}</span>}
        {activity.slowTool && !activity.stale && <span className="thread-live-activity-slow" title={t('live.slowTitle')}>{t('live.slow')}</span>}
        {isVerbose && activity.turnRunning && <time title={`${t('live.turnTitle')} · ${activity.signalAge}`} aria-label={t('live.turnElapsed', { time: activity.elapsed })}>{t('live.turn', { time: activity.elapsed })}</time>}
        {liveMedia.length > 0 && <Suspense fallback={null}><LazyMediaThumbStrip items={liveMedia} /></Suspense>}
      </>}
      {backgroundOnly && <Button variant="ghost" size="sm" aria-expanded={!hidden}
        onClick={() => setHiddenKey(hidden ? null : trackingKey)}>{t(hidden ? 'live.showBackground' : 'live.hideBackground')}</Button>}
      {backgroundOnly && !hidden && canStop && activity.taskIds.length > 0 &&
        <ThreadBackgroundStop key={sessionKey} threadId={snapshot.thread.id} ids={activity.taskIds} occurrences={activity.occurrences} />}
    </div>
    {activity.stale && !terminal && <div className="thread-live-activity-meta" data-ui="live-activity-actions">
      {observation === 'unknown' && <span>{t('live.notConfirmed')}</span>}
      {isVerbose && <span>{activity.signalAge}</span>}
      {onStop && <Button variant="secondary" size="sm" onClick={onStop}>{t('live.stopTurn')}</Button>}
      <Button variant="ghost" size="sm" onClick={() => setWaitingSince({ key: sessionKey, at: now })}>{t('live.keepWaiting')}</Button>
    </div>}
  </section>
}
