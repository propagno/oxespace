import type { IdleActivity } from './thread-idle'
import { extractLinkedPrsFromEvents, mergeLinkedPrs } from '../pull-request/thread-pr-tracker'
import type { ThreadSnapshotCache } from './thread-snapshot-cache'
import { randomUUID } from 'node:crypto'
import { markChat, markConnection } from './chat-timing'
import type { AppDatabase } from '../../db'
import type { AgentConversationAdapter, ConversationThread, ThreadAgentInput, ThreadAttachment, ThreadConfiguration, ThreadEvent, ThreadFailure, ThreadModelCatalog, ThreadQueuedInput, ThreadRequest, ThreadRequestResponse, ThreadSnapshot } from '../../../../shared/types/thread'
import { sessionBackground, runningTaskTargets, STOP_ACK_RETRY_MS } from '../../../../shared/threadBackground'
import { hasDesktopCommand } from '../../../../shared/threadDesktopCommands'
import { blocksThreadInput, PARTIAL_NATIVE_HISTORY_NOTICE } from '../../../../shared/threadHistoryNotice'
import { formatNativeUserText, taskNotification } from '../../../../shared/native-session-text'
import { assertThreadMessage, THREAD_PROMPT_MAX_CHARS } from '../../../../shared/threadLimits'
import { repairLegacyCost } from '../../../../shared/threadCostRepair'
import { originAuthor, type ThreadSendOrigin } from './thread-send-origin'
import { wrapTeammateText } from './teammate-envelope'
import { ThreadAgentError, threadFailure } from './thread-failure'
import type { ThreadHistory, ThreadHistoryWriteOptions } from './thread-history'
import { settleLegacyRewinds } from './thread-retry'
import { addTurnCost } from './thread-cost'
import { updateThreadPromptCacheOnConfig, updateThreadPromptCacheOnCost } from './thread-prompt-cache'
import { deriveThreadTitle, isUnnamedThreadTitle } from './thread-title'
import { resolveMentionContext } from './thread-context-resolver'
import { markUnknownDelivery } from './agent-runtime'
import { buildModeAndAgentPromptBlock, effectiveAdapterConfiguration } from './custom-agents.service'
import { briefBlock, previewNoteFor, projectBrief } from './project-brief'
import { mergeTurnConfiguration, turnConfiguration } from './kernel/turn-configuration'
import { threadCapabilityManifest } from './thread-capabilities'
import { settleUnconfirmedSends, settleUnfinishedTools, settleVolatileThreadSnapshot } from './thread-recovery.service'
import type { ThreadSessionSupervisor } from './thread-session-supervisor'
import type { ThreadPortableService } from './thread-portable'
import type { ThreadCheckpointService } from './thread-checkpoints'
import { mcpRequestScope } from './thread-mcp-scope'
import { requestSubject, type ThreadPolicy } from './thread-policy'
import { attachPolicy, type ThreadRequestRegistry } from './thread-request-registry'
import { turnSteps, type ThreadUsageLedger } from './thread-usage'
import { recordRuntime } from '../runtime-diagnostics'
import type { ThreadNativeCli } from './thread-cli'
import { explainMissingFolder, ThreadFolderMissingError } from './thread-worktree'
import { settledError } from './thread-launch'

/** The checkout a conversation works in: a worktree of its repository the provider moved into, else its root. */
export const workingRootOf = (thread: ConversationThread): string =>
  thread.observedLocation?.sameRepository && thread.observedLocation.checkoutRoot ? thread.observedLocation.checkoutRoot : thread.rootPath
/** Conversations a restart may have left mid-operation: live status, an open connection, or a task still marked running. */
export const THREADS_NEEDING_RECOVERY = `SELECT id FROM conversation_threads t WHERE
  json_extract(data_json, '$.status') IN ('running', 'approval')
  OR json_extract(data_json, '$.cliActive') = 1
  OR json_type(data_json, '$.background') = 'object'
  OR coalesce(json_extract(data_json, '$.connection.state'), 'closed') != 'closed'
  OR json_extract(data_json, '$.connection.suspendedAt') IS NOT NULL
  OR EXISTS (SELECT 1 FROM conversation_turns v WHERE v.thread_id = t.id AND json_extract(v.data_json, '$.status') = 'running')
  OR EXISTS (SELECT 1 FROM conversation_events e WHERE e.thread_id = t.id
    AND ((json_extract(e.data_json, '$.type') IN ('subagent', 'tool') AND json_extract(e.data_json, '$.state') = 'running')
      OR (json_extract(e.data_json, '$.type') = 'request' AND json_extract(e.data_json, '$.request.state') = 'pending')))`
/** How often idle conversations are checked for suspension. */
export const IDLE_SWEEP_MS = 60_000
export type ThreadCreateContext = Pick<ConversationThread, 'workspaceId' | 'projectId' | 'rootPath' | 'provider' | 'agentProfileId' | 'ownedWorktree' | 'access' | 'parentThreadId' | 'childOrder'>
type SaveFn = (snapshot: ThreadSnapshot, options?: ThreadHistoryWriteOptions, preserveUpdatedAt?: boolean) => void
type Author = ReturnType<typeof originAuthor>
export const stripAttachmentPaths = (attachments: ThreadAttachment[]): Omit<ThreadAttachment, 'path'>[] => attachments.map(({ path: _path, ...attachment }) => attachment)
export const extractToolSummary = (events: ThreadEvent[]): Array<{ id: string; name: string }> => events.filter((e): e is Extract<ThreadEvent, { type: 'tool' }> => e.type === 'tool' && e.name !== 'Tool result').map(e => ({ id: e.id, name: e.name }))
export function isImmediateDesktopSlashCommand(provider: ConversationThread['provider'], text: string): boolean {
  const slash = text.trim().match(/^\/([\w:-]+)(?:\s+([\s\S]*))?$/)
  return Boolean(slash && hasDesktopCommand(provider, slash[1]) && !['compact', 'review'].includes(slash[1]))
}
export function createInitialThreadSnapshot(context: ThreadCreateContext, now: number): ThreadSnapshot {
  return { thread: { ...context, id: randomUUID(), nativeSessionId: null, title: '', pinned: false, status: 'idle', createdAt: now, updatedAt: now, generation: 1, queue: [], capabilities: threadCapabilityManifest(context.provider), connection: { state: 'closed', attempt: 0, changedAt: now } }, events: [] }
}
export function insertInitialThread(db: AppDatabase, snapshot: ThreadSnapshot, now: number): void {
  const { projectId, rootPath, workspaceId, id } = snapshot.thread
  db.transaction(() => {
    db.prepare(`INSERT OR IGNORE INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`).run(projectId, rootPath, rootPath, rootPath.split(/[\\/]/).filter(Boolean).at(-1) ?? rootPath, now, now)
    db.prepare('INSERT OR IGNORE INTO thread_project_contexts (project_id, root_path) VALUES (?, ?)').run(projectId, rootPath)
    db.prepare('INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json) VALUES (?, ?, ?, ?, ?)').run(id, workspaceId, projectId, JSON.stringify(snapshot.thread), '[]')
  })()
}

export function runStartupRecovery(params: { db: AppDatabase; history: ThreadHistory; sessions: Pick<ThreadSessionSupervisor, 'close'>; checkpoints: Pick<ThreadCheckpointService, 'failAllOpen' | 'delete'>; save: SaveFn; clearCached: (id: string) => void }): void {
  const { db, history, sessions, checkpoints, save, clearCached } = params
  // A persisted running state is not proof that its process survived a restart.
  // Only conversations whose saved state says something was still live are read in full; the rest stay on disk.
  checkpoints.failAllOpen('OXESpace restarted before this checkpoint could be finalized.')
  settleLegacyRewinds({
    ids: () => (db.prepare("SELECT id FROM conversation_threads WHERE json_extract(data_json, '$.rewind') IS NOT NULL").all() as { id: string }[]).map(row => row.id),
    read: id => history.read(id),
    save: snapshot => history.write(snapshot, { eventsFrom: snapshot.events.length }),
    deleteCheckpoint: (id, checkpointId) => checkpoints.delete(id, checkpointId)
  })
  // A stale 'queued' flag alone must not authorize a second provider call.
  // Probe only referenced operations, never load a full journal for idle queues.
  // Legacy local entries have no operation ID and keep their previous semantics.
  const uncertain = new Map<string, Set<string>>()
  const claims = db.prepare(`SELECT t.id AS threadId, json_extract(q.value, '$.id') AS itemId
    FROM conversation_threads t, json_each(t.data_json, '$.queue') q
    WHERE json_extract(q.value, '$.state') = 'sending'
      OR (json_extract(q.value, '$.state') = 'queued' AND (
        json_extract(q.value, '$.nativeId') IS NOT NULL OR
        (json_extract(q.value, '$.operationId') IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM conversation_operations op WHERE op.id = json_extract(q.value, '$.operationId')
            AND op.thread_id = t.id AND op.kind = 'queue' AND op.state = 'created'
            AND op.generation = coalesce(json_extract(t.data_json, '$.generation'), 1)
        ))))`).all() as { threadId: string; itemId: string }[]
  for (const { threadId, itemId } of claims) {
    const ids = uncertain.get(threadId) ?? new Set<string>()
    ids.add(itemId)
    uncertain.set(threadId, ids)
  }
  // A second crash must leave either the old snapshot and operation journal or both recovered.
  const recover = db.transaction((row: { id: string }) => {
    const snapshot = history.read(row.id)
    let recovered = settleUnconfirmedSends(snapshot, 'restart', uncertain.get(row.id))
    let eventsFrom = snapshot.events.length
    if (snapshot.thread.status === 'running' || snapshot.thread.status === 'approval' || snapshot.thread.cliActive
      || snapshot.turns?.some(turn => turn.status === 'running')
      || snapshot.events.some(event => (event.type === 'subagent' && event.state === 'running') ||
        (event.type === 'request' && event.request.state === 'pending'))) {
      settleVolatileThreadSnapshot(snapshot, 'restart')
      recovered = true; eventsFrom = 0
    } else {
      // An interrupted write can leave only the old sidebar summary. The
      // journal has no running subagent here. Keep the confirmed turn intact.
      if (snapshot.thread.background) { delete snapshot.thread.background; recovered = true }
      if (settleUnfinishedTools(snapshot)) { recovered = true; eventsFrom = 0 }
    }
    const operationId = snapshot.turns?.at(-1)?.operationId
    if (operationId && db.prepare("SELECT 1 FROM conversation_operations WHERE thread_id=? AND id=? AND state IN ('sent','acknowledged','running')").get(row.id, operationId)) {
      markUnknownDelivery(snapshot.thread, operationId)
      recovered = true
    }
    history.settleOpenOperations(row.id, 'unknown', 'OXESpace restarted before the provider result was confirmed.')
    if (snapshot.thread.connection && (snapshot.thread.connection.state !== 'closed' || snapshot.thread.connection.suspendedAt)) {
      snapshot.thread.connection = sessions.close(row.id); recovered = true
    }
    if (recovered) save(snapshot, { eventsFrom }, true)
  })
  const candidates = new Set(uncertain.keys())
  for (const row of db.prepare(THREADS_NEEDING_RECOVERY).all() as { id: string }[]) candidates.add(row.id)
  for (const id of candidates) {
    try { recover({ id }) } finally { clearCached(id) }
  }
  // An operation may have been journaled before any snapshot change. Avoid loading its history.
  for (const row of db.prepare(`SELECT DISTINCT thread_id FROM conversation_operations
    WHERE state NOT IN ('completed', 'failed', 'cancelled', 'unknown')`).all() as { thread_id: string }[]) {
    history.settleOpenOperations(row.thread_id, 'unknown', 'OXESpace restarted before the provider result was confirmed.')
  }
}

export function repairRecoveredThreadTitle(window: ThreadSnapshot, readFull: () => ThreadSnapshot, updateMetadata: (thread: ConversationThread) => void, onChanged: () => void): void {
  const { thread } = window
  if (!thread.nativeSessionId || (!/^Recovered (?:codex|claude) session$/i.test(thread.title) && !thread.title.startsWith('<environment_context>') && !thread.title.startsWith('<task-notification>'))) return
  const full = readFull()
  const firstPrompt = full.events.find(event => event.type === 'message' && event.role === 'user' && !taskNotification(event.text) && formatNativeUserText(event.text))
  // Earlier builds named a recovered conversation after a background-task notice; that title is replaced too.
  if (firstPrompt?.type === 'message' || thread.title.startsWith('<environment_context>') || thread.title.startsWith('<task-notification>')) {
    const title = firstPrompt?.type === 'message' ? formatNativeUserText(firstPrompt.text).replace(/\s+/g, ' ').slice(0, 80) : `Recovered ${thread.provider} session`
    full.thread.title = title; thread.title = title
    updateMetadata(full.thread); onChanged()
  }
}

export async function loadNativeHistoryPages(params: { id: string; isStopping: () => boolean; read: (id: string) => ThreadSnapshot; nativeCli?: Pick<ThreadNativeCli, 'read'>; db: AppDatabase; history: ThreadHistory }): Promise<void> {
  const { id, isStopping, read, nativeCli, db, history } = params
  // Cross a bounded number of metadata-only pages per click. Each committed cursor survives a restart.
  for (let attempt = 0; attempt < 4 && !isStopping(); attempt++) {
    const thread = read(id).thread
    const nativeSessionId = thread.nativeSessionId, generation = thread.generation, cursor = thread.nativeHistoryCursor
    if (!cursor || !nativeSessionId || !nativeCli) return
    const loaded = await nativeCli.read(thread, nativeSessionId, cursor)
    const current = read(id)
    if (current.thread.nativeSessionId !== nativeSessionId || current.thread.nativeHistoryCursor !== cursor || current.thread.generation !== generation) return
    if (loaded.cursor && loaded.cursor.before >= cursor.before) throw Error('Native history did not advance. Retry after checking the provider history file.')
    db.transaction(() => {
      history.prependNative(id, loaded.events)
      current.thread.nativeHistoryCursor = loaded.cursor
      if (!loaded.cursor) current.thread.cliNotice = undefined
      history.updateThreadMetadata(current.thread)
    })()
    if (loaded.events.length || !loaded.cursor) return
  }
}

export function applyPortableImport(snapshot: ThreadSnapshot, imported: ReturnType<ThreadPortableService['parse']>, now: number): void {
  snapshot.thread.title = imported.conversation.title || 'Imported conversation'
  Object.assign(snapshot.thread, imported.conversation.configuration, { status: 'idle', nativeSessionId: null, generation: 1, queue: [], cliActive: false })
  snapshot.events = imported.conversation.events
  snapshot.turns = imported.conversation.turns.map(turn => ({ ...turn, status: turn.status === 'running' ? 'interrupted' : turn.status, ...(turn.status === 'running' ? { completedAt: now } : {}) }))
}

export async function enqueueThreadInput(params: { id: string; text: string; attachmentIds: string[]; attachments: ThreadAttachment[]; author?: Author; origin?: ThreadSendOrigin; snapshot: ThreadSnapshot; adapter?: AgentConversationAdapter; isBusy: boolean; history: ThreadHistory; save: SaveFn; isCurrent?: () => boolean; isConnected?: () => boolean }): Promise<void> {
  const { id, text, attachmentIds, attachments, author, origin, snapshot, adapter, isBusy, history, save } = params
  const generation = snapshot.thread.generation ?? 1
  const operationId = randomUUID()
  const native = isBusy && snapshot.thread.provider !== 'codex' && !!adapter?.enqueue && !adapter.capabilities?.localQueueOnly
  const item: ThreadQueuedInput = {
    id: randomUUID(), operationId, text, attachmentIds,
    ...(attachments.length ? { attachments: stripAttachmentPaths(attachments) } : {}),
    configuration: turnConfiguration(snapshot.thread), createdAt: Date.now(), state: native ? 'sending' : 'queued',
    ...(origin === 'window' ? { origin } : {}), ...(author ? { author } : {})
  }
  // Commit the input and the operation together, before any native effect.
  const previous = snapshot.thread.queue
  snapshot.thread.queue = [...(previous ?? []), item]
  try {
    save(snapshot, { eventsFrom: snapshot.events.length, queueReservation: operationId })
  } catch (error) {
    snapshot.thread.queue = previous
    throw error
  }
  if (!native || !adapter?.enqueue) return
  let nativeId: string | undefined, uncertain = false
  try {
    nativeId = await adapter.enqueue({ ...item, state: 'queued', text: author ? wrapTeammateText(author, text) : text }, attachments)
  } catch {
    // The adapter may have accepted the item before losing the reply.
    uncertain = true
  }
  if ((snapshot.thread.generation ?? 1) !== generation || item.state !== 'sending' ||
    !snapshot.thread.queue?.includes(item) || !history.isQueueReservation(id, operationId, generation)) return
  if (params.isCurrent && !params.isCurrent()) return
  const next: ThreadQueuedInput = uncertain || params.isConnected?.() === false
    ? { ...item, state: 'unknown', error: 'Delivery could not be confirmed.', messageCode: { code: 'thread.queue.deliveryUnconfirmed', params: {} } }
    : { ...item, state: 'queued', nativeId }
  snapshot.thread.queue = snapshot.thread.queue.map(entry => entry === item ? next : entry)
  try {
    save(snapshot, { eventsFrom: snapshot.events.length, queueReceipt: operationId })
  } catch (error) {
    // Keep the persisted sending claim non-runnable until startup recovery.
    snapshot.thread.queue = snapshot.thread.queue.map(entry => entry === next ? item : entry)
    throw error
  }
}

export type Briefing = (baseline?: Parameters<typeof projectBrief>[2]) => Promise<string>

export async function prepareTurnPrompt(params: {
  id: string; snapshot: ThreadSnapshot; text: string; author?: Author; origin?: ThreadSendOrigin; accepted?: () => void
  commandService?: { prepare(thread: ConversationThread, text: string): Promise<ThreadAgentInput> }
  review?: boolean; preflight?: (thread: ConversationThread) => Promise<void>; contextOptions: Parameters<typeof resolveMentionContext>[2]
}): Promise<{ input: ThreadAgentInput; mentioned: Awaited<ReturnType<typeof resolveMentionContext>>; brief: string; checking?: Promise<unknown>; briefing?: Briefing }> {
  const { id, snapshot, text, author, origin, accepted, commandService, preflight, contextOptions } = params
  let input: ThreadAgentInput = { text }, mentioned: Awaited<ReturnType<typeof resolveMentionContext>> = { block: '', files: [] }, brief = ''
  let briefing: Briefing | undefined
  input = await commandService?.prepare(snapshot.thread, text) ?? input
  if (input.nativeCli) throw Error('This command does not have an integrated Chat handler yet.')
  // Another agent's words reach the model as a teammate's request, never as the person's (slash commands stay commands).
  if (author && !text.trim().startsWith('/')) input = { ...input, text: wrapTeammateText(author, input.text) }
  if (snapshot.thread.cliNotice && blocksThreadInput(snapshot.thread)) throw Error(snapshot.thread.cliNotice)
  assertThreadMessage(input.text, THREAD_PROMPT_MAX_CHARS)
  // OXE-577: the window's send does not wait for the account check (a cold one is a ~1.7 s CLI); the agent waits for it.
  const checking = accepted ? settledError(preflight?.(snapshot.thread)) : undefined
  if (!accepted) await preflight?.(snapshot.thread)
  // `@file` and `@changes`/`@terminal`/`@folder`/`@thread` mentions become attached content; the stored message keeps the text as typed.
  if (origin !== 'execute-plan' && !text.trim().startsWith('/')) { // Run plan (OXE-167) sends exactly the card's text: nothing is appended
    // A code excerpt can contain literal @terminal / @file text. Never expand it as user input.
    if (!params.review) mentioned = await resolveMentionContext(workingRootOf(snapshot.thread), text, contextOptions).catch(() => mentioned)
    input = { ...input, text: input.text + (mentioned.block || '') + previewNoteFor(id) + buildModeAndAgentPromptBlock(snapshot.thread).block }
    if (!snapshot.turns?.length && !snapshot.thread.nativeSessionId && !snapshot.thread.forkFromNativeSessionId) {
      const { rootPath, provider } = snapshot.thread
      briefing = baseline => projectBrief(rootPath, provider, baseline).catch(() => '')
      if (!accepted) brief = await briefing()
      if (brief) input = { ...input, text: input.text + briefBlock(brief) }
    }
  }
  if (!snapshot.thread.nativeSessionId && snapshot.thread.pendingForkContext && !text.trim().startsWith('/')) input = { ...input, text: `${snapshot.thread.pendingForkContext}\n\n${input.text}` }
  return { input, mentioned, brief, checking, briefing }
}

export function recordTurnStart(params: { snapshot: ThreadSnapshot; text: string; attachmentIds: string[]; attachments: ThreadAttachment[]; mentionedFiles: Awaited<ReturnType<typeof resolveMentionContext>>['files']; brief: string; origin?: ThreadSendOrigin; author?: Author; review?: { operationId: string } }): { turnId: string; operationId: string; eventsFrom: number } {
  const { snapshot, text, attachmentIds, attachments, mentionedFiles, brief, origin, author } = params
  snapshot.thread.status = 'running'; delete snapshot.thread.providerObservation; delete snapshot.thread.queuePause
  if (!snapshot.thread.nativeSessionId && !text.trim().startsWith('/')) delete snapshot.thread.pendingForkContext
  if (isUnnamedThreadTitle(snapshot.thread.title) && !text.trim().startsWith('/')) snapshot.thread.title = deriveThreadTitle(text)
  const turnId = randomUUID(), operationId = params.review?.operationId ?? randomUUID(), eventsFrom = snapshot.events.length
  snapshot.events.push({ type: 'message', id: turnId, role: 'user', text, ...(attachments.length ? { attachments: stripAttachmentPaths(attachments) } : {}), ...(mentionedFiles.length ? { context: mentionedFiles } : {}), ...(brief ? { brief } : {}), ...(origin === 'execute-plan' ? { origin } : {}), ...(author ? { author } : {}) })
  snapshot.turns ??= []
  snapshot.turns.push({ id: turnId, operationId, sequence: snapshot.turns.length + 1, startedAt: Date.now(), status: 'running', configuration: turnConfiguration(snapshot.thread), ...(attachmentIds.length ? { attachmentIds: [...attachmentIds] } : {}) })
  snapshot.events.push({ type: 'activity', id: `activity:${turnId}:preparing`, phase: 'preparing', at: Date.now() })
  return { turnId, operationId, eventsFrom }
}

export function normalizeLaunchFailure(error: unknown): ThreadFailure {
  const failure = error instanceof ThreadAgentError ? error.failure : threadFailure({ message: error instanceof Error ? error.message : '' })
  failure.usageUnavailable = true
  return failure
}

export function wrapLaunchError(error: unknown, failure: ThreadFailure): Error {
  if (error instanceof ThreadFolderMissingError) return new Error(error.message, { cause: error })
  return new Error(failure.code === 'session-busy' ? failure.message : 'Could not run thread agent; check Agent Settings', { cause: error })
}

// A task can be stopped from the timeline and the side panel concurrently.
// Scope acknowledgements to the live adapter and occurrence, never a provider name.
const stops = new WeakMap<AgentConversationAdapter, Map<string, Promise<void>>>()

export async function stopRunningTask(adapter: AgentConversationAdapter | undefined, events: ThreadEvent[], taskId: string): Promise<void> {
  const matches = events.filter((event): event is Extract<ThreadEvent, { type: 'subagent' }> =>
    event.type === 'subagent' && runningTaskTargets(event).includes(taskId))
  if (!matches.length) throw Error('That background task is no longer running')
  if (matches.length !== 1) throw Error('Ambiguous background task')
  if (!adapter?.capabilities.stopTasks || adapter.capabilities.taskStopScope === 'tracking' || !adapter.stopTask) throw Error('This provider cannot stop background tasks from Chat')
  const task = matches[0]
  const key = JSON.stringify([task.id, task.startedAt, taskId])
  const requests = stops.get(adapter) ?? new Map<string, Promise<void>>()
  const existing = requests.get(key)
  if (existing) return existing
  stops.set(adapter, requests)
  const request = adapter.stopTask(taskId)
  requests.set(key, request)
  try {
    await request
    // Acknowledgement is not a terminal event. Allow a deliberate retry after silence.
    setTimeout(() => requests.delete(key), STOP_ACK_RETRY_MS).unref()
  } catch (error) {
    requests.delete(key)
    throw error
  }
}

export function approvalAuditSummary(request: ThreadRequest, response: ThreadRequestResponse, grantSession?: () => void): string {
  const editedCommand = typeof response.updatedInput?.command === 'string' ? response.updatedInput.command : undefined
  const verb = grantSession || response.decision === 'acceptForSession' ? 'Allowed for the session' : response.decision === 'accept' || response.permissions ? 'Allowed' : 'Declined'
  const subject = editedCommand ? `command (edited): ${editedCommand.slice(0, 500)}` : requestSubject(request)
  return `${verb} ${subject}`
}

export async function resolveNextConfiguration(params: { snapshot: ThreadSnapshot; input: ThreadConfiguration; revision: number; fetchModels: () => Promise<ThreadModelCatalog> }): Promise<{ before: ThreadConfiguration; configuration: ThreadConfiguration }> {
  const { snapshot, input, revision, fetchModels } = params
  if (blocksThreadInput(snapshot.thread)) throw Error('Recover this conversation before changing its configuration')
  if ((snapshot.thread.configurationRevision ?? 0) !== revision) throw Error('Configuration changed. Refresh this conversation and try again.')
  const previous = snapshot.thread.pendingConfiguration ?? snapshot.thread
  const before = turnConfiguration(previous), configuration: ThreadConfiguration = mergeTurnConfiguration(previous, input)
  if (configuration.access === 'read-only') configuration.hooksEnabled = false
  if (configuration.mode === 'acceptEdits' && snapshot.thread.provider === 'codex') throw Error('Auto-accepting edits is available for Claude and Antigravity conversations')
  if (configuration.mode === 'acceptEdits' && configuration.access !== 'workspace-write') configuration.mode = 'default'
  if (input.model || input.reasoningEffort !== undefined) {
    const catalog = await fetchModels()
    configuration.model ??= catalog.defaultModel
    const model = catalog.models.find(item => item.id === configuration.model)
    if (!model) {
      if (configuration.model || catalog.defaultKnown !== false) throw Error('Select an available model')
      if (input.reasoningEffort && !catalog.models.some(value => value.efforts.includes(input.reasoningEffort!))) throw Error('This reasoning effort is not supported by any available model')
    } else {
      if (input.reasoningEffort && !model.efforts.includes(input.reasoningEffort)) throw Error('This reasoning effort is not supported by the selected model')
      if (!configuration.reasoningEffort || !model.efforts.includes(configuration.reasoningEffort)) configuration.reasoningEffort = model.defaultEffort
    }
  }
  return { before, configuration }
}

export async function applyConfiguredAdapter(params: { id: string; input: ThreadConfiguration; before: ThreadConfiguration; configuration: ThreadConfiguration; snapshot: ThreadSnapshot; adapters: Map<string, AgentConversationAdapter>; read: (id: string) => ThreadSnapshot }): Promise<ThreadSnapshot> {
  const { id, input, before, configuration, adapters, read } = params
  const adapter = adapters.get(id)
  const mcpChanged = JSON.stringify(before.disabledMcpTools ?? []) !== JSON.stringify(configuration.disabledMcpTools ?? [])
  if (adapter && (!adapter.configure || mcpChanged)) { adapters.delete(id); await adapter.dispose().catch(() => {}) }
  else if (adapter?.configure) {
    await adapter.configure(effectiveAdapterConfiguration(params.snapshot.thread, configuration)).catch(async (error: unknown) => {
      if (!/Finish the active turn before applying configuration|not connected|disposed/i.test(error instanceof Error ? error.message : '')) throw error
      adapters.delete(id); await adapter.dispose().catch(() => {})
    })
  }
  const latest = read(id)
  updateThreadPromptCacheOnConfig(latest.thread, before, configuration, Date.now())
  Object.assign(latest.thread, configuration)
  if (!configuration.disabledMcpTools) delete latest.thread.disabledMcpTools; delete latest.thread.pendingConfiguration
  // A model or account the person picks is where the conversation stays: no automatic return from a backup.
  if (input.model !== undefined || input.accountId !== undefined) delete latest.thread.failover
  return latest
}

export function configurationAuditSummary(before: ThreadConfiguration, configuration: ThreadConfiguration, isBusy: boolean): string | undefined {
  const changed = (['access', 'mode', 'customAgentId', 'approvalPolicy', 'networkAccess', 'hooksEnabled'] as const).filter(key => before[key] !== configuration[key])
  return changed.length ? `Changed ${changed.map(key => `${key} to ${String(configuration[key] ?? 'default')}`).join(', ')}${isBusy ? ' (from the next turn)' : ''}` : undefined
}

export async function applyNativeRecovery(params: { id: string; snapshot: ThreadSnapshot; nativeCli?: Pick<ThreadNativeCli, 'read'>; history: ThreadHistory }): Promise<void> {
  const { id, snapshot, nativeCli, history } = params
  if (snapshot.thread.nativeSessionId && nativeCli) {
    const loaded = await nativeCli.read(snapshot.thread, snapshot.thread.nativeSessionId)
    snapshot.events = loaded.events; snapshot.thread.nativeHistoryCursor = loaded.cursor
    history.clearNativePages(id)
    if (loaded.title) snapshot.thread.title = loaded.title
    snapshot.thread.cliNotice = loaded.truncated ? PARTIAL_NATIVE_HISTORY_NOTICE : undefined
  }
  snapshot.thread.cliActive = false; snapshot.thread.status = 'idle'
}

export function settleBusyThreadsOnShutdown(params: { busyIds: Iterable<string>; read: (id: string) => ThreadSnapshot; history: ThreadHistory; save: SaveFn }): void {
  const { busyIds, read, history, save } = params
  for (const id of busyIds) {
    try {
      const snapshot = read(id)
      if (snapshot.thread.status === 'running' || snapshot.thread.status === 'approval') {
        settleVolatileThreadSnapshot(snapshot, 'shutdown')
        history.settleOpenOperations(snapshot.thread.id, 'unknown', 'OXESpace closed before the provider result was confirmed.')
        save(snapshot)
      }
    } catch { /* Workspace removed during auth preflight. */ }
  }
}

export function applyTurnCostAndUsage(params: { id: string; snapshot: ThreadSnapshot; turn: Extract<ThreadEvent, { type: 'turn-cost' }>; now: number; save: SaveFn; usage: ThreadUsageLedger }): void {
  const { id, snapshot, turn, now, save, usage } = params
  const { type: _type, ...cost } = turn
  const source = snapshot.thread.provider === 'codex' ? 'codex-token-usage' : snapshot.thread.provider === 'antigravity' ? 'antigravity-usage' : 'claude-result-step'
  snapshot.thread.costReport = addTurnCost(repairLegacyCost(snapshot.thread.costReport), cost, now, source)
  updateThreadPromptCacheOnCost(snapshot.thread, cost, now)
  save(snapshot, { eventsFrom: snapshot.events.length })
  const model = snapshot.thread.model ?? snapshot.thread.contextReport?.model
  try { usage.record({ ...cost, ...turnSteps(snapshot), threadId: id, projectRoot: snapshot.thread.rootPath, provider: snapshot.thread.provider, ...(model ? { model } : {}), at: now }) } catch { /* best effort */ }
}

export function recordEventDiagnostic(id: string, snapshot: ThreadSnapshot, event: ThreadEvent, generation: number | undefined, sinceText: (id: string) => number | undefined): void {
  const diagnostic = { thread: id, turn: snapshot.turns?.at(-1)?.id, generation }
  switch (event.type) {
    case 'tool': case 'subagent': recordRuntime(event.type, { ...diagnostic, task: event.id, state: event.state }); break
    case 'approval': case 'request': recordRuntime(event.type, { ...diagnostic, task: event.id, state: 'pending' }); break
    case 'approval-resolved': case 'request-resolved': recordRuntime(event.type, { ...diagnostic, task: event.id }); break
    case 'completed': recordRuntime('completed', { ...diagnostic, state: event.status, durationMs: sinceText(id) }); break // OXE-577: ms since the last text
    case 'turn-accepted': case 'continuation-started': case 'connection-closed': recordRuntime(event.type, diagnostic); break
  }
}

export function prepareRequestEvent(params: { id: string; snapshot: ThreadSnapshot; event: ThreadEvent; adapter?: AgentConversationAdapter; policy: ThreadPolicy; requests: ThreadRequestRegistry; emitEvent: (id: string, event: ThreadEvent, generation?: number) => void }): void {
  const { id, snapshot, event, adapter, policy, requests, emitEvent } = params
  if (event.type === 'request') {
    event.request.generation = snapshot.thread.generation ?? 1
    const thread = snapshot.thread
    const access = thread.approvalPolicy === 'untrusted' || thread.mode === 'ask' || thread.mode === 'plan' ? undefined
      : effectiveAdapterConfiguration(thread, { access: thread.access, mode: thread.mode, customAgentId: thread.customAgentId }).access
    const evaluated = policy.evaluate(thread.rootPath, event.request, access, id, mcpRequestScope(adapter, thread))
    if (evaluated) attachPolicy(event.request, evaluated)
    else delete event.request.policy
    if (adapter?.respondRequest) requests.register(id, event.request, response => adapter.respondRequest!(event.id, response), expired => {
      try { emitEvent(id, { type: 'request-resolved', id: expired.id, state: 'expired', resolution: 'unknown', resolvedAt: expired.resolvedAt }, expired.generation) }
      catch { /* The conversation may have been deleted while the timer was pending. */ }
    })
  } else if (event.type === 'request-resolved' && event.state !== 'pending') {
    requests.settle(id, event.id, event.state)
  }
}

export function syncBackgroundSummary(snapshot: ThreadSnapshot): boolean {
  const background = sessionBackground(snapshot.events)
  if (JSON.stringify(background) === JSON.stringify(snapshot.thread.background)) return false
  if (background) snapshot.thread.background = background
  else delete snapshot.thread.background
  return true
}

export function buildAdapterStartOptions(thread: ConversationThread): Parameters<AgentConversationAdapter['start']>[0] {
  return { rootPath: thread.rootPath, nativeSessionId: thread.nativeSessionId ?? thread.forkFromNativeSessionId ?? null, ...effectiveAdapterConfiguration(thread, { model: thread.model, reasoningEffort: thread.reasoningEffort, access: thread.access, networkAccess: thread.networkAccess ?? false, approvalPolicy: thread.approvalPolicy ?? 'on-request', mode: thread.mode, hooksEnabled: thread.hooksEnabled ?? false }) }
}

// Never let a new generation inherit the session or grants of a retired adapter.
const adapterOwners = new WeakMap<AgentConversationAdapter, string>()

/** Snapshot the principal before yielding, since the thread object can be updated in place. */
function runtimeOwner(thread: ConversationThread): string {
  return JSON.stringify([thread.id, thread.generation ?? 1, thread.provider, thread.accountId, thread.agentProfileId,
    thread.workspaceId, thread.projectId, thread.rootPath])
}

export async function openAndStartAdapter(params: {
  current: () => ConversationThread
  id: string; thread: ConversationThread; runPreflight: boolean
  suspending: Map<string, Promise<void>>; adapters: Map<string, AgentConversationAdapter>
  lastActivity: Map<string, IdleActivity>; sessionGrants: Set<string>; sessions: ThreadSessionSupervisor
  isStopping: () => boolean; assertNativeSessionAvailable: () => void; preflight?: (thread: ConversationThread) => Promise<void>
  hostsProxy?: { grant(origin: { conversationId: string }): { env: Record<string, string>; revoke(): void } }
  factory: (thread: ConversationThread, extraEnv?: Record<string, string>) => Promise<AgentConversationAdapter>
  read: (id: string) => ThreadSnapshot; save: SaveFn; onEvent: (id: string, event: ThreadEvent, generation: number) => void
}): Promise<AgentConversationAdapter> {
  const { id, thread, runPreflight, suspending, adapters, lastActivity, sessionGrants, sessions, isStopping, assertNativeSessionAvailable, preflight, hostsProxy, factory, read, save, onEvent } = params
  const owner = runtimeOwner(thread)
  const assertOwner = (expected?: AgentConversationAdapter): void => {
    if (isStopping()) throw Error('Application is shutting down')
    if (runtimeOwner(params.current()) !== owner || adapters.get(id) !== expected) throw Error('Conversation runtime changed during connection')
  }
  await suspending.get(id)
  const existing = adapters.get(id)
  assertOwner(existing)
  const reusable = existing && adapterOwners.get(existing) === owner && !existing.closed && await existing.canReuse?.() !== false
  assertOwner(existing)
  if (existing && reusable && !existing.closed) {
    markChat('reused')
    lastActivity.set(id, { at: Date.now(), source: 'reuse' })
    return existing
  }
  if (existing) {
    adapters.delete(id)
    lastActivity.delete(id)
    if (!existing.closed) await existing.dispose()
    assertOwner()
  }
  assertNativeSessionAvailable()
  if (runPreflight) {
    await preflight?.(thread)
    assertOwner()
  }
  if (!sessions.get(id) && thread.connection) sessions.restore(id, thread.connection)
  if (!sessions.canAttempt(id)) throw Error(`Provider connection is cooling down until ${new Date(sessions.get(id)!.nextRetryAt!).toLocaleTimeString()}.`)
  const connecting = read(id); connecting.thread.connection = sessions.begin(id); save(connecting, { eventsFrom: connecting.events.length })
  let adapter: AgentConversationAdapter | undefined
  let revoke: (() => void) | undefined
  try {
    const grant = hostsProxy?.grant({ conversationId: id })
    if (grant) revoke = () => grant.revoke()
    markConnection('factoryStart')
    adapter = await factory({ ...thread }, grant?.env)
    markConnection('factoryEnd')
    if (revoke) {
      const release = revoke, dispose = adapter.dispose.bind(adapter)
      let closing: Promise<void> | undefined
      adapter.dispose = () => closing ??= dispose().finally(release)
      revoke = undefined
    }
    assertOwner()
    adapterOwners.set(adapter, owner)
    adapters.set(id, adapter); lastActivity.set(id, { at: Date.now(), source: 'connect' }); sessionGrants.delete(id)
    const latest = read(id)
    latest.thread.capabilities = threadCapabilityManifest(latest.thread.provider, adapter.capabilities, false, adapter.evidence, latest.thread)
    save(latest, { eventsFrom: latest.events.length })
    const owned = adapter, generation = latest.thread.generation ?? 1
    markConnection('adapterStart')
    await adapter.start(buildAdapterStartOptions(latest.thread), event => { if (adapters.get(id) === owned) onEvent(id, event, generation) })
    assertOwner(adapter)
    if (adapter.closed) throw Error('Provider closed during connection')
    markConnection('adapterReady')
    const connected = read(id)
    connected.thread.capabilities = threadCapabilityManifest(connected.thread.provider, adapter.capabilities, true, adapter.evidence, connected.thread)
    connected.thread.connection = sessions.connected(id)
    save(connected, { eventsFrom: connected.events.length })
    return adapter
  } catch (cause) {
    const replaced = adapter && adapters.get(id) !== adapter
    if (adapter && !replaced) { adapters.delete(id); lastActivity.delete(id) }
    revoke?.()
    await adapter?.dispose().catch(() => {})
    const error = explainMissingFolder(cause, thread.rootPath)
    if (!replaced) try {
      assertOwner()
      const degraded = read(id)
      degraded.thread.connection = sessions.failed(id, error instanceof Error ? error.message : 'Provider connection failed')
      save(degraded, { eventsFrom: degraded.events.length })
    } catch { /* deleted, replaced or shutting down */ }
    throw error
  }
}

/** The remote gateway subscribes to '*' for all conversations. Thread ids are UUIDs. */
export class ThreadChangeListeners {
  private readonly byThread = new Map<string, Set<(id: string) => void>>()

  subscribe(id: string, listener: (id: string) => void): () => void {
    const listeners = this.byThread.get(id) ?? new Set<(id: string) => void>()
    listeners.add(listener)
    this.byThread.set(id, listeners)
    return () => {
      if (listeners.delete(listener) && !listeners.size) this.byThread.delete(id)
    }
  }

  emit(id: string): void {
    for (const listener of [...this.byThread.get(id) ?? [], ...this.byThread.get('*') ?? []]) listener(id)
  }
}

/** Concurrent callers must share the same provider process until startup settles. */
export function connectAdapterOnce(connecting: Map<string, { owner: string; promise: Promise<AgentConversationAdapter> }>,
  params: Parameters<typeof openAndStartAdapter>[0]): Promise<AgentConversationAdapter> {
  const { id } = params
  const pending = connecting.get(id)
  const owner = runtimeOwner(params.thread)
  if (pending) return pending.owner === owner ? pending.promise : Promise.reject(Error('Conversation runtime changed during connection'))
  // Check synchronously before publishing the pending connection. Two simultaneous
  // configuration commands must not both wait for (or reject) each other.
  try { params.assertNativeSessionAvailable() } catch (error) { return Promise.reject(error) }
  const opening = openAndStartAdapter(params)
  connecting.set(id, { owner, promise: opening })
  const release = (): void => { if (connecting.get(id)?.promise === opening) connecting.delete(id) }
  opening.then(release, release)
  return opening
}

/** Make the committed snapshot available to listeners only after the journal write succeeds. */
export function persistSnapshot(history: ThreadHistory, snapshots: ThreadSnapshotCache, snapshot: ThreadSnapshot, options: ThreadHistoryWriteOptions | undefined, preserveUpdatedAt: boolean): void {
  const metadataOnly = Boolean(options && options.eventsFrom === snapshot.events.length && !options.operationId && !options.continuedToolIds)
  if (!metadataOnly) {
    const nextPrs = mergeLinkedPrs(snapshot.thread.linkedPrs, extractLinkedPrsFromEvents(snapshot.events.slice(options?.eventsFrom ?? 0)))
    if (nextPrs) snapshot.thread.linkedPrs = nextPrs
  }
  if (!preserveUpdatedAt && !metadataOnly) snapshot.thread.updatedAt = Date.now()
  if (!options) history.rewriteHistory(snapshot)
  else if (options.startTurnId || options.continuedToolIds || options.queueReservation || options.queueReceipt) history.write(snapshot, options)
  else if (metadataOnly) history.updateThreadMetadata(snapshot.thread)
  else history.persistFrom(snapshot, options.eventsFrom ?? 0, options.operationId)
  snapshots.delete(snapshot.thread.id); snapshots.set(snapshot.thread.id, snapshot)
  snapshots.trim()
}

export function trackFinalization(tasks: Set<Promise<void>>, task: Promise<void>): void {
  tasks.add(task)
  void task.finally(() => tasks.delete(task)).catch(() => {})
}
