import type { ConversationThread, ThreadProvider, ThreadSnapshot } from '../../../../shared/types/thread'
import { buildForkContextBrief } from './fork-context'
import { threadCapabilityManifest } from './thread-capabilities'

export interface ContinueThreadOnAccountInput {
  snapshot: ThreadSnapshot
  targetAccountId: string
  targetProvider?: ThreadProvider
  now?: number
}

/**
 * Transitions an existing conversation in-place to another native provider account (or provider)
 * without losing its thread ID, visible history, worktree, or configuration.
 *
 * Resets `nativeSessionId` to `null` so the next turn opens a clean native session inside the
 * target account's isolated CLI config directory, and stores a secret-redacted continuation brief
 * in `pendingForkContext` (which ThreadOrchestrator automatically prepends on the next turn).
 */
export function continueThreadOnAccount(input: ContinueThreadOnAccountInput): ThreadSnapshot {
  const { snapshot, targetAccountId, targetProvider, now = Date.now() } = input
  const current = snapshot.thread
  const nextProvider = targetProvider ?? current.provider
  const providerChanged = nextProvider !== current.provider
  const brief = buildForkContextBrief(current, snapshot.events) ?? current.pendingForkContext

  const nextThread: ConversationThread = {
    ...current,
    provider: nextProvider,
    accountId: targetAccountId,
    nativeSessionId: null,
    status: 'idle',
    generation: (current.generation ?? 1) + 1,
    updatedAt: now,
    connection: { state: 'closed', attempt: 0, changedAt: now }
  }

  delete nextThread.forkFromNativeSessionId
  delete nextThread.nativeHistoryCursor
  delete nextThread.lastFailureCode
  delete nextThread.queuePause
  delete nextThread.providerObservation

  if (providerChanged) {
    delete nextThread.agentProfileId
    delete nextThread.sessionModel
    nextThread.capabilities = threadCapabilityManifest(nextProvider)
  }

  if (brief) nextThread.pendingForkContext = brief
  else delete nextThread.pendingForkContext

  return {
    ...snapshot,
    thread: nextThread
  }
}

/**
 * Switches a conversation's bound `accountId` cleanly.
 * If a native session already existed on a different account, resets `nativeSessionId` and attaches
 * a redacted `pendingForkContext` brief via `buildForkContextBrief` so the next turn opens a fresh
 * session on the target account without cross-account session corruption.
 */
export function switchThreadAccount(
  snapshot: ThreadSnapshot,
  targetAccountId: string | null,
  now = Date.now()
): ThreadSnapshot {
  const current = snapshot.thread
  const previousAccountId = current.accountId ?? null
  const normalizedTarget = targetAccountId ?? null
  const accountChanged = previousAccountId !== normalizedTarget
  const hadNativeSession = Boolean(current.nativeSessionId || current.forkFromNativeSessionId)

  const nextThread: ConversationThread = {
    ...current,
    accountId: normalizedTarget,
    updatedAt: now
  }

  if (accountChanged && hadNativeSession) {
    const brief = buildForkContextBrief(current, snapshot.events) ?? current.pendingForkContext
    nextThread.nativeSessionId = null
    nextThread.generation = (current.generation ?? 1) + 1
    nextThread.connection = { state: 'closed', attempt: 0, changedAt: now }
    delete nextThread.forkFromNativeSessionId
    delete nextThread.nativeHistoryCursor
    if (brief) nextThread.pendingForkContext = brief
    else delete nextThread.pendingForkContext
  }

  return {
    ...snapshot,
    thread: nextThread
  }
}
