import { createHash } from 'node:crypto'
import { evidenceText } from './thread-evidence'
import { splitThreadPatch } from '../../../../shared/threadPatch'
import type { ThreadAgentInput, ThreadAttachment, ThreadCommandResult, ThreadConfiguration, ThreadEvent, ThreadRequest, ThreadRequestResponse, ThreadSubagent, ThreadUsage } from '../../../../shared/types/thread'
import type { TurnCost } from './thread-cost'
import { ThreadAgentError } from './thread-failure'

/** The phase an app-server gives the agent message that answers the turn (commentary before tools has another). */
export const FINAL_PHASES = new Set(['final_answer', 'finalAnswer', 'final'])

export const CODEX_TOOL_ITEM_TYPES = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'contextCompaction'])

export const SUPPORTED_HOST_REQUEST_METHODS = new Set([
  'item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval',
  'item/tool/requestUserInput', 'mcpServer/elicitation/request', 'applyPatchApproval', 'execCommandApproval'
])

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function text(value: unknown): string { return typeof value === 'string' ? value : '' }

/**
 * The files a Codex file-change approval touches: `changes` is a list of `{ path }` (item/fileChange/requestApproval) or
 * an object keyed by path (applyPatchApproval). The permission policy needs them to see a protected file.
 */
export function codexApprovalPaths(params: Record<string, unknown>): string[] {
  const changes = params.changes
  const paths = Array.isArray(changes) ? changes.map(value => text(record(value).path)) : changes && typeof changes === 'object' ? Object.keys(changes) : []
  return paths.filter(Boolean)
}

export function subagentStatus(value: unknown): ThreadSubagent['status'] {
  if (value === 'pendingInit') return 'pending'
  if (value === 'running') return 'running'
  if (value === 'interrupted') return 'interrupted'
  if (value === 'completed') return 'completed'
  if (value === 'errored') return 'failed'
  if (value === 'shutdown') return 'closed'
  return 'not-found'
}

export function collabState(value: unknown, started: boolean): 'running' | 'completed' | 'failed' | 'interrupted' {
  if (started || value === 'inProgress') return 'running'
  if (value === 'failed') return 'failed'
  if (value === 'interrupted') return 'interrupted'
  return 'completed'
}

export function dynamicToolOutput(value: unknown): string {
  if (!Array.isArray(value)) return ''
  return value.map(entry => {
    const item = record(entry)
    if (item.type === 'inputText') return text(item.text)
    if (item.type === 'inputImage') return '[image output]'
    if (item.type === 'inputAudio') return '[audio output]'
    return ''
  }).filter(Boolean).join('\n').slice(-65536)
}

export function codexErrorText(error: unknown): string {
  return [error instanceof Error ? error.message : String(error), error instanceof ThreadAgentError ? error.failure.detail ?? '' : ''].join(' ')
}

export function isForkMethodUnsupportedError(error: unknown): boolean {
  return /method not found|unknown (?:variant|method)|not supported|unsupported|unknown field/i.test(codexErrorText(error))
}

export function isEphemeralFieldUnsupportedError(error: unknown): boolean {
  return /unknown field|unknown variant|unexpected field/i.test(codexErrorText(error))
}

export function activeFlagState(flags: unknown): 'awaiting-input' | 'running' {
  return Array.isArray(flags) && flags.some(flag => flag === 'waitingOnApproval' || flag === 'waitingOnUserInput') ? 'awaiting-input' : 'running'
}

/** The access level as the app-server names it (`full-access` is `danger-full-access` there). */
export function toNativeSandbox(access: ThreadConfiguration['access']): string {
  return access === 'full-access' ? 'danger-full-access' : access ?? 'read-only'
}

export function buildSandboxPolicy(access: ThreadConfiguration['access'], rootPath: string, networkAccess: boolean): Record<string, unknown> {
  if (access === 'full-access') return { type: 'dangerFullAccess' }
  if (access === 'workspace-write') {
    return { type: 'workspaceWrite', writableRoots: [rootPath], networkAccess, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
  }
  return { type: 'readOnly' }
}

export function buildCodexInput(textValue: string, skill?: ThreadAgentInput['skill'], attachments: ThreadAttachment[] = []): Record<string, unknown>[] {
  return [
    { type: 'text', text: textValue },
    ...(skill ? [{ type: 'skill', ...skill }] : []),
    ...attachments.map(attachment => {
      if (!attachment.path) throw Error('Attachment is unavailable')
      return { type: 'localImage', path: attachment.path, detail: 'auto' }
    })
  ]
}

export function buildTurnStartParams(
  threadId: string, input: Record<string, unknown>[], model: string, effort: string, mode: ThreadConfiguration['mode']
): Record<string, unknown> {
  return {
    threadId, input,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(mode === 'plan' ? { collaborationMode: { mode: 'plan', settings: { model, reasoning_effort: effort || null, developer_instructions: null } } } : {})
  }
}

export function formatCodexStatusReply(state: {
  model: string; effort: string; rootPath: string; access: ThreadConfiguration['access']
  networkAccess: boolean; approvalPolicy: NonNullable<ThreadConfiguration['approvalPolicy']>; threadId: string
}): string {
  return `**Model:** ${state.model || 'Native default'}\n\n**Reasoning effort:** ${state.effort || 'Native default'}\n\n**Directory:** ${state.rootPath}\n\n**Sandbox:** ${state.access}\n\n**Network:** ${state.networkAccess ? 'allowed' : 'blocked'}\n\n**Approvals:** ${state.approvalPolicy}\n\n**Native thread:** ${state.threadId}`
}

export function parseCodexModelPickerModels(models: Record<string, unknown>[]): Array<{
  id: string; label: string; description: string; efforts: string[]; defaultEffort: string
}> {
  return models
    .filter(model => !model.hidden && /^[a-z0-9][a-z0-9._:/-]*$/i.test(text(model.model) || text(model.id)))
    .slice(0, 100)
    .map(model => ({
      id: text(model.model) || text(model.id),
      label: text(model.displayName).slice(0, 120) || text(model.model),
      description: text(model.description).slice(0, 500),
      efforts: (Array.isArray(model.supportedReasoningEfforts) ? model.supportedReasoningEfforts : [])
        .map(value => text(record(value).reasoningEffort)).filter(value => /^[a-z0-9_-]+$/i.test(value)),
      defaultEffort: text(model.defaultReasoningEffort)
    }))
}

export function parseCodexMcpCommand(argument: string): { action: 'reload' } | { action: 'login'; server: string } {
  const [action, value, extra] = argument.trim().split(/\s+/)
  if (extra || !['reload', 'login'].includes(action) || (action === 'login' && !value)) throw Error('Use /mcp reload or /mcp login <server>')
  if (action === 'reload') return { action: 'reload' }
  if (!/^[a-z0-9][a-z0-9._:-]{0,199}$/i.test(value)) throw Error('Invalid MCP server name')
  return { action: 'login', server: value }
}

export function parseCodexPluginsCommand(argument: string): { action: 'install' | 'uninstall'; value: string } | { action: 'reconcile' } {
  const [action, value, extra] = argument.trim().split(/\s+/)
  if (extra || !['install', 'uninstall', 'reconcile'].includes(action) || (action === 'reconcile' ? Boolean(value) : !value)) {
    throw Error('Use /plugins install <name>, /plugins uninstall <id> or /plugins reconcile')
  }
  if (value && !/^[a-z0-9][a-z0-9._:/@-]{0,199}$/i.test(value)) throw Error('Invalid plugin identifier')
  return action === 'reconcile' ? { action: 'reconcile' } : { action: action as 'install' | 'uninstall', value }
}

export function formatCodexAppReadResult(result: Record<string, unknown>, appId: string): ThreadCommandResult {
  const entries = result.data ?? result.apps
  const rows = (Array.isArray(entries) ? entries : []).map(value => {
    const entry = record(value)
    const tools = Array.isArray(entry.tools) ? entry.tools.length : Object.keys(record(entry.tools)).length
    return { label: text(entry.name) || text(entry.id) || appId, detail: `${tools} tools${entry.enabled === false ? ' · disabled' : ''}` }
  })
  return { kind: 'panel', title: 'Connected app', rows }
}

export function formatCodexUsagePanel(usage: ThreadUsage): ThreadCommandResult {
  return {
    kind: 'panel', title: 'Usage limits', usage,
    rows: usage.windows.map(window => ({
      label: window.label,
      detail: `${window.usedPercent}% used${window.resetsAt ? ` · resets ${new Date(window.resetsAt).toLocaleString()}` : ' · reset not provided'}`
    }))
  }
}

const COMMAND_PANEL_TITLES: Record<string, string> = {
  mcp: 'MCP servers', apps: 'Connected apps', plugins: 'Plugins', hooks: 'Hooks', experimental: 'Experimental features', ps: 'Background processes'
}

export function formatCodexCommandPanel(name: string, result: Record<string, unknown>): ThreadCommandResult {
  // Render only explicitly selected public fields, never raw provider payloads/configuration.
  if (name === 'debug-config' || name === 'memories') {
    const configuration = record(result.config ?? result.value ?? result)
    const visible = ['model', 'model_reasoning_effort', 'approval_policy', 'sandbox_mode', 'memory_mode'].flatMap(key =>
      configuration[key] === undefined ? [] : [{ label: key, detail: String(configuration[key]).slice(0, 500) }]
    )
    return { kind: 'panel', title: name === 'debug-config' ? 'Effective configuration' : 'Memory configuration', rows: visible }
  }
  const rows: NonNullable<ThreadCommandResult['rows']> = []
  const entries = result.data ?? result.plugins ?? result.marketplaces ?? result.hooks ?? result.features ?? result.terminals
  for (const value of Array.isArray(entries) ? entries : []) {
    const entry = record(value)
    const detail = name === 'mcp'
      ? `${Object.keys(record(entry.tools)).length} tools · ${Array.isArray(entry.resources) ? entry.resources.length : 0} resources · ${Array.isArray(entry.resourceTemplates) ? entry.resourceTemplates.length : 0} templates`
      : text(entry.description) || text(entry.authStatus) || text(entry.status) || text(entry.command) || (entry.enabled === false ? 'Disabled' : entry.enabled === true ? 'Enabled' : '')
    rows.push({ label: text(entry.name) || text(entry.id) || 'Integration', detail })
  }
  return { kind: 'panel', title: COMMAND_PANEL_TITLES[name] ?? 'Provider integrations', rows }
}

export function buildCodexRequestResponse(method: string, response: ThreadRequestResponse): { result: unknown; kind: 'question' | 'elicitation' | 'approval' } {
  let result: unknown
  if (method === 'item/tool/requestUserInput') {
    result = { answers: Object.fromEntries(Object.entries(response.answers ?? {}).map(([id, answers]) => [id, { answers }])) }
  } else if (method === 'item/permissions/requestApproval') {
    result = response.permissions ? { permissions: response.permissions, scope: response.scope ?? 'turn' } : { permissions: {}, scope: 'turn' }
  } else if (method === 'mcpServer/elicitation/request') {
    result = { action: response.decision ?? (response.content ? 'accept' : 'decline'), ...(response.content ? { content: response.content } : {}) }
  } else {
    result = { decision: response.decision ?? 'decline' }
  }
  const kind = method === 'item/tool/requestUserInput' ? 'question' : method === 'mcpServer/elicitation/request' ? 'elicitation' : 'approval'
  return { result, kind }
}

export function extractUsageSnapshots(result: unknown): Record<string, Record<string, unknown>> {
  const response = record(result), all = record(response.rateLimitsByLimitId), limit = record(response.rateLimits)
  return Object.keys(all).length
    ? Object.fromEntries(Object.entries(all).slice(0, 20).map(([id, value]) => [id, record(value)]))
    : { [text(limit.limitId) || 'account']: limit }
}

export function mergeRateLimitUpdate(snapshots: Record<string, Record<string, unknown>>, update: Record<string, unknown>): boolean {
  const keys = Object.keys(snapshots)
  const id = text(update.limitId) || (keys.length === 1 ? keys[0] : 'account')
  if (!snapshots[id] && keys.length >= 20) return false
  const previous = snapshots[id] ?? {}, merged: Record<string, unknown> = { ...previous }
  for (const [key, value] of Object.entries(update)) {
    if (value === null || value === undefined) continue
    merged[key] = ['primary', 'secondary', 'individualLimit', 'workspaceLimit'].includes(key)
      ? { ...record(previous[key]), ...record(value) } : value
  }
  snapshots[id] = merged
  return true
}

export function accumulateTurnTokens(current: TurnCost | undefined, request: TurnCost | null): TurnCost | undefined {
  if (!request) return current
  return {
    inputTokens: (current?.inputTokens ?? 0) + (request.inputTokens ?? 0),
    outputTokens: (current?.outputTokens ?? 0) + (request.outputTokens ?? 0),
    cacheReadTokens: (current?.cacheReadTokens ?? 0) + (request.cacheReadTokens ?? 0)
  }
}

export function buildTurnDiffEvent(params: Record<string, unknown>): ThreadEvent | null {
  const turnId = text(params.turnId)
  if (!turnId) return null
  const files = splitThreadPatch(text(params.diff))
  return { type: 'turn-diff', id: `turn-diff:${turnId}`, turnId, files }
}

export function parseCodexPlanEvent(params: Record<string, unknown>): ThreadEvent | null {
  if (!Array.isArray(params.plan) || !text(params.turnId)) return null
  const turnId = text(params.turnId)
  return {
    type: 'plan', id: `plan:${turnId}`, turnId, explanation: text(params.explanation).slice(0, 12000),
    steps: params.plan.slice(0, 100).map(value => {
      const step = record(value)
      const status = step.status === 'failed' || step.status === 'blocked' || step.status === 'skipped' || step.status === 'completed' || step.status === 'inProgress' ? step.status : 'pending'
      return { ...(text(step.id) ? { id: text(step.id) } : {}), label: text(step.step).slice(0, 2000), status } as Extract<ThreadEvent, { type: 'plan' }>['steps'][number]
    }).filter(step => Boolean(step.label))
  }
}

export function extractReasoningSummaryText(summary: unknown): string | undefined {
  const parts = Array.isArray(summary) ? summary.map(value => (typeof value === 'string' ? value : text(record(value).text))).filter(Boolean) : []
  return parts.join('\n\n') || undefined
}

export function parseCodexSubagentEvent(id: string, item: Record<string, unknown>, params: Record<string, unknown>, started: boolean): ThreadEvent {
  const receivers = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.filter(value => typeof value === 'string') as string[] : []
  const agents = Object.entries(record(item.agentsStates)).map(([threadId, value]) => {
    const state = record(value), message = text(state.message).slice(0, 4000)
    return { threadId, status: subagentStatus(state.status), ...(message ? { message } : {}) }
  })
  for (const threadId of receivers) {
    if (!agents.some(agent => agent.threadId === threadId)) agents.push({ threadId, status: started ? 'running' : 'pending' })
  }
  return {
    type: 'subagent', id, action: text(item.tool) || 'agent', state: collabState(item.status, started),
    senderThreadId: text(item.senderThreadId) || undefined, receiverThreadIds: receivers, agents,
    prompt: text(item.prompt).slice(0, 16000) || undefined, model: text(item.model) || undefined,
    reasoningEffort: text(item.reasoningEffort) || undefined, turnId: text(params.turnId),
    ...(started ? { startedAt: Date.now() } : { completedAt: Date.now() })
  }
}

function compactionState(status: unknown, started: boolean, failed: boolean): Extract<ThreadEvent, { type: 'tool' }>['state'] {
  if (status === 'cancelled' || status === 'canceled' || status === 'interrupted') return 'cancelled'
  if (failed) return 'failed'
  if (started) return 'running'
  // Codex can send item/completed with just the compaction id and type.
  return status === undefined || status === 'completed' ? 'completed' : 'unknown'
}

export function parseCodexToolEvent(id: string, item: Record<string, unknown>, params: Record<string, unknown>, started: boolean, bufferedOutput?: string, truncated = false): ThreadEvent {
  const content = record(item.result).content
  const output = text(item.aggregatedOutput) || bufferedOutput || (item.type === 'mcpToolCall' && Array.isArray(content)
    ? content.filter(value => ['text', 'inputText'].includes(text(record(value).type))).map(value => text(record(value).text)).join('\n')
    : dynamicToolOutput(item.contentItems))
  const failed = item.status === 'failed' || item.status === 'declined' || item.success === false || (typeof item.exitCode === 'number' && item.exitCode !== 0) || Boolean(item.error)
  return {
    type: 'tool', id, name: text(item.type),
    state: item.type === 'contextCompaction' ? compactionState(item.status, started, failed) : started ? 'running' : failed ? 'failed' : 'completed',
    detail: (text(item.command) || [text(item.server) || text(item.namespace), text(item.tool)].filter(Boolean).join('/') || text(record(item.error).message) || (Array.isArray(item.changes) ? item.changes.map(value => text(record(value).path)).join('\n') : '')).slice(0, 65536),
    output: output.slice(-65536), ...(truncated || output.length > 65536 ? { outputTruncated: true } : {}),
    ...(typeof item.exitCode === 'number' ? { exitCode: item.exitCode } : {}), turnId: text(params.turnId),
    ...(item.type === 'fileChange' && Array.isArray(item.changes) ? {
      files: item.changes.map(value => {
        const change = record(value), kind = record(change.kind), move = text(kind.move_path)
        return {
          path: move || text(change.path), ...(move ? { previousPath: text(change.path) } : {}),
          kind: move ? 'rename' as const : kind.type === 'add' ? 'add' as const : kind.type === 'delete' ? 'delete' as const : 'update' as const,
          source: 'native-patch' as const, authorship: 'provider' as const, state: started ? 'running' as const : failed ? 'failed' as const : 'completed' as const,
          ...(typeof change.diff === 'string' ? { patch: change.diff } : {})
        }
      }).filter(file => Boolean(file.path))
    } : {}),
    ...(started ? { startedAt: Date.now() } : { completedAt: Date.now() })
  }
}

function reviewEvidence(params: Record<string, unknown>): ThreadRequest['artifactReview'] {
  if (!Array.isArray(params.changes) || !params.changes.length) return
  const artifacts: string[] = []
  const hash = createHash('sha256')
  let preview = '', truncated = false
  for (const raw of params.changes) {
    const change = record(raw)
    if (!text(change.path) || typeof change.diff !== 'string') return
    const digest = createHash('sha256').update(change.diff).digest('hex')
    artifacts.push('native-patch:' + digest)
    hash.update(JSON.stringify([change.path, change.kind, digest]))
    const part = text(change.path) + '\n' + evidenceText(change.diff) + '\n'
    if (part.length + preview.length > 16384) truncated = true
    preview += part.slice(0, 16384 - preview.length)
  }
  return { itemId: text(params.itemId) || undefined, version: hash.digest('hex'), artifacts, preview, truncated }
}

// This main-only symbol survives object spread through the live adapter but
// cannot be supplied by a JSON-RPC caller or restored from conversation history.
const confirmationTool = Symbol('codexMcpConfirmation')

export function isCodexMcpConfirmation(request: ThreadRequest): boolean {
  const verified = (request as ThreadRequest & { [confirmationTool]?: string })[confirmationTool]
  return !!verified && verified === request.toolName && request.kind === 'elicitation' &&
    request.nativeMethod === 'mcpServer/elicitation/request' && request.url === undefined &&
    emptyConfirmationSchema(record(request.schema))
}

// Codex also transports native tool confirmations as elicitations. Preserve
// the original wire kind for the answer. Never infer a grant from prose alone.
function codexMcpConfirmation(params: Record<string, unknown>): string | undefined {
  if (params.mode !== 'form' || params.url != null || record(params._meta).codex_approval_kind !== 'mcp_tool_call') return
  if (!emptyConfirmationSchema(record(params.requestedSchema))) return
  if (params.command != null || params.reason != null || params.questions != null || params.permissions != null) return
  const match = text(params.message).match(/^Allow the ([\w.-]{1,128}) MCP server to run tool "([\w.-]{1,128})"\?$/)
  if (!match || match[1] !== params.serverName || match[1].includes('__') || match[2].includes('__')) return
  return 'mcp__' + match[1] + '__' + match[2]
}

function emptyConfirmationSchema(schema: Record<string, unknown>): boolean {
  if (schema.type !== 'object' || !schema.properties || typeof schema.properties !== 'object' ||
      Array.isArray(schema.properties) || Object.keys(schema.properties).length ||
      Object.keys(schema).some(k => !['type', 'properties', 'required', 'additionalProperties'].includes(k)) ||
      (schema.additionalProperties !== undefined && schema.additionalProperties !== false) ||
      (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.length))) return false
  return true
}

export function toCodexThreadRequest(id: string, method: string, params: Record<string, unknown>): ThreadRequest {
  const command = (text(params.command) || (Array.isArray(params.command) ? params.command.filter((value): value is string => typeof value === 'string').join(' ') : '')).slice(0, 12000)
  const reason = text(params.reason).slice(0, 2000)
  const detail = command || reason || text(params.message).slice(0, 12000)
  if (method === 'item/tool/requestUserInput') {
    return {
      id, nativeId: id, nativeMethod: method, kind: 'question', title: 'Input required', detail,
      generation: 0, createdAt: Date.now(), state: 'pending', turnId: text(params.turnId),
      questions: (Array.isArray(params.questions) ? params.questions : []).slice(0, 20).map(value => {
        const question = record(value)
        return {
          id: text(question.id), header: text(question.header).slice(0, 80), question: text(question.question).slice(0, 2000), secret: question.isSecret === true,
          options: (Array.isArray(question.options) ? question.options : []).slice(0, 20).map(option => ({
            label: text(record(option).label).slice(0, 200), description: text(record(option).description).slice(0, 500)
          }))
        }
      }).filter(question => Boolean(question.id && question.question))
    }
  }
  if (method === 'item/permissions/requestApproval') {
    return { id, nativeId: id, nativeMethod: method, kind: 'permissions', title: 'Additional permissions', detail: detail || 'The agent requests additional access.', generation: 0, createdAt: Date.now(), state: 'pending', turnId: text(params.turnId), requestedPermissions: record(params.permissions) }
  }
  if (method === 'mcpServer/elicitation/request') {
    const toolName = codexMcpConfirmation(params)
    return { id, nativeId: id, nativeMethod: method, kind: 'elicitation', ...(toolName ? { toolName, [confirmationTool]: toolName } : {}), title: text(params.serverName) || 'MCP input required', detail, generation: 0, createdAt: Date.now(), state: 'pending', turnId: text(params.turnId), schema: record(params.requestedSchema), url: text(params.url) || undefined }
  }
  type RequestDecision = NonNullable<ThreadRequest['availableDecisions']>[number]
  const available = (Array.isArray(params.availableDecisions) ? params.availableDecisions : []).filter((value): value is RequestDecision => typeof value === 'string' && ['accept', 'acceptForSession', 'decline', 'cancel'].includes(value))
  const fileChange = method.includes('file') || method === 'applyPatchApproval'
  const paths = fileChange ? codexApprovalPaths(params) : []
  const artifactReview = fileChange ? reviewEvidence(params) : undefined
  return {
    id, nativeId: id, nativeMethod: method, kind: 'approval', toolName: fileChange ? 'fileChange' : 'command',
    title: fileChange ? 'Approve file changes' : 'Approve command', detail: detail || 'The agent requests your permission.',
    ...(command ? { command } : {}), ...(paths.length ? { paths } : {}), ...(reason ? { reason } : {}),
    ...(text(params.cwd) ? { cwd: text(params.cwd).slice(0, 1000) } : {}),
    generation: 0, createdAt: Date.now(), state: 'pending', turnId: text(params.turnId),
    ...(artifactReview ? { artifactReview } : {}),
    availableDecisions: available.length ? available.filter(value => !artifactReview || value !== 'acceptForSession') : ['accept', 'decline']
  }
}
