import { createHash } from 'node:crypto'
import { THREAD_PROVIDERS } from '../../../../shared/threadProviders'
import type { ConversationThread, ThreadEvent, ThreadFailure, ThreadFailoverState, ThreadModelChoice, ThreadProvider, ThreadQueuedInput, ThreadSnapshot } from '../../../../shared/types/thread'
import { continueThreadOnAccount } from './thread-account-failover'
import { accountUsage, firstTurnAccount, poolCandidates } from './provider-account-pool'

/**
 * Backup models and automatic failover (OpenBot-style, adapted).
 *
 * A conversation with backup models moves to the next one when the provider refuses a turn that did no work yet:
 * no text written, no tool started, no file changed. The turn's message then runs again on the backup, at most once
 * for each choice, and the choice that failed is passed over for a while. A turn that already acted fails as before,
 * because running it again could repeat its side effects. A usage limit move goes back to the original choice when
 * the limit resets; a choice the person picks ends that return. Everything here is pure: the orchestrator applies it.
 */
export const MAX_BACKUP_MODELS = 8
export const FAILOVER_COOLDOWN_MS = 10 * 60_000
/** When the provider gives no reset time for a usage limit, the original choice is tried again after this. */
export const USAGE_RETURN_FALLBACK_MS = 60 * 60_000
/** A message whose failover chain is older than this starts a new chain. */
const RETRY_WINDOW_MS = 30 * 60_000
const FAILOVER_CODES: ReadonlySet<ThreadFailure['code']> = new Set(['usage', 'rate-limit', 'authentication', 'server', 'network'])

export function choiceKey(choice: ThreadModelChoice): string {
  return `${choice.provider}|${choice.accountId ?? ''}|${choice.model ?? ''}`
}

export function currentChoice(thread: ConversationThread): ThreadModelChoice {
  return { provider: thread.provider, ...(thread.model ? { model: thread.model } : {}), ...(thread.accountId !== undefined ? { accountId: thread.accountId } : {}), ...(thread.reasoningEffort ? { reasoningEffort: thread.reasoningEffort } : {}) }
}

export function choiceLabel(choice: ThreadModelChoice): string {
  return `${choice.provider}${choice.model ? ` · ${choice.model}` : ''}`
}

/** Validates a list from the window or an agent. Refuses anything that is not a known provider and a bounded string. */
export function normalizeBackupModels(value: unknown): ThreadModelChoice[] {
  if (!Array.isArray(value)) throw new Error('Backup models must be a list')
  if (value.length > MAX_BACKUP_MODELS) throw new Error(`At most ${MAX_BACKUP_MODELS} backup models`)
  const seen = new Set<string>(), out: ThreadModelChoice[] = []
  const text = (field: unknown, name: string) => {
    if (field === undefined) return undefined
    if (typeof field !== 'string' || !field.trim() || field.length > 200 || /[\r\n]/.test(field)) throw new Error(`Invalid backup ${name}`)
    return field.trim()
  }
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid backup model')
    const raw = item as Record<string, unknown>
    if (!THREAD_PROVIDERS.includes(raw.provider as ThreadProvider)) throw new Error('Invalid backup provider')
    const model = text(raw.model, 'model'), reasoningEffort = text(raw.reasoningEffort, 'effort')
    const accountId = raw.accountId === null ? null : text(raw.accountId, 'account')
    const choice: ThreadModelChoice = { provider: raw.provider as ThreadProvider, ...(model ? { model } : {}), ...(accountId !== undefined ? { accountId } : {}), ...(reasoningEffort ? { reasoningEffort } : {}) }
    const key = choiceKey(choice)
    if (seen.has(key)) continue
    seen.add(key); out.push(choice)
  }
  return out
}

/** Whether the turn that starts with `turnId`'s message did any work: wrote text, ran a tool, changed a file or asked. */
export function turnActed(events: readonly ThreadEvent[], turnId: string): boolean {
  const start = events.findIndex(event => event.type === 'message' && event.role === 'user' && event.id === turnId)
  if (start < 0) return true // unknown turn: fail closed, never retry
  return events.slice(start + 1).some(event =>
    (event.type === 'message' && event.role === 'assistant' && event.text.trim() !== '')
    || (event.type === 'delta' && event.text.trim() !== '')
    || (event.type === 'tool' && event.name !== 'modelFallback' && event.name !== 'modelSwitch')
    || event.type === 'turn-diff' || event.type === 'approval' || event.type === 'request')
}

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex')
const live = (state: ThreadFailoverState | undefined, now: number) => (state?.cooldowns ?? []).filter(item => item.until > now)

/** Earliest reset of a window the failure reports as used up, else the fallback. */
function usageReturnAt(failure: ThreadFailure, now: number): number {
  const resets = (failure.usage?.windows ?? []).filter(window => window.usedPercent >= 100 && window.resetsAt && window.resetsAt > now).map(window => window.resetsAt!)
  return resets.length ? Math.min(...resets) : now + USAGE_RETURN_FALLBACK_MS
}

export interface FailoverPlan { from: ThreadModelChoice; to: ThreadModelChoice; reason: 'usage' | 'provider-error'; message: Extract<ThreadEvent, { type: 'message' }>; state: ThreadFailoverState }

/** The move after a failed turn, or null when the turn must fail as it did. */
export function planFailover(snapshot: ThreadSnapshot, failure: ThreadFailure | undefined, now = Date.now()): FailoverPlan | null {
  const thread = snapshot.thread, backups = thread.backupModels ?? []
  if (!failure || !FAILOVER_CODES.has(failure.code)) return null
  // B4: with the account pool on, a limit tries the same model on the provider's other accounts first.
  const pool = poolCandidates(thread, failure, now)
  if (!backups.length && !pool.length) return null
  const turn = snapshot.turns?.at(-1)
  if (!turn || turnActed(snapshot.events, turn.id)) return null
  const message = snapshot.events.find((event): event is Extract<ThreadEvent, { type: 'message' }> => event.type === 'message' && event.role === 'user' && event.id === turn.id)
  if (!message || message.text.trim().startsWith('/')) return null
  const from = currentChoice(thread), fromKey = choiceKey(from)
  const reason = failure.code === 'usage' ? 'usage' : 'provider-error'
  const hash = hashOf(message.text)
  const previous = thread.failover?.retry
  const tried = new Set(previous && previous.hash === hash && now - previous.at < RETRY_WINDOW_MS ? previous.tried : [])
  tried.add(fromKey)
  const until = reason === 'usage' ? usageReturnAt(failure, now) : now + FAILOVER_COOLDOWN_MS
  const cooldowns = [...live(thread.failover, now).filter(item => item.key !== fromKey), { key: fromKey, until }]
  const cooled = new Set(cooldowns.map(item => item.key))
  const original = thread.failover?.original ?? from
  const to = [original, ...pool, ...backups].find(choice => !tried.has(choiceKey(choice)) && !cooled.has(choiceKey(choice)))
  if (!to) return null
  const backToOriginal = choiceKey(to) === choiceKey(original)
  // Back to the original choice when its hold ends: the usage reset, or the cooldown of a provider error.
  const returnAt = choiceKey(from) === choiceKey(original) ? until : Math.max(thread.failover?.returnAt ?? 0, now)
  const state: ThreadFailoverState = {
    cooldowns,
    retry: { hash, tried: [...tried, choiceKey(to)], at: now },
    ...(backToOriginal ? {} : { active: to, original, reason: thread.failover?.reason === 'usage' ? 'usage' : reason, returnAt })
  }
  return { from, to, reason, message, state }
}

/** The original choice, when a usage limit move is due to go back to it before the next turn. */
export function returnDue(thread: ConversationThread, now = Date.now()): ThreadModelChoice | null {
  const state = thread.failover
  if (!state?.original || !state.active || !state.returnAt || state.returnAt > now) return null
  if (choiceKey(currentChoice(thread)) !== choiceKey(state.active)) return null
  return live(state, now).some(item => item.key === choiceKey(state.original!)) ? null : state.original
}

/**
 * Moves the conversation to `to`. The same provider and account keep the native session (the next start uses the
 * new model); another account or provider starts a fresh session with the redacted continuation brief. The caller
 * replaces the provider process either way, so the next turn starts on `to`.
 */
export function applyChoice(snapshot: ThreadSnapshot, to: ThreadModelChoice, now = Date.now()): ThreadSnapshot {
  const thread = snapshot.thread
  const sameSession = to.provider === thread.provider && (to.accountId ?? null) === (thread.accountId ?? null)
  const next = sameSession ? { ...snapshot, thread: { ...thread, connection: { state: 'closed' as const, attempt: 0, changedAt: now } } }
    : continueThreadOnAccount({ snapshot, targetAccountId: to.accountId ?? '', targetProvider: to.provider, now })
  const moved: ConversationThread = { ...next.thread, accountId: to.accountId ?? null }
  if (to.model) moved.model = to.model
  else delete moved.model
  if (to.reasoningEffort) moved.reasoningEffort = to.reasoningEffort
  else delete moved.reasoningEffort
  delete moved.pendingConfiguration
  delete moved.queuePause
  return { ...next, thread: moved }
}

/**
 * The message to run again, first in the queue. It keeps its author: an agent's text runs again inside the teammate
 * envelope and is recorded as the agent's, never as the person's. It never carries the window's origin, so a retry
 * can't run a desktop command.
 */
export function retryItem(message: Extract<ThreadEvent, { type: 'message' }>, attachmentIds: string[] | undefined, now = Date.now()): ThreadQueuedInput {
  return { id: `failover:${message.id}:${now}`, text: message.text, ...(attachmentIds?.length ? { attachmentIds: [...attachmentIds] } : {}), ...(message.author ? { author: message.author } : {}), createdAt: now, state: 'queued' }
}

/** A visible note in the conversation; never an error banner. Same shape as the Codex model fallback note. */
export function switchNotice(kind: 'provider-error' | 'usage' | 'return' | 'pool', from: ThreadModelChoice, to: ThreadModelChoice, now = Date.now(), returnAt?: number): Extract<ThreadEvent, { type: 'tool' }> {
  // B4: the same provider and model on another account says so, instead of naming the same model twice.
  const otherAccount = from.provider === to.provider && from.model === to.model && (from.accountId ?? null) !== (to.accountId ?? null)
  if (kind === 'pool') {
    return { type: 'tool', id: `model-switch:pool:${now}`, name: 'modelSwitch', state: 'completed', detail: `Started on another ${to.provider} account`, output: 'The account pool picked the account with the most room left for this conversation.', startedAt: now, completedAt: now }
  }
  const toLabel = otherAccount ? `another ${to.provider} account` : `backup ${choiceLabel(to)}`
  const detail = kind === 'return' ? `Back on ${otherAccount ? `the first ${to.provider} account` : choiceLabel(to)}`
    : `${choiceLabel(from)} ${kind === 'usage' ? 'reached its usage limit' : 'could not answer'}; using ${toLabel}`
  const output = kind === 'return' ? `The usage limit of ${choiceLabel(to)} has reset, so this conversation is back on it.`
    : `The message runs again on ${choiceLabel(to)}. Nothing ran on ${choiceLabel(from)} before it failed.${returnAt ? ` It goes back to ${choiceLabel(from)} after ${new Date(returnAt).toISOString()}.` : ''}`
  return { type: 'tool', id: `model-switch:${kind}:${now}`, name: 'modelSwitch', state: 'completed', detail, output, startedAt: now, completedAt: now }
}

/** Validates and stores the backup list on the thread. A backup equal to the current choice is refused. */
export function setBackupModels(thread: ConversationThread, value: unknown): void {
  const backups = normalizeBackupModels(value)
  if (backups.some(choice => choiceKey(choice) === choiceKey(currentChoice(thread)))) throw new Error('A backup model must differ from the model of the conversation')
  if (backups.length) thread.backupModels = backups
  else { delete thread.backupModels; delete thread.failover }
}

/** A move to save: the new snapshot, where its new events start, and what to log (codes and providers, never text). */
export interface FailoverMove { snapshot: ThreadSnapshot; eventsFrom: number; kind: string; state: string }

/** After a failed turn: the conversation on its next choice, with a note and the message first in the queue. */
export function failoverMove(snapshot: ThreadSnapshot, failure: ThreadFailure | undefined, now = Date.now()): FailoverMove | null {
  accountUsage.record(snapshot.thread.provider, snapshot.thread.accountId ?? null, failure, now)
  const plan = planFailover(snapshot, failure, now)
  if (!plan) return null
  const moved = applyChoice(snapshot, plan.to, now)
  moved.thread.failover = plan.state
  const eventsFrom = moved.events.length
  moved.events.push(switchNotice(plan.state.active ? plan.reason : 'return', plan.from, plan.to, now, plan.state.returnAt))
  moved.thread.queue = [retryItem(plan.message, snapshot.turns?.at(-1)?.attachmentIds, now), ...(moved.thread.queue ?? [])]
  return { snapshot: moved, eventsFrom, kind: failure!.code, state: `${plan.from.provider}>${plan.to.provider}` }
}

/** Before a turn: the conversation back on its original choice once the hold of a backup move ended. */
export function returnMove(snapshot: ThreadSnapshot, now = Date.now()): FailoverMove | null {
  const original = returnDue(snapshot.thread, now)
  if (!original) return poolStart(snapshot, now)
  const from = currentChoice(snapshot.thread)
  const moved = applyChoice(snapshot, original, now)
  const cooldowns = snapshot.thread.failover?.cooldowns
  moved.thread.failover = { ...(cooldowns?.length ? { cooldowns } : {}) }
  const eventsFrom = moved.events.length
  moved.events.push(switchNotice('return', from, original, now))
  return { snapshot: moved, eventsFrom, kind: 'return', state: `${from.provider}>${original.provider}` }
}

/** B4: a conversation that never picked an account starts on the one the pool strategy picks. */
function poolStart(snapshot: ThreadSnapshot, now: number): FailoverMove | null {
  const account = firstTurnAccount(snapshot.thread, Boolean(snapshot.turns?.length), now)
  if (account === undefined) return null
  const from = currentChoice(snapshot.thread), to: ThreadModelChoice = { ...from, accountId: account }
  const moved = applyChoice(snapshot, to, now)
  const eventsFrom = moved.events.length
  moved.events.push(switchNotice('pool', from, to, now))
  return { snapshot: moved, eventsFrom, kind: 'pool', state: `${from.provider}>${to.provider}` }
}
