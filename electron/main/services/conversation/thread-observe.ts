import type { AgentConversationAdapter, ConversationThread, ThreadProviderObservation, ThreadSnapshot, ThreadTurn } from '../../../../shared/types/thread'
import { selectInterruptedTools } from './thread-crash-recovery'
import type { NativeStateResult } from './codex-state-reader'
import type { ThreadHistory, ThreadHistoryWriteOptions } from './thread-history'
import { hasUnconfirmedTurnTools, recoverPublicTurn } from './thread-result-recovery'

export interface ThreadStateReader {
  observe(thread: ConversationThread, nativeTurnId?: string): Promise<ThreadProviderObservation>
  recover?(thread: ConversationThread, nativeTurnId?: string): Promise<NativeStateResult>
  stop(): Promise<void>
}

/** What a provider state check needs from the orchestrator. */
export interface ObserveHost {
  isStopping(): boolean
  read(id: string): ThreadSnapshot
  adapter(id: string): AgentConversationAdapter | undefined
  stateReader?: ThreadStateReader
  isBusy(id: string): boolean
  release(id: string): void
  openRequests(id: string, generation: number): number
  transaction(write: () => void): void
  history: Pick<ThreadHistory, 'reconcileOperation' | 'persistFrom'>
  save(snapshot: ThreadSnapshot, options?: ThreadHistoryWriteOptions): void
  cache(id: string, snapshot: ThreadSnapshot): void
  /** Finalizes a turn recovered from a live provider: diff, checkpoints and attachments. */
  finalizeRecovered(id: string, turn: ThreadTurn): void
  changed(id: string): void
}

function observationKey({ thread, turns }: ThreadSnapshot): string {
  const turn = turns?.at(-1)
  return JSON.stringify([thread.generation, thread.provider, thread.accountId, thread.nativeSessionId, thread.rootPath, thread.status,
    turn?.id, turn?.nativeId, turn?.status, thread.connection?.state, thread.connection?.lastNativeSignalAt])
}

const changed = 'The conversation changed during this check. Check its current state again.'

/** Bound ownership even when the transport never settles. Late reads cannot commit recovery. */
export class ThreadObservations {
  private readonly pending = new Map<string, {
    key: string
    operation: Promise<ThreadProviderObservation>
    controller: AbortController
  }>()

  has(id: string): boolean { return this.pending.has(id) }

  invalidate(id: string, thread: ConversationThread): void {
    delete thread.providerObservation
    this.pending.get(id)?.controller.abort(Error(changed))
  }

  stop() {
    const operations = [...this.pending.values()]
    for (const { controller } of operations) controller.abort(Error('Thread service is shutting down'))
    return Promise.allSettled(operations.map(item => item.operation))
  }

  observe(host: ObserveHost, id: string, reference?: string): Promise<ThreadProviderObservation> {
    const key = JSON.stringify([observationKey(host.read(id)), reference])
    const previous = this.pending.get(id)
    if (previous?.key === key && !previous.controller.signal.aborted) return previous.operation
    // A passive check must never supersede an automatic reconciliation.
    if (reference !== undefined && previous) return Promise.resolve(unavailable())
    previous?.controller.abort(Error(changed))
    const controller = new AbortController()
    const cancelled = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
    })
    const timer = setTimeout(() => controller.abort(Error('Provider state check timed out')), 30_000)
    const query = reference === undefined ? observeThread(host, id, controller.signal)
      : inspectInterruptedTurn(host, id, reference, controller.signal)
    const operation = Promise.race([query, cancelled]).finally(() => {
      clearTimeout(timer)
      if (this.pending.get(id)?.controller === controller) this.pending.delete(id)
    })
    this.pending.set(id, { key, controller, operation })
    return operation
  }
}

function unavailable(): ThreadProviderObservation {
  return { state: 'unknown', source: 'unavailable', observedAt: Date.now(), detail: 'No verified interrupted turn is available.' }
}

/** Only the turn status is evidence. It cannot confirm the effects of a particular tool. */
async function inspectInterruptedTurn(host: ObserveHost, id: string, reference: string, signal: AbortSignal): Promise<ThreadProviderObservation> {
  const requested = new Set([reference])
  const snapshot = host.read(id)
  const key = observationKey(snapshot)
  const turn = snapshot.turns?.at(-1)
  const nativeId = turn?.nativeId
  const matches = (current: ThreadSnapshot) => {
    const selected = selectInterruptedTools(current, requested)
    return selected.length === 1 && selected[0].turnId === turn?.id
  }
  if (!nativeId || !turn?.id || !snapshot.thread.nativeSessionId || !host.stateReader || !matches(snapshot)) return unavailable()
  const result = await host.stateReader.observe({ ...snapshot.thread }, nativeId)
  signal.throwIfAborted()
  const current = host.read(id)
  if (host.isStopping() || observationKey(current) !== key || !matches(current) || result.nativeTurnId !== nativeId) throw Error(changed)
  const { state, source, observedAt, detail } = result
  return { state, source, observedAt, detail, nativeTurnId: nativeId }
}

/**
 * Asks the provider (or its journal) for the state of the last turn and, when it can, recovers the public answer
 * without resending input. A conversation that changed during the check is never overwritten.
 */
export async function observeThread(host: ObserveHost, id: string, signal?: AbortSignal): Promise<ThreadProviderObservation> {
  const snapshot = host.read(id), adapter = host.adapter(id), reader = host.stateReader
  const generation = snapshot.thread.generation, nativeTurnId = snapshot.turns?.at(-1)?.nativeId
  const key = observationKey(snapshot)
  const currentSnapshot = () => {
    signal?.throwIfAborted()
    if (host.isStopping()) throw Error('Thread service is shutting down')
    const current = host.read(id)
    if (observationKey(current) !== key || host.adapter(id) !== adapter) throw Error(changed)
    return current
  }
  const connected = Boolean(adapter?.observe && snapshot.thread.connection?.state !== 'closed')
  const liveRecovery = Boolean(connected && adapter?.commitRecoveredTurn && host.isBusy(id) && snapshot.thread.status === 'running' && !host.openRequests(id, generation ?? 1))
  const canRecover = liveRecovery || !host.isBusy(id) && (snapshot.turns?.at(-1)?.status !== 'completed' || hasUnconfirmedTurnTools(snapshot))
  let result: NativeStateResult = connected
    ? await adapter!.observe!(nativeTurnId)
    : canRecover && reader?.recover ? await reader.recover({ ...snapshot.thread }, nativeTurnId)
    : reader ? await reader.observe({ ...snapshot.thread }, nativeTurnId)
    : { state: 'unknown', observedAt: Date.now(), source: 'unavailable', detail: 'No connected provider supports a state query for this conversation. The execution outcome remains unconfirmed.', messageCode: { code: 'thread.observe.unsupported', params: {} } }
  let current = currentSnapshot()
  if (nativeTurnId && result.nativeTurnId && result.nativeTurnId !== nativeTurnId) throw Error(changed)
  if (connected && canRecover && reader?.recover && ['completed', 'failed'].includes(result.state)) {
    const recovered = await reader.recover({ ...snapshot.thread }, nativeTurnId)
    currentSnapshot()
    const confirmed = await adapter!.observe!(nativeTurnId)
    current = currentSnapshot()
    // An intervening execution or conflicting provider result must not be
    // overwritten by a passive journal snapshot.
    if (confirmed.state === recovered.state && confirmed.nativeTurnId === nativeTurnId && recovered.nativeTurnId === nativeTurnId) result = recovered
    else result = { ...confirmed, state: 'unknown', detail: 'Provider state changed during recovery. The local conversation was preserved; check again.', messageCode: { code: 'thread.observe.changed', params: {} } }
  }
  const { recoveredMessages: _messages, recoveredItems: _items, ...observation } = result
  const recoverLive = liveRecovery && host.isBusy(id) && current.thread.status === 'running' && !host.openRequests(id, generation ?? 1)
  const recovered = canRecover && (!host.isBusy(id) || recoverLive) && (!connected || host.adapter(id) === adapter && current.thread.connection?.state !== 'closed') ? recoverPublicTurn(current, result, recoverLive) : undefined
  if (!recovered) {
    current.thread.providerObservation = observation
    host.save(current, { eventsFrom: current.events.length })
    return observation
  }
  observation.detail = 'The public response and available tool evidence were recovered without resending input. Tool results without individual evidence remain unknown; queued messages were not sent.'
  recovered.thread.providerObservation = observation
  const persist = () => host.transaction(() => {
    const turn = recovered.turns!.at(-1)!
    if (turn.operationId) host.history.reconcileOperation(id, turn.operationId, nativeTurnId!, turn.status as 'completed' | 'failed', recoverLive)
    host.history.persistFrom(recovered, 0)
  })
  if (recoverLive) {
    if (!adapter!.commitRecoveredTurn!(nativeTurnId!, result.state as 'completed' | 'failed', persist)) {
      observation.state = 'unknown'
      observation.detail = 'The live provider changed before recovery could be committed. No input was resent.'
      current.thread.providerObservation = observation
      host.save(current, { eventsFrom: current.events.length })
      return observation
    }
    host.release(id)
  } else persist()
  host.cache(id, recovered)
  if (recoverLive) host.finalizeRecovered(id, recovered.turns!.at(-1)!)
  host.changed(id)
  return observation
}
