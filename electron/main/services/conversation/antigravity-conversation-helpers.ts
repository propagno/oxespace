import type {
  ThreadAttachment, ThreadConfiguration, ThreadEvent, ThreadFailure, ThreadFileChange, ThreadModel,
  ThreadRequest, ThreadRequestQuestion, ThreadRequestResponse
} from '../../../../shared/types/thread'
import { ThreadAgentError, threadFailure } from './thread-failure'
import { ANTIGRAVITY_FILE_KINDS, type AntigravityAccess, type AntigravityPermissionOption } from './antigravity-acp-policy'

// A completed tool call carries its whole output in one frame; keep a finite ceiling.
export const MAX_ACP_FRAME_BYTES = 32 * 1024 * 1024
// The whole of what Antigravity says when its own run broke, with or without the warning sign in front.
export const TERMINATED_BY_ERROR = /^[^\p{L}]*Agent execution terminated due to error\.?$/iu
// A turn is one `session/prompt` request that answers only when the turn ends, which can take hours.
export const TURN_TIMEOUT_MS = 12 * 60 * 60 * 1000
export const REACTIVE_IDLE_SETTLE_MS = 1_500
export const STEER_CANCEL_GRACE_MS = 1_500
export const CANCEL_GRACE_MS = 3_000
export const MAX_QUEUED_ITEMS = 100
export const REACTIVE_END_UPDATES = new Set(['turn_completed', 'turn_end', 'agent_turn_end', 'turn_finished'])
export const METADATA_UPDATES = new Set(['available_commands_update', 'config_option_update'])

export interface ToolCall { id: string; title: string; kind: string; status: string; paths: string[]; command: string; output: string; diffs: { path: string; added: boolean }[]; startedAt: number; outputTruncated?: boolean; rawInput?: Record<string, unknown> }
export interface PendingRequest {
  rpcId: string | number
  method: string
  kind: 'approval' | 'question'
  options: AntigravityPermissionOption[]
  request: ThreadRequest
  guarded: boolean
  questions?: ThreadRequestQuestion[]
}
export interface QueuedPrompt { nativeId: string; text: string; attachments: ThreadAttachment[] }
export interface TurnCost { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheCreationTokens?: number }

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
export function text(value: unknown): string { return typeof value === 'string' ? value : '' }
export function list(value: unknown): unknown[] { return Array.isArray(value) ? value : [] }
export function amount(value: unknown): number | undefined { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e9 ? value : undefined }

/** Launch flags of `agy acp`: sandboxed unless the conversation has full access; nothing is auto-approved unless it also never asks. */
export function antigravityLaunchArgs(configuration: Pick<ThreadConfiguration, 'access' | 'approvalPolicy'>): string[] {
  const full = configuration.access === 'full-access'
  return ['acp', ...(full ? [] : ['--sandbox']), ...(full && configuration.approvalPolicy === 'never' ? ['--dangerously-skip-permissions'] : [])]
}

/**
 * `gemini-4-carbon-low|medium|high` are one model with three reasoning levels. A name with a single level
 * (`gpt-oss-120b-medium`) is that model's own id and is kept whole.
 */
export function antigravityModels(entries: { id: string; label: string }[]): ThreadModel[] {
  const valid = entries.filter(entry => /^[a-z0-9][a-z0-9._:/-]*$/i.test(entry.id))
  const split = (id: string): RegExpExecArray | null => /^(.+)-(low|medium|high)$/.exec(id)
  const levels = new Map<string, Set<string>>()
  for (const entry of valid) {
    const match = split(entry.id)
    if (match) levels.set(match[1], (levels.get(match[1]) ?? new Set<string>()).add(match[2]))
  }
  const models = new Map<string, ThreadModel>()
  for (const entry of valid) {
    const match = split(entry.id)
    const grouped = match && (levels.get(match[1])?.size ?? 0) > 1 ? match : null
    const id = grouped ? grouped[1] : entry.id
    if (models.has(id)) continue
    const efforts = grouped ? ['low', 'medium', 'high'].filter(level => levels.get(id)!.has(level)) : []
    const label = (grouped ? entry.label.replace(/\s*\((?:low|medium|high)\)\s*$/i, '') : entry.label).slice(0, 120) || id
    models.set(id, { id, label, description: '', efforts, ...(efforts.length ? { defaultEffort: efforts.includes('medium') ? 'medium' : efforts[0] } : {}) })
  }
  return [...models.values()].slice(0, 100)
}

/** The lines of `agy models`: `<id>\t<name>`; anything else (its progress line) is skipped. */
export function parseAntigravityModels(output: string): ThreadModel[] {
  return antigravityModels(output.split(/\r?\n/).flatMap(line => {
    const [id, label, extra] = line.split('\t')
    return id && label && extra === undefined ? [{ id: id.trim(), label: label.trim() }] : []
  }))
}

/** Used when `agy models` cannot run: the names it listed when this adapter was verified (agy 1.5.5). */
export const ANTIGRAVITY_FALLBACK_MODELS: ThreadModel[] = antigravityModels([
  ...[['gemini-4-carbon', 'Gemini 4 Carbon'], ['gemini-4-argon', 'Gemini 4 Argon'], ['gemini-3.8-flash', 'Gemini 3.8 Flash'], ['claude-opus-5-5', 'Claude Opus 5.5'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5']]
    .flatMap(([id, label]) => ['low', 'medium', 'high'].map(level => ({ id: `${id}-${level}`, label: `${label} (${level[0].toUpperCase()}${level.slice(1)})` }))),
  { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' }
])

export function errorText(error: unknown): string {
  return [error instanceof Error ? error.message : String(error), error instanceof ThreadAgentError ? error.failure.detail ?? '' : ''].filter(Boolean).join(' ')
}
export function isUnsupportedMethodError(error: unknown): boolean {
  return /method not found|not supported|unsupported|unknown method/i.test(errorText(error))
}
export function isUnsupportedModeError(error: unknown): boolean {
  return /method not found|not supported|unsupported|unknown mode|invalid mode/i.test(errorText(error))
}
export function isAuthRequiredError(detail: string): boolean {
  return /auth(?:entication|orization)? ?(?:is )?required|auth_required|not (?:logged|signed) in|log ?in (?:first|required)|unauthenticated/i.test(detail)
}
export function toThreadFailure(error: unknown): ThreadFailure {
  return error instanceof ThreadAgentError ? error.failure : threadFailure({ message: errorText(error) })
}
export function promptRetryDelayMs(attempt: number): number { return Math.min(1_000, 150 * (attempt + 1)) }
export function parseTurnCost(usage: Record<string, unknown>): TurnCost {
  return { inputTokens: amount(usage.inputTokens), outputTokens: amount(usage.outputTokens), cacheReadTokens: amount(usage.cachedReadTokens), cacheCreationTokens: amount(usage.cachedWriteTokens) }
}
export function hasTurnCost(cost?: TurnCost): boolean { return Boolean(cost && Object.values(cost).some(value => value !== undefined)) }

export function stopReasonFailure(reason: string): ThreadFailure {
  // The words below are OXESpace's; the provider's own reason travels as the provider code.
  const message = reason === 'max_tokens' ? 'The model stopped at its token limit; the context window is full.'
    : reason === 'refusal' ? 'The model refused to continue this turn.'
      : reason === 'max_turn_requests' ? 'The turn reached its limit of model requests.'
        : 'The agent ended the turn without a known reason.'
  return { ...threadFailure({ message }), ...(/^[a-z_]{1,40}$/.test(reason) ? { providerCode: reason } : {}), usageUnavailable: true }
}

/** The shell line of an `execute` call: a string, or an argv list. */
export function commandText(input: Record<string, unknown>): string {
  const value = input.command ?? input.cmd ?? input.CommandLine ?? input.commandLine
  const head = typeof value === 'string' ? [value] : Array.isArray(value) ? value : []
  const args = Array.isArray(input.args) ? input.args : []
  return [...head, ...args].filter((part): part is string => typeof part === 'string').join(' ').slice(0, 12_000)
}

/** `tool_call` opens a call and `tool_call_update` sends only what changed, so the call is kept and merged. */
export function mergeToolCall(tools: Map<string, ToolCall>, update: Record<string, unknown>, now = Date.now()): ToolCall | null {
  const id = text(update.toolCallId)
  if (!id) return null
  if (!tools.has(id) && tools.size >= 500) {
    const finished = [...tools.values()].find(call => ['completed', 'failed', 'cancelled'].includes(call.status))
    if (finished) tools.delete(finished.id)
    else return null
  }
  const call = tools.get(id) ?? { id, title: '', kind: 'other', status: 'pending', paths: [], command: '', output: '', diffs: [], startedAt: now }
  if (text(update.title)) call.title = text(update.title).slice(0, 2000)
  if (text(update.kind)) call.kind = text(update.kind)
  if (text(update.status)) call.status = text(update.status)
  const input = record(update.rawInput)
  if (Object.keys(input).length > 0) call.rawInput = call.rawInput ? { ...call.rawInput, ...input } : { ...input }
  const command = commandText(input)
  if (command) call.command = command
  const paths = [...list(update.locations).map(value => text(record(value).path)), text(input.path), text(input.file_path), text(input.filePath)].filter(Boolean)
  if (paths.length) call.paths = [...new Set([...call.paths, ...paths])]
  const diffPaths = new Set(call.diffs.map(diff => diff.path))
  const parts: string[] = []
  for (const value of list(update.content)) {
    const item = record(value)
    if (item.type === 'content') parts.push(text(record(item.content).text))
    else if (item.type === 'diff' && text(item.path)) {
      const path = text(item.path)
      if (diffPaths.has(path)) continue
      diffPaths.add(path)
      call.diffs.push({ path, added: item.oldText === null || item.oldText === undefined })
    }
  }
  const raw = update.rawOutput
  const output = parts.filter(Boolean).join('\n') || (typeof raw === 'string' ? raw : text(record(raw).output) || text(record(raw).stdout) || text(record(raw).text))
  if (output) { call.output = output.slice(-65_536); call.outputTruncated = output.length > 65_536 }
  tools.set(id, call)
  return call
}

export function buildToolEvent(call: ToolCall, turnId: string, now = Date.now()): ThreadEvent {
  const state = call.status === 'completed' ? 'completed' as const : call.status === 'cancelled' ? 'cancelled' as const : call.status === 'failed' ? 'failed' as const : 'running' as const
  const file = ANTIGRAVITY_FILE_KINDS.has(call.kind)
  const paths = [...new Set([...call.diffs.map(diff => diff.path), ...call.paths])]
  const added = new Set(call.diffs.filter(diff => diff.added).map(diff => diff.path))
  const files: ThreadFileChange[] = file ? paths.map(path => ({
    path,
    kind: call.kind === 'delete' ? 'delete' as const : call.kind === 'move' ? 'rename' as const : added.has(path) ? 'add' as const : 'update' as const,
    source: 'tool-input' as const,
    authorship: 'indeterminate' as const,
    state
  })) : []
  const name = call.kind === 'execute' ? 'commandExecution' : file ? 'fileChange' : call.kind === 'read' ? 'Read' : call.kind === 'list' ? 'LS' : call.kind === 'search' ? 'Grep' : call.title.slice(0, 80) || call.kind
  return {
    type: 'tool',
    id: call.id,
    name,
    state,
    detail: (call.kind === 'execute' ? call.command || call.title : file ? paths.join('\n') || call.title : call.title || paths.join('\n')).slice(0, 65_536),
    ...(call.output ? { output: call.output } : {}),
    ...(call.outputTruncated ? { outputTruncated: true } : {}),
    turnId,
    ...(files.length ? { files } : {}),
    ...(state === 'running' ? { startedAt: call.startedAt } : { startedAt: call.startedAt, completedAt: now })
  }
}

export function parsePlanSteps(entries: unknown[]): { id?: string; label: string; status: 'completed' | 'inProgress' | 'pending' | 'blocked' | 'skipped' | 'failed' }[] {
  return list(entries).slice(0, 100).map(value => {
    const entry = record(value)
    return {
      ...(text(entry.id) ? { id: text(entry.id) } : {}),
      label: text(entry.content).slice(0, 2000),
      status: entry.status === 'blocked' || entry.status === 'skipped' || entry.status === 'failed' ? entry.status as 'blocked' | 'skipped' | 'failed' : entry.status === 'completed' ? 'completed' as const : entry.status === 'in_progress' ? 'inProgress' as const : 'pending' as const
    }
  }).filter(step => Boolean(step.label))
}

export function parsePermissionOptions(rawOptions: unknown): AntigravityPermissionOption[] {
  return list(rawOptions)
    .map(value => ({ id: text(record(value).optionId), kind: text(record(value).kind), ...(text(record(value).name) ? { name: text(record(value).name) } : {}) }))
    .filter(option => Boolean(option.id && option.kind))
    .slice(0, 20)
}

export function findPermissionOptionId(options: AntigravityPermissionOption[], ...kinds: string[]): string | undefined {
  return kinds.map(kind => options.find(entry => entry.kind === kind)?.id).find(Boolean)
}

export function buildSideChatDeclineResponse(method: string, options: AntigravityPermissionOption[]): Record<string, unknown> {
  if (method === 'session/request_permission') {
    const rejectId = findPermissionOptionId(options, 'reject_once', 'reject_always')
    return { outcome: rejectId ? { outcome: 'selected', optionId: rejectId } : { outcome: 'cancelled' } }
  }
  return { cancelled: true, answers: {} }
}

export function buildQuestionRequest(id: string, method: string, call: Record<string, unknown>, turnId: string, questions: ThreadRequestQuestion[], now = Date.now()): ThreadRequest {
  return {
    id,
    nativeId: text(call.toolCallId) || id,
    nativeMethod: method,
    kind: 'question',
    title: text(call.title).slice(0, 200) || 'Antigravity needs your input',
    generation: 0,
    createdAt: now,
    state: 'pending',
    turnId,
    questions
  }
}

export function buildApprovalRequest(id: string, call: Record<string, unknown>, kind: string, options: AntigravityPermissionOption[], turnId: string, known?: ToolCall, now = Date.now()): ThreadRequest {
  const input = record(call.rawInput)
  const command = kind === 'execute' ? (commandText(input) || known?.command || '').slice(0, 12_000) : ''
  const paths = [...new Set([...list(call.locations).map(value => text(record(value).path)), text(input.path), text(input.file_path), text(input.filePath), ...(known?.paths ?? []), ...(known?.diffs.map(diff => diff.path) ?? [])].filter(Boolean))]
  const file = ANTIGRAVITY_FILE_KINDS.has(kind)
  const title = text(call.title).slice(0, 2000) || known?.title || ''
  const cwd = text(input.cwd) || text(input.workdir)
  return {
    id,
    nativeId: text(call.toolCallId) || id,
    nativeMethod: 'session/request_permission',
    kind: 'approval',
    toolName: kind === 'execute' ? 'command' : file ? 'fileChange' : (title.slice(0, 80) || kind),
    title: kind === 'execute' ? 'Approve command' : file ? 'Approve file changes' : 'Approve tool use',
    detail: command || (file ? paths.join('\n') : '') || title || 'The agent requests your permission.',
    ...(command ? { command } : {}),
    ...(file && paths.length ? { paths } : {}),
    ...(cwd ? { cwd: cwd.slice(0, 1000) } : {}),
    generation: 0,
    createdAt: now,
    state: 'pending',
    turnId,
    availableDecisions: [
      ...(options.some(option => option.kind === 'allow_once') ? ['accept' as const] : []),
      ...(options.some(option => option.kind === 'allow_always') ? ['acceptForSession' as const] : []),
      'decline' as const
    ]
  }
}

export function buildQuestionRpcResponse(pending: PendingRequest, response: ThreadRequestResponse): Record<string, unknown> {
  const isRejected = response.decision === 'decline' || response.decision === 'cancel'
  if (isRejected) {
    if (pending.method === 'session/request_permission') {
      const rejectId = response.decision === 'decline' ? findPermissionOptionId(pending.options, 'reject_once', 'reject_always') : undefined
      return { outcome: rejectId ? { outcome: 'selected', optionId: rejectId } : { outcome: 'cancelled' } }
    }
    return { cancelled: true, answers: {} }
  }
  const questions = pending.questions ?? []
  const rawAnswers = response.answers ?? {}
  if (questions.length && questions.some(question => !rawAnswers[question.id]?.some(value => value.trim()))) {
    throw new Error('Answer every question before sending.')
  }
  const answers = Object.fromEntries(questions.map(question => [question.id, (rawAnswers[question.id] ?? []).map(value => value.trim()).filter(Boolean)]))
  const firstChoice = Object.values(answers).flat()[0]
  const matchedOption = firstChoice
    ? pending.options.find(entry => entry.id === firstChoice || entry.name?.trim().toLowerCase() === firstChoice.toLowerCase())?.id
    : undefined
  if (pending.method === 'session/request_permission') {
    const optionId = matchedOption ?? findPermissionOptionId(pending.options, 'allow_once', 'allow_always')
    return { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' }, answers }
  }
  return { answers }
}

export function buildApprovalRpcResponse(pending: PendingRequest, response: ThreadRequestResponse): Record<string, unknown> {
  const decision = response.decision ?? 'decline'
  if (decision === 'acceptForSession' && pending.guarded) {
    throw new Error('A change to agent instructions, MCP settings or hooks is approved once, never for the session')
  }
  const optionId = decision === 'accept' ? findPermissionOptionId(pending.options, 'allow_once')
    : decision === 'acceptForSession' ? findPermissionOptionId(pending.options, 'allow_always')
      : decision === 'decline' ? findPermissionOptionId(pending.options, 'reject_once', 'reject_always')
        : undefined
  // An approval is never widened: without the exact option the provider offered, the answer is refused.
  if (!optionId && (decision === 'accept' || decision === 'acceptForSession')) {
    throw new Error('The agent did not offer that answer for this request')
  }
  return { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } }
}

export function reorderQueuedItems(queued: readonly QueuedPrompt[], nativeIds: readonly string[]): QueuedPrompt[] {
  const byId = new Map(queued.map(entry => [entry.nativeId, entry]))
  const ordered: QueuedPrompt[] = []
  for (const id of nativeIds) {
    const entry = byId.get(id)
    if (!entry) continue
    ordered.push(entry)
    byId.delete(id)
  }
  ordered.push(...byId.values())
  return ordered
}

export function formatStatusMessage(info: {
  model: string
  effort: string
  rootPath: string
  access: AntigravityAccess
  approvalPolicy: string
  nativeMode: string
  sessionId: string
}): string {
  return `**Model:** ${info.model || 'Native default'}\n\n**Reasoning effort:** ${info.effort || 'Native default'}\n\n**Directory:** ${info.rootPath}\n\n**Sandbox:** ${info.access}\n\n**Approvals:** ${info.approvalPolicy}\n\n**Mode:** ${info.nativeMode || 'default'}\n\n**Native session:** ${info.sessionId}`
}
