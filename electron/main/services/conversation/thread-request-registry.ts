import type { ThreadPendingRefusal, ThreadRequest, ThreadRequestPolicy, ThreadRequestResponse } from '../../../../shared/types/thread'
import { guardedDecisions } from './kernel/permission-policy'
import { requestOutcome } from '../../../../shared/threadRequestOutcome'

/** An answer the registry will not deliver, with the reason a window or device can show (C3 `thread.request.<refusal>`). */
export class ThreadRequestRefusalError extends Error {
  constructor(readonly refusal: ThreadPendingRefusal, message: string) {
    super(message)
    this.name = 'ThreadRequestRefusalError'
  }
}

/**
 * P1-17: attaches the permission policy to a request; a guarded one (agent instructions, MCP settings, hooks) then offers
 * no "for the session" answer, whichever provider listed it (Codex lists its own).
 */
export function attachPolicy(request: ThreadRequest, policy: ThreadRequestPolicy): void {
  request.policy = policy
  if (request.availableDecisions) request.availableDecisions = guardedDecisions(request.availableDecisions, policy)
}

/** A guarded request is approved once or declined; a session answer or inline modification is refused, still pending. */
export function assertSessionAllowed(request: Pick<ThreadRequest, 'policy' | 'artifactReview'> | undefined, response: ThreadRequestResponse): void {
  if (request?.artifactReview && (response.scope === 'session' || response.decision === 'acceptForSession' || response.updatedInput)) throw new ThreadRequestRefusalError('guardedDecision', 'Only the requested patch version can be approved')
  if (response.decision === 'acceptForSession' && request?.policy?.guarded) throw new ThreadRequestRefusalError('guardedDecision', 'A change to agent instructions, MCP settings or hooks is approved once, never for the session')
  if (response.updatedInput && request?.policy?.guarded) throw new ThreadRequestRefusalError('guardedDecision', 'A guarded request cannot be modified inline')
  if (response.updatedInput && response.decision === 'acceptForSession') throw new ThreadRequestRefusalError('guardedDecision', 'An edited command is approved once, never for the session')
}

interface PendingEntry {
  request: ThreadRequest
  respond: (response: ThreadRequestResponse) => Promise<void>
  onExpire?: (request: ThreadRequest) => void
  timer?: ReturnType<typeof setTimeout>
  responding?: boolean
}

/**
 * Owns the lifetime of provider requests. A renderer response is accepted only
 * for the same Thread generation and exactly once.
 */
export class ThreadRequestRegistry {
  private readonly pending = new Map<string, Map<string, PendingEntry>>()

  register(threadId: string, request: ThreadRequest, respond: PendingEntry['respond'], onExpire?: PendingEntry['onExpire']): void {
    if (request.state !== 'pending' || request.generation < 0) throw Error('Invalid pending request')
    const requests = this.pending.get(threadId) ?? new Map<string, PendingEntry>()
    if (requests.has(request.id)) throw Error('Duplicate pending request')
    const entry: PendingEntry = { request: { ...request, threadId }, respond, onExpire }
    if (request.expiresAt !== undefined && request.expiresAt - Date.now() <= 2_147_483_647) {
      const delay = Math.max(0, request.expiresAt - Date.now())
      entry.timer = setTimeout(() => this.expire(threadId), delay)
      entry.timer.unref?.()
    }
    requests.set(request.id, entry)
    this.pending.set(threadId, requests)
  }

  list(threadId: string, generation?: number): ThreadRequest[] {
    this.expire(threadId)
    return [...(this.pending.get(threadId)?.values() ?? [])]
      .map(entry => entry.request)
      .filter(request => generation === undefined || request.generation === generation)
  }

  async resolve(threadId: string, requestId: string, generation: number, response: ThreadRequestResponse, beforeSend?: () => void): Promise<ThreadRequest> {
    this.expire(threadId)
    const requests = this.pending.get(threadId)
    const entry = requests?.get(requestId)
    if (!entry || entry.request.state !== 'pending') throw new ThreadRequestRefusalError('notPending', 'Request is no longer pending')
    if (entry.responding) throw new ThreadRequestRefusalError('alreadyResponding', 'A response is already being sent for this request')
    if (entry.request.generation !== generation) throw new ThreadRequestRefusalError('staleGeneration', 'Request belongs to an older conversation generation')
    if (entry.request.kind === 'question' && !['decline', 'cancel'].includes(response.decision ?? '')) {
      const questions = entry.request.questions ?? []
      if (!questions.length || questions.some(question => !response.answers?.[question.id]?.some(value => value.trim()))) throw new ThreadRequestRefusalError('unanswered', 'Answer every question before continuing')
    }
    assertSessionAllowed(entry.request, response)
    // Keep ownership visible to expiry/shutdown/turn completion while awaiting
    // the provider. A failed response must not resurrect an invalidated request.
    entry.responding = true
    try {
      beforeSend?.()
      await entry.respond(response)
      if (this.pending.get(threadId)?.get(requestId) === entry) {
        Object.assign(entry.request, requestOutcome(entry.request.kind, response), { resolvedAt: Date.now() })
        if (entry.timer) clearTimeout(entry.timer)
        requests!.delete(requestId)
        if (requests!.size === 0) this.pending.delete(threadId)
      }
    } finally { entry.responding = false }
    return entry.request
  }

  settle(threadId: string, requestId: string, state: 'resolved' | 'cancelled' | 'expired' = 'resolved'): ThreadRequest | undefined {
    const requests = this.pending.get(threadId)
    const entry = requests?.get(requestId)
    if (!entry) return undefined
    entry.request.state = state
    entry.request.resolvedAt = Date.now()
    if (entry.timer) clearTimeout(entry.timer)
    requests!.delete(requestId)
    if (requests!.size === 0) this.pending.delete(threadId)
    return entry.request
  }

  /** Ends the thread's open requests; those `keep` accepts stay open (OXE-585: a live background agent's prompt). */
  invalidate(threadId: string, state: 'cancelled' | 'expired' = 'cancelled', keep?: (request: ThreadRequest) => boolean): ThreadRequest[] {
    const requests = this.pending.get(threadId)
    if (!requests) return []
    const ended = [...requests.values()].filter(entry => !keep?.(entry.request))
    for (const entry of ended) requests.delete(entry.request.id)
    if (requests.size === 0) this.pending.delete(threadId)
    return ended.map(entry => { if (entry.timer) clearTimeout(entry.timer); Object.assign(entry.request, { state, resolvedAt: Date.now() }); return { ...entry.request } })
  }

  private expire(threadId: string): void {
    const requests = this.pending.get(threadId)
    if (!requests) return
    const now = Date.now()
    for (const [id, entry] of requests) if (entry.request.expiresAt !== undefined && entry.request.expiresAt <= now) {
      entry.request.state = 'expired'
      entry.request.resolvedAt = now
      entry.request.resolution = 'unknown'
      if (entry.timer) clearTimeout(entry.timer)
      requests.delete(id)
      entry.onExpire?.(entry.request)
    }
    if (requests.size === 0) this.pending.delete(threadId)
  }
}
