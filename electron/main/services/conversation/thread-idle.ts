import type { IdleReason } from '../../../../shared/types/resources'
import type { AppDatabase } from '../../db'
import type { AgentConversationAdapter, ConversationThread, ThreadSnapshot } from '../../../../shared/types/thread'
import { THREAD_IDLE_SUSPEND_CHOICES, THREAD_IDLE_SUSPEND_DEFAULT_MINUTES } from '../../../../shared/threadLimits'
import type { ThreadHistoryWriteOptions } from './thread-history'
import { recordRuntime } from '../runtime-diagnostics'
import { threadCapabilityManifest } from './thread-capabilities'

/** Minutes without activity before an idle conversation's agent process is closed; 0 keeps it open. */
export function idleSuspendMinutes(db: AppDatabase): number {
  try {
    const row = db.prepare("SELECT value FROM thread_settings WHERE key = 'idle_suspend_minutes'").get() as { value: string } | undefined
    const minutes = row ? Number(row.value) : THREAD_IDLE_SUSPEND_DEFAULT_MINUTES
    return THREAD_IDLE_SUSPEND_CHOICES.includes(minutes) ? minutes : THREAD_IDLE_SUSPEND_DEFAULT_MINUTES
  } catch { return 0 }
}

export function setIdleSuspendMinutes(db: AppDatabase, minutes: number): number {
  if (!THREAD_IDLE_SUSPEND_CHOICES.includes(minutes)) throw Error(`Choose one of ${THREAD_IDLE_SUSPEND_CHOICES.join(', ')} minutes`)
  db.prepare("INSERT INTO thread_settings (key, value, updated_at) VALUES ('idle_suspend_minutes', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(String(minutes), Date.now())
  return minutes
}

export interface IdleActivity {
  quietSince?: number
  at: number
  source: 'connect' | 'reuse' | 'response' | 'provider' | 'observed'
  /** Snapshot-only blocker seen by the last sweep, invalidated by new activity. */
  blocker?: IdleReason
}
export interface IdleDiagnostic {
  threadId: string
  reason: IdleReason
  lastActivityAt?: number
  lastActivitySource?: IdleActivity['source']
}

/** Record useful provider activity without allocating a new entry for each delta. */
export function providerActivity(history: Map<string, IdleActivity>, id: string, type: string): void {
  // Liveness and accounting are still delivered. They cannot keep an idle CLI alive.
  if (type === 'native-signal' || type === 'context-usage' || type === 'turn-cost') return
  const item = history.get(id)
  if (!item) history.set(id, { at: Date.now(), source: 'provider' })
  else {
    if (item.quietSince !== undefined) {
      recordRuntime('turn-progress', { thread: id, state: type === 'completed' ? 'closed' : 'running',
        durationMs: Math.max(0, Date.now() - item.quietSince) })
      delete item.quietSince
    }
    item.at = Date.now(); item.source = 'provider'; item.blocker = undefined
  }
}

export interface IdleHost {
  cached?(id: string): ThreadSnapshot | undefined
  db: AppDatabase
  isStopping(): boolean
  adapters: Map<string, AgentConversationAdapter>
  activity: Map<string, IdleActivity>
  closing: Map<string, Promise<void>>
  holds: Partial<Record<IdleReason, { has(id: string): boolean }>>
  openRequests(id: string, generation: number): number
  closeSession(id: string, at: number): NonNullable<ConversationThread['connection']>
  read(id: string): ThreadSnapshot
  save(snapshot: ThreadSnapshot, options?: ThreadHistoryWriteOptions): void
}

function liveBlocker(host: IdleHost, id: string, adapter: AgentConversationAdapter, now: number): IdleReason | undefined {
  if (host.isStopping()) return 'stopping'
  for (const reason of Object.keys(host.holds) as IdleReason[]) if (host.holds[reason]?.has(id)) return reason
  if (adapter.hasPendingBackground?.(now)) return 'background'
}

/** Never rehydrate or touch a conversation on a monitor poll. Only the sweep reads its snapshot. */
export function idleDiagnostics(host: IdleHost, now: number): IdleDiagnostic[] {
  const result: IdleDiagnostic[] = []
  const minutes = idleSuspendMinutes(host.db)
  for (const [threadId, adapter] of host.adapters) {
    const item = host.activity.get(threadId)
    const reason = !minutes ? 'disabled' : liveBlocker(host, threadId, adapter, now)
      ?? (!item || now - item.at < minutes * 60_000 ? 'recent' : item.blocker ?? 'eligible')
    result.push({ threadId, reason, lastActivityAt: item?.at, lastActivitySource: item?.source })
  }
  for (const threadId of host.closing.keys()) result.push({ threadId, reason: 'closing' })
  return result
}

function snapshotBlocker(host: IdleHost, id: string, snapshot: ThreadSnapshot): IdleReason | undefined {
  const thread = snapshot.thread
  if (thread.status === 'running' || thread.status === 'approval') return thread.status
  if (thread.cliActive) return 'cli'
  if (thread.queue?.length) return 'queue'
  if (host.openRequests(id, thread.generation ?? 1)) return 'request'
  if (snapshot.events.some(event => event.type === 'subagent' && event.state === 'running')) return 'subagent'
}

/**
 * Closes the agent process (and the MCP servers it started) of conversations idle longer than the setting.
 * Nothing is lost: the next message resumes the provider session. A conversation with a running turn, a
 * pending question, queued input, a background task or session-only grants keeps its process.
 */
export async function suspendIdle(host: IdleHost, now = Date.now()): Promise<string[]> {
  if (!host.isStopping()) observeQuietTurns(host, now)
  const minutes = idleSuspendMinutes(host.db)
  if (!minutes || host.isStopping()) return []
  const suspended: string[] = []
  for (const [id, adapter] of [...host.adapters]) {
    // Earlier closes yield to other sweeps, shutdown and provider replacement.
    if (host.isStopping()) break
    if (host.adapters.get(id) !== adapter) continue
    const item = host.activity.get(id)
    if (!item) { host.activity.set(id, { at: now, source: 'observed' }); continue }
    if (now - item.at < minutes * 60_000 || liveBlocker(host, id, adapter, now)) continue
    let generation: number
    try {
      const snapshot = host.read(id)
      generation = snapshot.thread.generation ?? 1
      item.blocker = snapshotBlocker(host, id, snapshot)
    } catch { item.blocker = 'unavailable'; continue }
    if (item.blocker) continue
    host.adapters.delete(id)
    host.activity.delete(id)
    let failed = false
    const closing = adapter.dispose().catch(() => { failed = true })
    host.closing.set(id, closing)
    try { await closing } finally { if (host.closing.get(id) === closing) host.closing.delete(id) }
    if (failed) { recordRuntime('thread-suspend', { thread: id, state: 'failed' }); continue }
    if (host.isStopping() || host.adapters.has(id)) continue
    try {
      const snapshot = host.read(id)
      if ((snapshot.thread.generation ?? 1) !== generation) continue
      snapshot.thread.connection = { ...host.closeSession(id, now), suspendedAt: now }
      snapshot.thread.capabilities = threadCapabilityManifest(snapshot.thread.provider, adapter.capabilities, false, adapter.evidence, snapshot.thread)
      host.save(snapshot, { eventsFrom: snapshot.events.length })
    } catch { continue } // Conversation removed while the old process was closing.
    recordRuntime('thread-suspend', { thread: id })
    suspended.push(id)
  }
  return suspended
}

/** A diagnostic only. No database reads, retries, or cancellation in this sweep.
 * An approval, request for input or paused provider is not a hung command. */
export function observeQuietTurns(host: IdleHost, now: number): void {
  for (const [id, item] of host.activity) {
    if (item.quietSince !== undefined || now - item.at < 300_000 || !host.adapters.has(id) ||
        !host.holds.running?.has(id) || host.holds.starting?.has(id) || host.holds.finalizing?.has(id)) continue
    const snapshot = host.cached?.(id)
    const turn = snapshot?.turns?.at(-1)
    if (!snapshot || snapshot.thread.status !== 'running' || turn?.status !== 'running' ||
        now - (turn.startedAt ?? item.at) < 300_000 || host.openRequests(id, snapshot.thread.generation ?? 1)) continue
    item.quietSince = Math.max(item.at, turn.startedAt ?? 0)
    recordRuntime('turn-progress', { thread: id, turn: turn.id, state: 'quiet', durationMs: now - item.quietSince })
  }
}
