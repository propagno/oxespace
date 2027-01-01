import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import type {
  DelegationBranchIntent, DelegationCheckout, DelegationDiffSummary, DelegationInput,
  DelegationState, DelegationSurface, DelegationTask
} from '../../../../shared/types/delegation'
import type { WorktreeProvisionReport } from '../../../../shared/types/repo-config'
import type { AgentExecution } from '../execution-registry'
import { MainMessageError } from '../../ipc/main-message-error'
import { mainMessage, type MainMessage } from '../../../../shared/messages'
import { englishText } from '../../agent-text'

export const TERMINAL_DELEGATION_STATES = new Set<DelegationState>(['cancelled', 'approved'])
export const PROJECT_ACTIVE_DELEGATION_LIMIT = 4
export const GLOBAL_ACTIVE_DELEGATION_LIMIT = 12
export const DELEGATION_PREVIEW_TTL_MS = 300_000
export const DELEGATION_PREVIEW_MAX_ENTRIES = 100

export interface DelegationPreviewEntry {
  workspaceId: string
  objective: string
  intent: string
  baseSha: string
  branch: string
  path: string
  expires: number
}

export interface DelegationSurfaceOwner { kind: 'pane' | 'thread'; id: string }

export interface NormalizedDelegationInput {
  schemaVersion: 2
  key: string
  agentProfileId: string
  objective: string
  handoff: string
  acceptance: string
  targetWorkspaceId: string
  mode: 'analysis' | 'isolated-change'
  surface: DelegationSurface
  branchIntent: DelegationBranchIntent
  evidenceFiles: string[]
  sourceThreadIds?: string[]
  includeMemory?: boolean
  dependsOn?: string[]
}

export const isActiveDelegationState = (state: DelegationState): boolean =>
  state === 'starting' || state === 'accepted' || state === 'blocked'

export const isRestartInterruptibleState = (state: DelegationState): boolean =>
  state === 'preparing' || isActiveDelegationState(state)

export const isRecoverableDelegationState = (state: DelegationState): boolean =>
  state === 'failed' || state === 'interrupted'

export function canonicalPath(value: string): string {
  const canonical = resolve(value)
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical
}

export function isDelegatedExecution(task: DelegationTask, execution: AgentExecution): boolean {
  return task.paneId === execution.paneId ||
    (task.destinationThreadId !== undefined && execution.owner.kind === 'thread' && execution.owner.id === task.destinationThreadId)
}

export function parseSurfaceOwnerId(paneId: string): DelegationSurfaceOwner {
  return paneId.startsWith('thread:') ? { kind: 'thread', id: paneId.slice(7) } : { kind: 'pane', id: paneId }
}

export function isExecutionInTaskScope(task: DelegationTask, execution: AgentExecution, project: string, isOrigin: boolean): boolean {
  const expectedWorkspaceId = isOrigin ? (task.originWorkspaceId ?? task.workspaceId) : task.workspaceId
  const expectedProject = isOrigin ? (task.originProjectId ?? task.project) : task.project
  return execution.workspaceId === expectedWorkspaceId && project === expectedProject
}

export function canReconnectRequesterScope(task: DelegationTask, execution: AgentExecution, project: string): boolean {
  const originWorkspaceId = task.originWorkspaceId ?? task.workspaceId
  const originProjectId = task.originProjectId ?? task.project
  return Boolean(task.originCwd) &&
    execution.workspaceId === originWorkspaceId &&
    project === originProjectId &&
    canonicalPath(execution.canonicalRoot) === canonicalPath(task.originCwd!) &&
    !isDelegatedExecution(task, execution)
}

export function validateDelegationObjective(objective: string): string {
  if (typeof objective !== 'string' || !objective.trim() || objective.length > 2000) throw new Error('Invalid objective')
  return objective.trim()
}

export function validateTargetWorkspaceId(id: string): void {
  if (typeof id !== 'string' || !id || id.length > 128) throw new Error('Invalid target workspace')
}

export function validateDelegationInput(input: DelegationInput): void {
  for (const field of ['key', 'agentProfileId', 'objective', 'handoff', 'acceptance'] as const) {
    if (typeof input[field] !== 'string' || !input[field].trim() || input[field].length > (field === 'handoff' ? 16000 : 2000)) {
      throw new Error(`Invalid ${field}`)
    }
  }
  if (input.mode !== undefined && !['analysis', 'isolated-change'].includes(input.mode)) throw new Error('Invalid execution mode')
  if (input.schemaVersion !== undefined && input.schemaVersion !== 2) throw new Error('Invalid delegation schema version')
  if (input.surface !== undefined && !['thread', 'terminal'].includes(input.surface)) throw new Error('Invalid delegation surface')
  if (input.schemaVersion === 2 && !input.surface) throw new Error('Choose Chat or a Code terminal as the delegation destination')
  if (input.branchIntent !== undefined && (!input.branchIntent || typeof input.branchIntent !== 'object' || !['existing', 'create', 'generated'].includes(input.branchIntent.strategy))) {
    throw new Error('Invalid branch intent')
  }
  if (input.evidenceFiles !== undefined && (!Array.isArray(input.evidenceFiles) || input.evidenceFiles.length > 8 || input.evidenceFiles.some(p => typeof p !== 'string' || !p || p.length > 512))) {
    throw new Error('Invalid evidence selection')
  }
  if (input.sourceThreadIds !== undefined && (!Array.isArray(input.sourceThreadIds) || input.sourceThreadIds.length > 5 || new Set(input.sourceThreadIds).size !== input.sourceThreadIds.length || input.sourceThreadIds.some(id => typeof id !== 'string' || !/^[a-f\d-]{36}$/i.test(id)))) {
    throw new Error('Select up to five distinct conversations')
  }
  if (input.includeMemory !== undefined && typeof input.includeMemory !== 'boolean') throw new Error('Invalid AI Memory selection')
  if (input.dependsOn !== undefined && (!Array.isArray(input.dependsOn) || input.dependsOn.length > 12 || new Set(input.dependsOn).size !== input.dependsOn.length || input.dependsOn.some(id => typeof id !== 'string' || !id.trim() || id.length > 128))) {
    throw new Error('Invalid task dependencies')
  }
  const code = input.codeDependencies
  if (code !== undefined && (!Array.isArray(code) || code.length > 12 || new Set(code).size !== code.length ||
    code.some(id => !input.dependsOn?.includes(id)))) throw new Error('Invalid code dependencies')
  if (input.targetWorkspaceId !== undefined) validateTargetWorkspaceId(input.targetWorkspaceId)
}

export function validateSurfaceOwner(owner: DelegationSurfaceOwner): void {
  if (!owner || !['pane', 'thread'].includes(owner.kind) || typeof owner.id !== 'string' || !owner.id || owner.id.length > 128) {
    throw new Error('Invalid delegation origin')
  }
}

export function validateProgressUpdate(state: string, text: string): DelegationState {
  if (!['accepted', 'blocked', 'review'].includes(state)) throw new Error('Expected accepted, blocked or review')
  if (!text?.trim() || text.length > 12000) throw new Error('Provide a bounded progress/result summary')
  return state as DelegationState
}

export function validateBoundedMessage(text: string): void {
  if (!text?.trim() || text.length > 12000) throw new Error('Provide a bounded message')
}

export function normalizeBoundedUserMessage(text: string): string {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  if (!trimmed || trimmed.length > 12000) throw new Error('Provide a bounded message')
  return trimmed
}

export function validateCheckpointText(text: string): string {
  if (!text?.trim() || Buffer.byteLength(text) > 12000) throw new Error('Provide a bounded checkpoint summary')
  return text.trim()
}

export function validateInboxCursor(after?: number): void {
  if (after !== undefined && (!Number.isSafeInteger(after) || after < 0)) throw new Error('Invalid cursor')
}

export function normalizeDelegationInput(input: DelegationInput, targetId: string): NormalizedDelegationInput {
  return {
    schemaVersion: 2 as const,
    key: input.key,
    agentProfileId: input.agentProfileId,
    objective: input.objective,
    handoff: input.handoff,
    acceptance: input.acceptance,
    targetWorkspaceId: targetId,
    mode: input.mode ?? 'isolated-change',
    surface: input.surface ?? 'terminal',
    branchIntent: input.branchIntent ?? { strategy: 'generated' as const },
    evidenceFiles: input.evidenceFiles ?? [],
    ...(input.sourceThreadIds?.length ? { sourceThreadIds: input.sourceThreadIds } : {}),
    ...(input.includeMemory !== undefined ? { includeMemory: input.includeMemory } : {}),
    ...(input.dependsOn?.length ? { dependsOn: input.dependsOn } : {}),
    ...(input.codeDependencies?.length ? { codeDependencies: input.codeDependencies } : {})
  }
}

export function hashDelegationPayload(normalized: NormalizedDelegationInput): string {
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex')
}

export function assertIdempotentMatch(
  existing: DelegationTask,
  input: DelegationInput,
  targetId: string,
  payloadHash: string,
  request: { id: string; hash: string } | undefined,
  originExecutionId: string
): void {
  const legacyHash = createHash('sha256').update(JSON.stringify({
    key: input.key, agentProfileId: input.agentProfileId, objective: input.objective, handoff: input.handoff,
    acceptance: input.acceptance, targetWorkspaceId: targetId, mode: input.mode ?? 'isolated-change',
    evidenceFiles: input.evidenceFiles ?? []
  })).digest('hex')
  if (JSON.stringify(existing.dependsOn ?? []) !== JSON.stringify(input.dependsOn ?? []) ||
    JSON.stringify(existing.codeDependencies ?? []) !== JSON.stringify(input.codeDependencies ?? [])) throw new Error('Idempotency key already used with different input')
  const legacyCompatible = !existing.schemaVersion && !input.schemaVersion && !input.branchIntent && !input.surface && request?.hash === legacyHash
  if (request && request.hash !== payloadHash && !legacyCompatible) throw new Error('Idempotency key already used with different input')
  for (const field of ['agentProfileId', 'objective', 'handoff', 'acceptance'] as const) {
    if (existing[field] !== input[field]) throw new Error('Idempotency key already used with different input')
  }
  if (existing.originExecutionId !== originExecutionId) {
    throw new Error('TASK_ADOPTION_REQUIRED: ask the user to reconnect this task in Workspace settings')
  }
}

export function prunePreviewCache(previews: Map<string, DelegationPreviewEntry>, now = Date.now()): void {
  for (const [id, preview] of previews) if (preview.expires < now) previews.delete(id)
  if (previews.size >= DELEGATION_PREVIEW_MAX_ENTRIES) {
    const oldestKey = previews.keys().next().value
    if (oldestKey !== undefined) previews.delete(oldestKey)
  }
}

export function createPreviewEntry(
  workspaceId: string,
  objective: string,
  branchIntent: DelegationInput['branchIntent'],
  checkout: Pick<DelegationCheckout, 'baseSha' | 'branch' | 'path'>,
  now = Date.now()
): DelegationPreviewEntry {
  return {
    workspaceId, objective, intent: JSON.stringify(branchIntent ?? { strategy: 'generated' }),
    baseSha: checkout.baseSha, branch: checkout.branch, path: checkout.path, expires: now + DELEGATION_PREVIEW_TTL_MS
  }
}

export function assertPreviewMatchesInput(
  preview: DelegationPreviewEntry | undefined,
  targetId: string,
  objective: string,
  branchIntent: NormalizedDelegationInput['branchIntent'],
  now = Date.now()
): void {
  if (!preview || preview.expires < now || preview.workspaceId !== targetId || preview.objective !== objective.trim() || preview.intent !== JSON.stringify(branchIntent)) {
    throw new MainMessageError(mainMessage('delegation.previewExpired', {}), 'CHECKOUT_PREVIEW_EXPIRED: preview the checkout again')
  }
}

export function assertPreviewMatchesCheckout(
  preview: DelegationPreviewEntry | undefined,
  checkout: Pick<DelegationCheckout, 'baseSha' | 'branch' | 'path'>
): void {
  if (preview && (preview.baseSha !== checkout.baseSha || preview.branch !== checkout.branch || preview.path !== checkout.path)) {
    throw new MainMessageError(mainMessage('delegation.previewChanged', {}), 'CHECKOUT_PREVIEW_CHANGED: preview the checkout again')
  }
}

export function buildCapabilitiesResult(enabled: boolean, child: DelegationTask | undefined, activeCount: number, globalActiveCount: number) {
  return {
    enabled, role: child ? 'executor' : 'origin',
    canDelegate: enabled && !child && activeCount < PROJECT_ACTIVE_DELEGATION_LIMIT && globalActiveCount < GLOBAL_ACTIVE_DELEGATION_LIMIT,
    globalActiveCount, globalLimit: GLOBAL_ACTIVE_DELEGATION_LIMIT,
    activeCount, limit: PROJECT_ACTIVE_DELEGATION_LIMIT, taskId: child?.id ?? null,
    reason: !enabled ? 'PROJECT_OPT_IN_REQUIRED' : child ? 'RECURSIVE_DELEGATION_DISABLED' :
      activeCount >= PROJECT_ACTIVE_DELEGATION_LIMIT ? 'CONCURRENCY_LIMIT' : globalActiveCount >= GLOBAL_ACTIVE_DELEGATION_LIMIT ? 'GLOBAL_CONCURRENCY_LIMIT' : null
  }
}

export function buildPreviewResult(previewId: string, workspaceId: string, targetName: string, checkout: DelegationCheckout, enabled: boolean) {
  return {
    previewId, targetWorkspaceId: workspaceId, targetName, checkout, ready: enabled,
    reason: enabled ? null : 'PROJECT_OPT_IN_REQUIRED',
    effects: [
      checkout.reuseExistingWorktree ? 'Reuse selected destination worktree' : 'Create isolated destination worktree',
      'Start an independent persistent Chat conversation',
      'Persist handoff, operation journal and native session binding'
    ]
  }
}

export function buildPreflightResult(
  targetWorkspaceId: string,
  targetName: string,
  checkout: DelegationCheckout,
  originEnabled: boolean,
  targetEnabled: boolean
) {
  const ready = originEnabled && targetEnabled
  return {
    targetWorkspaceId, targetName, baseSha: checkout.baseSha, checkout, ready,
    reason: ready ? null : 'PROJECT_OPT_IN_REQUIRED',
    effects: [
      checkout.reuseExistingWorktree ? 'reuse selected destination worktree' : 'create isolated destination worktree',
      'start independent agent session',
      'persist local task, handoff and recovery binding'
    ],
    limits: { projectActiveTasks: PROJECT_ACTIVE_DELEGATION_LIMIT, globalActiveTasks: GLOBAL_ACTIVE_DELEGATION_LIMIT, evidenceBytes: 64000, evidenceFiles: 8 },
    automaticWakeUp: false,
    analysisIsSandboxed: false
  }
}

export function buildFallbackCheckout(task: DelegationTask): DelegationCheckout {
  return {
    strategy: task.branchIntent?.strategy ?? 'generated', branch: task.branch, baseRef: task.baseSha,
    baseSha: task.baseSha, path: task.path, createBranch: true, reuseExistingWorktree: false, fetchBase: false, resolvedAt: task.createdAt
  }
}

export function formatProvisionReportEvent(provisionReport: WorktreeProvisionReport | undefined): string | null {
  if (!provisionReport || (provisionReport.skipped.length === 0 && provisionReport.hookStatus !== 'failed' && provisionReport.hookStatus !== 'unverifiable' && provisionReport.hookStatus !== 'skipped-untrusted')) {
    return null
  }
  const parts: string[] = []
  if (provisionReport.linked.length) parts.push(`linked=${provisionReport.linked.length}`)
  if (provisionReport.copied.length) parts.push(`copied=${provisionReport.copied.length}`)
  if (provisionReport.skipped.length) parts.push(`skipped=${provisionReport.skipped.length}`)
  if (provisionReport.hookStatus !== 'none') parts.push(`hook=${provisionReport.hookStatus}`)
  if (provisionReport.hookOutputTail) parts.push(`output=${provisionReport.hookOutputTail.slice(-300)}`)
  return parts.join('; ')
}

export function buildNewSessionRecoveryContext(task: DelegationTask): string {
  return `Previous confirmed context:\n${task.context ?? task.handoff}\nLatest checkpoint:\n${task.lastReport ?? 'None'}\nLatest message:\n${task.lastMessage ?? 'None'}`
}

export function parseDiffSummary(shortstat: string, statusOut: string): DelegationDiffSummary {
  const untracked = statusOut ? statusOut.split(/\r?\n/).filter(line => line.startsWith('?? ')).length : 0
  const filesMatch = shortstat.match(/(\d+)\s+files?\s+changed/)
  const insMatch = shortstat.match(/(\d+)\s+insertions?\(\+\)/)
  const delMatch = shortstat.match(/(\d+)\s+deletions?\(-\)/)
  return {
    filesChanged: (filesMatch ? Number(filesMatch[1]) : 0) + untracked,
    insertions: insMatch ? Number(insMatch[1]) : 0,
    deletions: delMatch ? Number(delMatch[1]) : 0,
    summary: shortstat || (untracked ? `${untracked} untracked` : '')
  }
}

export function buildControlEventText(action: string): string {
  return action === 'cancel' ? 'Cancelled. Worktree and code preserved.' : action
}

export function isInboxAccessDenialError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /COORDINATION_ACCESS_DENIED|CROSS_PROJECT_CONSENT_REQUIRED|outside this execution scope/.test(message)
}

export function buildEnableSettingsError(projectName: string | undefined, fallback: string): MainMessageError {
  return new MainMessageError(mainMessage('delegation.enableSettingsFirst', projectName ? { project: projectName } : {}), fallback)
}

/**
 * Requester control stays with its session (B6.2): the agent reads the catalog's English text (`englishText`), and
 * `reason` carries the C3 code for any window that shows it.
 */
export class DelegationRequesterLiveError extends Error {
  readonly code = 'delegation.requester.live'
  readonly reason: MainMessage = mainMessage('delegation.requester.live', {})
  constructor() {
    super(englishText(mainMessage('delegation.requester.live', {})))
    this.name = 'DelegationRequesterLiveError'
  }
}
