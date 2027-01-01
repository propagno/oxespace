import { agentOwned } from './agent-runtime'
import type { IdleActivity } from './thread-idle'
import type { AgentConversationAdapter, ThreadConnectionStatus, ThreadProvider, ThreadSnapshot } from '../../../../shared/types/thread'
import type { ThreadActiveWriter } from '../../../../shared/types/thread-places'
import type { SessionView } from '../../../../shared/types/thread-session'
import { continueThreadOnAccount, switchThreadAccount } from './thread-account-failover'
import { ThreadOrchestrator } from './thread-orchestrator'
import { createChat, listSessions, openChat, readSession } from './thread-sessions'

interface OrchestratorAccountInternals {
  readonly adapters: Map<string, AgentConversationAdapter>
  readonly busy: Set<string>
  readonly starting: Set<string>
  readonly connecting: ReadonlyMap<string, unknown>
  readonly configuring: Set<string>
  readonly lastActivity: Map<string, IdleActivity>
  readonly sessionGrants: Set<string>
  readonly suspending: Map<string, Promise<void>>
  readonly sessions: { close(id: string, at?: number): ThreadConnectionStatus }
  readonly policy: { endSession(id: string): void }
  readonly stopping: boolean
}

/**
 * Stable public boundary for Thread IPC/runtime consumers. Runtime coordination
 * lives in ThreadOrchestrator; persistence, requests, sessions, exports,
 * portable packages and checkpoints are separate services behind it.
 */
export class ThreadManager extends ThreadOrchestrator {
  /** CR-F4-7b: a place added, or a drift seen or answered, per conversation; '*' hears every one (see ThreadPlaceObserver). */
  subscribePlaces = (id: string, listener: (id: string) => void): (() => void) => this.placeObserver.subscribePlaces(id, listener)
  /** OXE-413: the files the conversation wrote, counted without git (ThreadPlaceObserver.placeFileCount). */
  placeFileCount = (id: string): number => this.placeObserver.placeFileCount(id)
  /** AG-07 (OXE-189): running conversations with write access and running OxeCode panes working in `rootPath`. */
  activeWriters = (rootPath: string): ThreadActiveWriter[] => this.placeObserver.activeWriters(rootPath)
  /** OXE-170: the session led by this main chat, with its parallel chats (thread-sessions.ts). */
  readSession(sessionId: string): SessionView { return readSession(this.sessionHost(), sessionId) }
  /** OXE-170: every session once, archived ones too; never a parallel chat. */
  listSessions(): SessionView[] { return listSessions(this.sessionHost()) }
  /** OXE-170: a parallel chat in the session's folder or worktree; it connects on its first message. */
  createChat(sessionId: string, input: { provider: ThreadProvider }): ThreadSnapshot { return createChat(this.sessionHost(), sessionId, input) }
  /** OXE-170: records the chat the window shows. */
  openChat(sessionId: string, chatId: string): SessionView { return openChat(this.sessionHost(), sessionId, chatId) }

  private accountInternals(): OrchestratorAccountInternals {
    return this as unknown as OrchestratorAccountInternals
  }

  private assertCanChangeAccount(threadId: string, snapshot: ThreadSnapshot, internals: OrchestratorAccountInternals): void {
    if (agentOwned(snapshot.thread) && (snapshot.thread.agentRuntime || snapshot.events.length || snapshot.thread.nativeSessionId)) throw Error('agent.switchRequired')
    if (internals.stopping) throw new Error('Application is shutting down')
    if (
      internals.busy.has(threadId) ||
      internals.starting.has(threadId) ||
      internals.connecting.has(threadId) ||
      internals.configuring.has(threadId) ||
      snapshot.thread.status === 'running' ||
      snapshot.thread.status === 'approval'
    ) {
      throw new Error('Cannot switch accounts while the conversation is running')
    }
    if (snapshot.thread.cliActive) {
      throw new Error('Cannot switch accounts while the native CLI owns this conversation')
    }
  }

  private async disposeIdleAdapter(threadId: string, internals: OrchestratorAccountInternals): Promise<void> {
    await internals.suspending.get(threadId)
    const adapter = internals.adapters.get(threadId)
    if (!adapter) return
    internals.adapters.delete(threadId)
    internals.lastActivity.delete(threadId)
    internals.sessionGrants.delete(threadId)
    internals.policy.endSession(threadId)
    await adapter.dispose().catch(() => {})
  }

  /** Switches a conversation's native provider account, resetting any prior cross-account session cleanly. */
  async switchAccount(threadId: string, accountId: string | null): Promise<ThreadSnapshot> {
    const internals = this.accountInternals()
    const current = this.read(threadId)
    if ((current.thread.accountId ?? null) === (accountId ?? null) && current.thread.accountId === accountId) {
      return current
    }
    this.assertCanChangeAccount(threadId, current, internals)
    internals.configuring.add(threadId)
    try {
      await this.disposeIdleAdapter(threadId, internals)
      const latest = this.read(threadId)
      const updated = switchThreadAccount(latest, accountId)
      updated.thread.connection = internals.sessions.close(threadId)
      this.sessionHost().save(updated, { eventsFrom: updated.events.length })
      return updated
    } finally {
      internals.configuring.delete(threadId)
    }
  }

  /** Quota failover: continues an idle/failed/interrupted conversation in-place on another account with a context brief. */
  async continueOnAccount(
    threadId: string,
    targetAccountId: string,
    targetProvider?: ThreadProvider
  ): Promise<ThreadSnapshot> {
    const internals = this.accountInternals()
    const current = this.read(threadId)
    this.assertCanChangeAccount(threadId, current, internals)
    internals.configuring.add(threadId)
    try {
      await this.disposeIdleAdapter(threadId, internals)
      const latest = this.read(threadId)
      const updated = continueThreadOnAccount({ snapshot: latest, targetAccountId, targetProvider })
      updated.thread.connection = internals.sessions.close(threadId)
      this.sessionHost().save(updated, { eventsFrom: updated.events.length })
      return updated
    } finally {
      internals.configuring.delete(threadId)
    }
  }
}
