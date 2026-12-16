import { acceptsCompletion, acceptsTurnId, boundedText } from '../../../../../shared/threadExecution'
import { streamBoundary, streamMessageIndex } from '../../../../../shared/threadStreaming'
/**
 * The Thread event reducer: how one provider event changes a conversation.
 *
 * It mutates the snapshot it is given (the orchestrator owns the cached copy)
 * and returns *what else must happen* as data — ownership changes, operation
 * transitions, finalisation, persistence — instead of doing it. Everything with
 * an outside dependency (the request registry, the session supervisor, the
 * adapter, the clock) is either passed in through `ReduceContext` or emitted as
 * an effect, so the transition itself is deterministic and unit-testable.
 *
 * Extracted verbatim from ThreadOrchestrator.applyEvent; the golden suite
 * (tests/integration/thread-kernel-golden.test.ts) pins the behaviour.
 */
import type { ThreadEvent, ThreadRequest, ThreadSnapshot } from '../../../../../shared/types/thread'
import type { ThreadHistoryWriteOptions } from '../thread-history'
import { isTerminalToolState, nextToolState } from './tool-call-machine'

type TurnStatus = 'completed' | 'interrupted' | 'failed'
type OperationState = 'acknowledged' | 'running' | 'completed' | 'cancelled' | 'failed'

export type KernelEffect =
  | { kind: 'busy-add' }
  | { kind: 'busy-delete' }
  | { kind: 'finalizing-add' }
  | { kind: 'operation'; operationId: string; state: OperationState; error?: string }
  | { kind: 'refresh-capabilities' }
  /** Runs after the save, on a microtask, like the original queueMicrotask calls. */
  | { kind: 'finalize'; status: TurnStatus; turnId?: string; captureDiff: boolean }
  | { kind: 'drain' }
  | { kind: 'refresh-context' }
  | { kind: 'memory-event' }

export interface InvalidatedRequest {
  id: string
  state: ThreadRequest['state']
  resolvedAt?: number
}

export interface ReduceContext {
  now(): number
  /** Open requests for this generation, read after any settle the caller already applied. */
  pendingRequestCount(): number
  /** Requests the caller invalidated because the turn ended (only for `completed`). */
  invalidated: InvalidatedRequest[]
  /** A pre-turn working-tree baseline exists (only for `completed`). */
  needsVerifiedDiff: boolean
  /** A file checkpoint is open for the ending turn (only for `completed`). */
  needsCheckpoint: boolean
}

export interface ReduceResult {
  /** Persistence for this transition; null when nothing is saved. */
  save: ThreadHistoryWriteOptions | null
  /** Effects to run before persisting (they may mutate the snapshot or history). */
  before: KernelEffect[]
  /** Effects to run after persisting. */
  after: KernelEffect[]
}

/** Handles every event except the metadata/connection ones the orchestrator keeps. */
function isAutoDecidedRequest(request: { policy?: { decision: 'allow' | 'deny' | 'ask' }; availableDecisions?: string[] }): boolean {
  const decision = request.policy?.decision
  if (!decision || decision === 'ask') return false
  const mapped = decision === 'allow' ? 'accept' : 'decline'
  return !request.availableDecisions || request.availableDecisions.includes(mapped)
}

function hasAutoDecidedRequest(events: readonly ThreadEvent[], id: string): boolean {
  for (let i = events.length - 1; i >= 0; i--) {
    const entry = events[i]
    if (entry.type === 'request' && entry.id === id) return isAutoDecidedRequest(entry.request)
  }
  return false
}

export function reduceThreadEvent(snapshot: ThreadSnapshot, source: ThreadEvent, ctx: ReduceContext): ReduceResult {
  // Bound only the projection. The source event remains available to history readers.
  const event = source.type === 'message' && source.role === 'assistant'
    ? { ...source, ...boundedText(source.text, source.originalLength) } : source
  const before: KernelEffect[] = []
  const after: KernelEffect[] = []

  if (event.type === 'continuation-started') {
    if (snapshot.events.some(item => item.type === 'activity' && item.id === event.id)) return { save: null, before, after }
    if (snapshot.turns?.at(-1)?.status !== 'running') {
      snapshot.turns ??= []
      snapshot.turns.push({ id: event.id, sequence: snapshot.turns.length + 1, startedAt: event.at, status: 'running', configuration: { model: snapshot.thread.model, access: snapshot.thread.access, reasoningEffort: snapshot.thread.reasoningEffort } })
      snapshot.thread.status = 'running'
      before.push({ kind: 'busy-add' })
    }
    snapshot.events.push({ type: 'activity', id: event.id, phase: 'responding', at: event.at, summary: 'The provider is continuing after background activity.' })
    return { save: { eventsFrom: snapshot.events.length - 1 }, before, after }
  }

  const activeTurn = snapshot.turns?.at(-1)
  const operationId = activeTurn?.operationId

  const ignore = { save: null, before, after }
  if (event.type === 'plan' && event.revision !== undefined && (!Number.isSafeInteger(event.revision) || event.revision < 0)) return ignore
  if ('turnId' in event && event.turnId && !acceptsTurnId(snapshot, event.turnId)) {
    // A background agent may still finish in its original row. Never append
    // an orphan or advance the operation that happens to be running now.
    if (event.type !== 'subagent') return ignore
    const index = snapshot.events.findIndex(item =>
      item.type === 'subagent' && item.id === event.id && item.turnId === event.turnId)
    const owner = snapshot.events[index]
    if (owner?.type !== 'subagent' || (owner.state !== 'running' && owner.state !== 'unknown')) return ignore
    snapshot.events[index] = event
    return { save: { eventsFrom: index }, before, after }
  }
  if (event.type === 'completed' && !acceptsCompletion(snapshot, event)) {
    // Legacy histories can contain consecutive results without turn records. When
    // projecting those, a distinct result supersedes the previous summary.
    // Live delivery is gated by acceptsCompletion in the orchestrator before
    // entering the reducer, including for providers without native IDs.
    const previous = snapshot.events.at(-1)
    if (activeTurn || event.turnId || previous?.type !== 'completed' || previous.turnId || previous.status === event.status) return ignore
  }
  if (event.type === 'turn-accepted') {
    if (!acceptsTurnId(snapshot, event.nativeTurnId)) return ignore
    // ACP reports local dispatch before session/prompt resolves. Only the
    // app-server acknowledgement confirms provider receipt.
    const milestone = snapshot.thread.provider === 'codex' ? 'acceptedAt' : 'dispatchedAt'
    if (activeTurn?.nativeId === event.nativeTurnId) {
      // A tool can bind the native id before the acknowledgement arrives.
      if (activeTurn.status !== 'running' || activeTurn[milestone] !== undefined) return ignore
      activeTurn[milestone] = event.at
      return { save: { eventsFrom: snapshot.events.length }, before, after }
    }
    if (activeTurn?.status !== 'running') return { save: null, before, after }
    activeTurn.nativeId = event.nativeTurnId
    activeTurn[milestone] ??= event.at
    delete snapshot.thread.providerObservation
    delete snapshot.thread.lastFailureCode
    if (operationId) before.push({ kind: 'operation', operationId, state: 'acknowledged' })
    after.push({ kind: 'memory-event' })
    return { save: { eventsFrom: snapshot.events.length }, before, after }
  }

  let eventsFrom = snapshot.events.length
  if (event.type === 'request-resolved' && event.state !== 'pending') {
    const requestIndex = snapshot.events.findIndex(value => value.type === 'request' && value.id === event.id)
    const request = requestIndex >= 0 ? snapshot.events[requestIndex] : undefined
    if (request?.type === 'request') {
      if (request.request.state !== 'pending' && request.request.state !== event.state) return ignore
      request.request.state = event.state
      request.request.resolution = event.resolution ?? 'unknown'
      request.request.resolvedAt = event.resolvedAt ?? ctx.now()
    }
    if (requestIndex >= 0) eventsFrom = Math.min(eventsFrom, requestIndex)
  }
  if (activeTurn?.status === 'running' && !activeTurn.nativeId && (event.type === 'tool' || event.type === 'subagent' || event.type === 'turn-diff' || event.type === 'plan') && event.turnId && event.turnId !== activeTurn.id) activeTurn.nativeId = event.turnId

  if (event.type === 'failure-details') {
    const completedIndex = snapshot.events.findIndex(value => value.type === 'completed' && value.failure?.id === event.id)
    const completed = completedIndex >= 0 ? snapshot.events[completedIndex] : undefined
    if (completed?.type !== 'completed' || !completed.failure) return { save: null, before, after }
    completed.failure = { ...completed.failure, ...(event.usage ? { usage: event.usage } : {}), usageUnavailable: event.usageUnavailable }
    eventsFrom = Math.min(eventsFrom, completedIndex)
  } else if (event.type === 'configuration') {
    if (event.model !== undefined) snapshot.thread.model = event.model
    if (event.reasoningEffort !== undefined) snapshot.thread.reasoningEffort = event.reasoningEffort
    if (event.access !== undefined) snapshot.thread.access = event.access
    if (event.networkAccess !== undefined) snapshot.thread.networkAccess = event.networkAccess
    if (event.approvalPolicy !== undefined) snapshot.thread.approvalPolicy = event.approvalPolicy
    if (event.hooksEnabled !== undefined) snapshot.thread.hooksEnabled = event.hooksEnabled
    if (event.mode !== undefined) snapshot.thread.mode = event.mode
    if (activeTurn?.status === 'running') Object.assign(activeTurn.configuration, { ...(event.model !== undefined ? { model: event.model } : {}), ...(event.reasoningEffort !== undefined ? { reasoningEffort: event.reasoningEffort } : {}), ...(event.access !== undefined ? { access: event.access } : {}), ...(event.networkAccess !== undefined ? { networkAccess: event.networkAccess } : {}), ...(event.approvalPolicy !== undefined ? { approvalPolicy: event.approvalPolicy } : {}), ...(event.hooksEnabled !== undefined ? { hooksEnabled: event.hooksEnabled } : {}) })
  } else if (event.type === 'session') {
    snapshot.thread.nativeSessionId = event.nativeSessionId
    delete snapshot.thread.forkFromNativeSessionId
    delete snapshot.thread.pendingForkContext
    if (event.mcpServers) snapshot.thread.mcpServers = { servers: event.mcpServers, checkedAt: ctx.now() }
    if (event.model) snapshot.thread.sessionModel = event.model
  } else if (event.type === 'completed') {
    const turn = snapshot.turns?.at(-1)
    const now = ctx.now()
    if (turn?.status === 'running') { turn.status = event.status; turn.completedAt = now }
    // A provider may finish a turn without reporting a tool result. The turn is
    // over, but success of that command is unverified; never leave it spinning.
    const turnStart = snapshot.events.findIndex(value => value.type === 'message' && value.role === 'user' && value.id === turn?.id)
    snapshot.events.forEach((value, index) => {
      if (turnStart < 0 || index < turnStart || value.type !== 'tool' || value.state !== 'running') return
      value.state = 'unknown'
      value.completedAt = now
      value.files = value.files?.map(file => ({ ...file, state: file.state === 'running' ? 'unknown' : file.state }))
      eventsFrom = Math.min(eventsFrom, index)
    })
    snapshot.events.forEach((value, index) => {
      if (value.type === 'turn-diff' && value.turnId === turn?.nativeId) {
        value.files = value.files.map(file => ({ ...file, state: event.status === 'completed' ? 'completed' : 'failed' }))
        eventsFrom = Math.min(eventsFrom, index)
      }
    })
    // A background agent's prompt still open after the turn keeps the conversation waiting for the person (OXE-585).
    snapshot.thread.status = ctx.pendingRequestCount() ? 'approval' : event.status === 'completed' ? 'idle' : event.status
    snapshot.thread.lastTurnStatus = event.status
    if (event.status === 'failed') {
      const code = event.failure?.code ?? event.errorCode
      if (code) snapshot.thread.lastFailureCode = code
      else delete snapshot.thread.lastFailureCode
    } else delete snapshot.thread.lastFailureCode
    // A stopped or failed turn must not silently start the next queued message:
    // the user decides whether the follow-up still makes sense.
    if (event.status !== 'completed' && snapshot.thread.queue?.some(item => item.state === 'queued')) {
      snapshot.thread.queuePause = { reason: event.status, since: now, ...(turn?.id ? { turnId: turn.id } : {}) }
    }
    before.push({ kind: 'busy-delete' })
    if (ctx.needsVerifiedDiff || ctx.needsCheckpoint) before.push({ kind: 'finalizing-add' })
    for (const request of ctx.invalidated) {
      const resolution = event.status === 'completed' ? 'turn-completed' : event.status === 'interrupted' ? 'interrupted' : 'turn-failed'
      const requestIndex = snapshot.events.findIndex(value => value.type === 'request' && value.id === request.id)
      const persisted = requestIndex >= 0 ? snapshot.events[requestIndex] : undefined
      if (persisted?.type === 'request') Object.assign(persisted.request, { state: request.state, resolution, resolvedAt: request.resolvedAt })
      if (requestIndex >= 0) eventsFrom = Math.min(eventsFrom, requestIndex)
      snapshot.events.push({ type: 'request-resolved', id: request.id, state: request.state, resolution, resolvedAt: request.resolvedAt })
    }
    const unresolved = snapshot.events.filter(value => value.type === 'approval' && !snapshot.events.some(resolved => resolved.type === 'approval-resolved' && resolved.id === value.id))
    for (const approval of unresolved) if (approval.type === 'approval') snapshot.events.push({ type: 'approval-resolved', id: approval.id })
    snapshot.events.push(event)
    if (operationId) before.push({ kind: 'operation', operationId, state: event.status === 'completed' ? 'completed' : event.status === 'interrupted' ? 'cancelled' : 'failed', ...(event.error !== undefined ? { error: event.error } : {}) })
    if (ctx.needsVerifiedDiff || ctx.needsCheckpoint) after.push({ kind: 'finalize', status: event.status, turnId: turn?.id, captureDiff: ctx.needsVerifiedDiff })
    else after.push({ kind: 'drain' })
    after.push({ kind: 'refresh-context' })
  } else if (event.type === 'delta') {
    if (activeTurn && activeTurn.status !== 'running') return ignore
    const existingIndex = streamMessageIndex(snapshot, event.id)
    const existing = existingIndex >= 0 ? snapshot.events[existingIndex] : undefined
    const current = existing?.type === 'message' ? existing : undefined
    if (current?.phase === 'final') return ignore
    const length = current?.originalLength ?? current?.text.length ?? 0
    const skip = length - (event.offset ?? length)
    const size = Math.max(event.text.length, event.originalLength ?? 0)
    if (skip < 0 || skip >= size) return ignore
    const content = boundedText((current?.text ?? '') + (current?.textTruncated ? '' : event.text.slice(skip)), length + size - skip)
    // First nonblank text accepted by the local reducer, not model inference or a paint timestamp.
    if (activeTurn && activeTurn.firstTextAt === undefined && event.text.slice(skip).trim()) activeTurn.firstTextAt = ctx.now()
    if (current) Object.assign(current, content)
    else snapshot.events.push({ type: 'message', id: event.id, role: 'assistant', ...content })
    eventsFrom = existingIndex >= 0 ? Math.min(eventsFrom, existingIndex) : eventsFrom
  } else {
    if (event.type === 'request') {
      if (!isAutoDecidedRequest(event.request)) snapshot.thread.status = 'approval'
    } else if (event.type === 'approval') {
      if (!hasAutoDecidedRequest(snapshot.events, event.id)) snapshot.thread.status = 'approval'
    }
    const targetId = (event as { id?: string }).id
    let index = -1
    if (targetId !== undefined) {
      for (let i = snapshot.events.length - 1; i >= 0; i--) {
        const value = snapshot.events[i]
        if ((event.type === 'message' || event.type === 'plan') && streamBoundary(snapshot, value)) break
        if ((event.type === 'tool' || event.type === 'reasoning') && value.type === 'message' && value.role === 'user' && value.phase !== 'steer') break
        if ('turnId' in value && 'turnId' in event && event.turnId && value.turnId && event.turnId !== value.turnId) continue
        if (event.type === 'tool' && value.type === 'tool' &&
          (event.agentId !== value.agentId || (event.attempt ?? 1) !== (value.attempt ?? 1))) continue
        if ('id' in value && value.id === targetId && value.type === event.type) { index = i; break }
      }
    }
    if (index >= 0) {
      const previous = snapshot.events[index]
      if (previous.type === 'message' && previous.phase === 'final' && event.type === 'message' && event.phase !== 'final') return ignore
      if (previous.type === 'tool' && event.type === 'tool' && (isTerminalToolState(previous.state) && event.state !== previous.state ||
        previous.state === 'unknown' && event.state === 'running')) return ignore
      if (previous.type === 'subagent' && event.type === 'subagent' && ['completed', 'failed', 'interrupted'].includes(previous.state) && previous.state !== event.state) return ignore
      if (previous.type === 'plan' && event.type === 'plan') {
        // Even an identical newer revision must be saved. An unnumbered provider
        // stays in arrival order until it supplies an explicit revision.
        if (previous.revision !== undefined && (event.revision === undefined || event.revision <= previous.revision)) return ignore
        if (event.revision === undefined && JSON.stringify(previous.steps) === JSON.stringify(event.steps) && previous.explanation === event.explanation) return ignore
      }
      snapshot.events[index] = event.type === 'tool' && previous.type === 'tool'
        ? { ...previous, ...event, name: event.name === 'Tool result' ? previous.name : event.name, detail: event.detail || previous.detail, state: nextToolState(previous.state, event.state), ...(isTerminalToolState(previous.state) && previous.completedAt !== undefined ? { completedAt: previous.completedAt } : {}) }
        : event
      eventsFrom = Math.min(eventsFrom, index)
    } else snapshot.events.push(event)
    if (event.type === 'message' && event.role === 'assistant' && activeTurn?.status === 'running' &&
      activeTurn.firstTextAt === undefined && event.text.trim()) activeTurn.firstTextAt = ctx.now()
    // Answered after its turn (a background agent's prompt, OXE-585), the conversation is idle again, not running.
    if (event.type === 'approval-resolved' || event.type === 'request-resolved') {
      const waiting = snapshot.thread.status === 'approval' || snapshot.thread.status === 'running'
      const resumed = activeTurn?.status ?? snapshot.thread.lastTurnStatus
      snapshot.thread.status = ctx.pendingRequestCount() ? 'approval'
        : !waiting ? snapshot.thread.status
          : resumed === 'running' || resumed === 'failed' || resumed === 'interrupted' ? resumed : 'idle'
    }
  }

  if (event.type === 'session' || event.type === 'configuration') before.push({ kind: 'refresh-capabilities' })
  if (operationId && activeTurn?.status === 'running' && event.type !== 'completed' && event.type !== 'session' && event.type !== 'configuration') {
    before.push({ kind: 'operation', operationId, state: 'running' })
  }
  if (event.type === 'session' || event.type === 'completed') after.push({ kind: 'memory-event' })
  return { save: { eventsFrom, ...(operationId ? { operationId } : {}) }, before, after }
}
