import type { ThreadEvent, ThreadSnapshot, ThreadProvider } from './types/thread'

export const executionCapabilities = {
  codex: { acknowledgement: 'native', terminal: 'turn/completed', plan: true, structuredCalls: true },
  claude: { acknowledgement: 'implicit', terminal: 'result', plan: true, structuredCalls: true },
  antigravity: { acknowledgement: 'local', terminal: 'session/prompt', plan: true, structuredCalls: true }
} as const satisfies Record<ThreadProvider, { acknowledgement: string; terminal: string; plan: boolean; structuredCalls: boolean }>

export const destinations = {
  'continuation-started': 'status', session: 'metadata', 'native-signal': 'volatile', 'context-usage': 'metadata',
  location: 'metadata', 'turn-cost': 'metadata', 'connection-closed': 'status', 'turn-accepted': 'status',
  activity: 'status', message: 'item', delta: 'update', reasoning: 'item', tool: 'item', subagent: 'item',
  approval: 'decision', 'approval-resolved': 'update', request: 'decision', 'request-resolved': 'update',
  queue: 'status', 'model-picker': 'status', configuration: 'metadata', 'turn-diff': 'update', plan: 'item',
  'cli-command': 'metadata', completed: 'item', 'failure-details': 'update', 'place-drift': 'item'
} as const satisfies Record<ThreadEvent['type'], string>

/** Older clients sent partial display evidence. Normalize missing optional text and uncertain file state. */
export function compatibleEvent(event: ThreadEvent): ThreadEvent {
  if (event?.type !== 'tool' && event?.type !== 'turn-diff') return event
  if (event.type === 'tool' && event.detail === undefined) event = { ...event, detail: '' }
  if (Array.isArray(event.files) && event.files.some(file => file?.state === undefined)) {
    return { ...event, files: event.files.map(file => file && file.state === undefined ? { ...file, state: 'unknown' as const } : file) }
  }
  return event
}

export function validThreadEvent(input: unknown): input is ThreadEvent {
  if (!input || typeof input !== 'object') return false
  const e = input as ThreadEvent
  if (typeof e.type !== 'string' || !Object.hasOwn(destinations, e.type)) return false
  const id = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 2048
  const validFiles = (files: unknown) => Array.isArray(files) && files.every(f =>
    typeof f?.path === 'string' && ['add','update','delete','rename'].includes(f.kind) &&
    ['running','completed','failed','unknown','cancelled'].includes(f.state))
  switch (e.type) {
    case 'message': return id(e.id) && ['assistant', 'user'].includes(e.role) && typeof e.text === 'string'
    case 'delta': return id(e.id) && typeof e.text === 'string' && (e.offset === undefined || Number.isSafeInteger(e.offset) && e.offset >= 0)
    case 'tool': return id(e.id) && id(e.name) && ['running','completed','unknown','cancelled','failed'].includes(e.state) &&
      typeof e.detail === 'string' && (e.files === undefined || validFiles(e.files)) && (e.output === undefined || typeof e.output === 'string')
    case 'subagent': return id(e.id) && ['running','completed','failed','interrupted','unknown'].includes(e.state) && Array.isArray(e.agents) && Array.isArray(e.receiverThreadIds)
    case 'turn-diff': return id(e.id) && id(e.turnId) && validFiles(e.files)
    case 'plan': return id(e.id) && Array.isArray(e.steps) && e.steps.every(step => typeof step?.label === 'string' && ['pending','inProgress','completed','blocked','skipped','failed'].includes(step.status))
    case 'request': return id(e.id) && e.request?.id === e.id && ['pending','resolved','expired','cancelled'].includes(e.request.state)
    case 'activity': return id(e.id) && ['preparing','connecting','reasoning','responding'].includes(e.phase) && Number.isFinite(e.at)
    case 'approval': return id(e.id) && typeof e.title === 'string' && typeof e.detail === 'string'
    case 'reasoning': return id(e.id) && typeof e.text === 'string'
    case 'request-resolved': return id(e.id) && ['resolved','expired','cancelled'].includes(e.state)
    case 'queue': return id(e.id) && id(e.item?.id) && typeof e.item.text === 'string'
    case 'model-picker': return id(e.id) && Array.isArray(e.models)
    case 'cli-command': return id(e.id) && typeof e.command === 'string'
    case 'continuation-started': return id(e.id) && Number.isFinite(e.at)
    case 'completed': return ['completed','failed','interrupted'].includes(e.status)
    case 'turn-accepted': return id(e.nativeTurnId) && Number.isFinite(e.at)
    case 'session': return id(e.nativeSessionId)
    case 'context-usage': return Boolean(e.report && typeof e.report === 'object')
    case 'location': return id(e.cwd)
    case 'turn-cost': return [e.usd,e.inputTokens,e.outputTokens,e.cacheReadTokens,e.cacheCreationTokens].every(v => v === undefined || Number.isFinite(v) && v >= 0)
    case 'native-signal': case 'connection-closed': return Number.isFinite(e.at)
    case 'configuration': return (e.access === undefined || ['read-only','workspace-write','full-access'].includes(e.access)) &&
      (e.approvalPolicy === undefined || ['untrusted','on-request','never'].includes(e.approvalPolicy)) &&
      (e.mode === undefined || ['default','plan','acceptEdits','ask'].includes(e.mode)) && [e.model,e.reasoningEffort].every(v => v === undefined || typeof v === 'string') &&
      [e.confirmed,e.networkAccess,e.hooksEnabled].every(v => v === undefined || typeof v === 'boolean')
    case 'place-drift': return Boolean(e.from && e.to && Array.isArray(e.by))
    case 'approval-resolved': case 'failure-details': return id(e.id)
  }
}

/** Before native acknowledgement, a previous turn's ID cannot establish ownership. */
export function acceptsTurnId(snapshot: ThreadSnapshot, id: string): boolean {
  const turns = snapshot.turns
  const turn = turns?.at(-1)
  if (!turn || id === turn.id || id === turn.nativeId) return true
  if (turn.nativeId || turn.status !== 'running') return false
  return !turns?.some(previous => previous.id === id || previous.nativeId === id)
}

export function acceptsCompletion(snapshot: ThreadSnapshot, event: Extract<ThreadEvent, { type: 'completed' }>): boolean {
  const turn = snapshot.turns?.at(-1)
  if (!turn) return snapshot.thread.status === 'running' || snapshot.thread.status === 'approval'
  return turn.status === 'running' && (!event.turnId || event.turnId === turn.id || event.turnId === turn.nativeId)
}

export const MESSAGE_LIMIT = 256 * 1024
export function boundedText(text: string, originalLength = text.length) {
  let length = Math.min(text.length, MESSAGE_LIMIT)
  if (length === MESSAGE_LIMIT && /[\uD800-\uDBFF]/.test(text[length - 1])) length--
  originalLength = Math.max(text.length, originalLength)
  return { text: text.slice(0, length), ...(originalLength > length ? { textTruncated: true, originalLength } : {}) }
}
