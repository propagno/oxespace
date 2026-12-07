import type { AgentConversationAdapter, ConversationThread, ThreadProviderObservation, ThreadSnapshot, ThreadTurn } from '../../../../shared/types/thread'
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

/**
 * Asks the provider (or its journal) for the state of the last turn and, when it can, recovers the public answer
 * without resending input. A conversation that changed during the check is never overwritten.
 */
export async function observeThread(host: ObserveHost, id: string): Promise<ThreadProviderObservation> {
  const snapshot = host.read(id), adapter = host.adapter(id), reader = host.stateReader
  const generation = snapshot.thread.generation, nativeSessionId = snapshot.thread.nativeSessionId, rootPath = snapshot.thread.rootPath
  const nativeTurnId = snapshot.turns?.at(-1)?.nativeId, localTurnId = snapshot.turns?.at(-1)?.id
  const connected = Boolean(adapter?.observe && snapshot.thread.connection?.state !== 'closed')
  const liveRecovery = Boolean(connected && adapter?.commitRecoveredTurn && host.isBusy(id) && snapshot.thread.status === 'running' && !host.openRequests(id, generation ?? 1))
  const canRecover = liveRecovery || !host.isBusy(id) && (snapshot.turns?.at(-1)?.status !== 'completed' || hasUnconfirmedTurnTools(snapshot))
  let result: NativeStateResult = connected
    ? await adapter!.observe!(nativeTurnId)
    : canRecover && reader?.recover ? await reader.recover({ ...snapshot.thread }, nativeTurnId)
    : reader ? await reader.observe({ ...snapshot.thread }, nativeTurnId)
    : { state: 'unknown', observedAt: Date.now(), source: 'unavailable', detail: 'No connected provider supports a state query for this conversation. The execution outcome remains unconfirmed.', messageCode: { code: 'thread.observe.unsupported', params: {} } }
  if (connected && canRecover && reader?.recover && ['completed', 'failed'].includes(result.state)) {
    const recovered = await reader.recover({ ...snapshot.thread }, nativeTurnId)
    const confirmed = await adapter!.observe!(nativeTurnId)
    // An intervening execution or conflicting provider result must not be
    // overwritten by a passive journal snapshot.
    if (confirmed.state === recovered.state && confirmed.nativeTurnId === nativeTurnId) result = recovered
    else result = { ...confirmed, state: 'unknown', detail: 'Provider state changed during recovery. The local conversation was preserved; check again.', messageCode: { code: 'thread.observe.changed', params: {} } }
  }
  if (host.isStopping()) throw Error('Thread service is shutting down')
  const current = host.read(id)
  if (current.thread.generation !== generation || current.thread.nativeSessionId !== nativeSessionId || current.thread.rootPath !== rootPath || current.turns?.at(-1)?.nativeId !== nativeTurnId || current.turns?.at(-1)?.id !== localTurnId) throw Error('The conversation changed during this check. Check its current state again.')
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
