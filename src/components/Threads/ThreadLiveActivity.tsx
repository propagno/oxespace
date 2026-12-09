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
import { BACKGROUND_TRUST_MS } from '../../../shared/threadBackground'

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
  /** How long the running tool has been running, when it reported its start. */
  toolElapsed?: string
  /** The running tool is taking much longer than it usually does here. */
  slowTool: boolean
}

const VISIBLE_TAIL_EVENTS = new Set<ThreadEvent['type']>(['message', 'tool', 'reasoning', 'plan', 'subagent', 'request', 'approval', 'completed'])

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
    if (event.type === 'message' && event.role === 'user' && !taskNotification(event.text)) { startIndex = index; break }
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
  if (awaitingInput) {
    label = thread.status === 'approval' && !actionableRequest && signalAgeMs >= 60_000 ? t('thread:live.requestUnavailable') : t('thread:live.waitingInput')
    phase = 'waiting'
  } else if (connection?.state === 'degraded' || connection?.state === 'reconnecting') {
    label = t('thread:live.reconnecting')
    phase = 'waiting'
  } else if (background.length && !turnRunning) {
    // Lane Q: one task is named by its description; several are counted (the count is this line's alone, OXE-556).
    const only = background.length === 1 && background[0].type === 'subagent' ? background[0].prompt?.replace(/\s+/g, ' ').trim() : undefined
    label = only ? t('thread:live.waitingBackgroundNamed', { name: only }) : t('thread:live.waitingBackground', { count: background.length })
    phase = 'working'
  } else if (runningTool) {
    label = runningToolLabel(runningTool, verbose)
    phase = 'working'
  } else if (background.length) {
    const only = background.length === 1 && background[0].type === 'subagent' ? background[0].prompt?.replace(/\s+/g, ' ').trim() : undefined
    label = only ? t('thread:live.waitingBackgroundNamed', { name: only }) : t('thread:live.waitingBackground', { count: background.length })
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
    elapsed: duration(now - startedAt),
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
  const gallery = useThreadMediaGallery()
  const liveMedia = useMemo(() => {
    const items = gallery?.items
    if (!items?.length) return []
    let startIndex = -1
    for (let index = snapshot.events.length - 1; index >= 0; index--) {
      const event = snapshot.events[index]
      if (event.type === 'message' && event.role === 'user' && !taskNotification(event.text)) {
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
  // When an inline streaming Pensando… (reasoning) block is already active at the tail of the turn, avoid repeating "Analisando o pedido" directly beneath it.
  if (!isVerbose && activity.inlineReasoningActive && activity.thinkingOnly && !activity.stale && !activity.reconnecting && !activity.awaitingInput) return null
  const primaryLabel = activity.stale && !activity.awaitingInput
    ? terminalObserved
      ? t('live.resultAvailable')
      : check.observation?.state === 'running'
        ? t('live.confirmsActive')
        : check.observation?.state === 'awaiting-input'
          ? t('live.waitingProviderInput')
          : t('live.waitingConfirmed')
    : activity.label
  // Always display the continuous elapsed time of the turn (or background wait) in the primary live bar so starting a tool never jumps the main clock backward to 0s.
  const liveDuration = backgroundOnly || !isVerbose ? activity.elapsed : activity.toolElapsed
  return <section className={`thread-live-activity${activity.stale ? ' is-stale' : ''}${activity.awaitingInput ? ' is-awaiting-input' : ''}${activity.reconnecting ? ' is-reconnecting' : ''}`} data-ui="live-activity" data-mode={viewMode} data-phase={activity.phase} aria-label={t('live.label')}>
    <div className="thread-live-activity-main">
      {activity.stale || activity.awaitingInput ? <AlertCircle size={14} aria-hidden="true" /> : <OxeMotionMark size={16} phase={activity.phase === 'waiting' ? 'thinking' : activity.phase} />}
      <span role="status"><strong className={!activity.stale && !activity.awaitingInput ? 'oxe-text-shimmer' : undefined} title={backgroundOnly ? `${primaryLabel} · ${t('live.backgroundReported')}` : primaryLabel}>{primaryLabel}</strong>
        {/* Always surface a continuous live ticking clock beside the OXESpace motion mark so silent thinking periods never look frozen and tool transitions never jump backward. */}
        {liveDuration && <span className="thread-live-activity-tool"> · {liveDuration}</span>}
        {activity.slowTool && !activity.stale && <span className="thread-live-activity-slow" title={t('live.slowTitle')}>{t('live.slow')}</span>}</span>
      {/* The provider's last signal is the clock's tooltip; it is said on screen only once the turn has been silent long enough to matter (OXE-532, 60 s). */}
      {isVerbose && activity.turnRunning && <time title={`${t('live.turnTitle')} · ${activity.signalAge}`} aria-label={t('live.turnElapsed', { time: activity.elapsed })}>{t('live.turn', { time: activity.elapsed })}</time>}
      {liveMedia.length > 0 && (
        <Suspense fallback={null}>
          <LazyMediaThumbStrip items={liveMedia} />
        </Suspense>
      )}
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
