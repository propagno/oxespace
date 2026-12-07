import type { ConversationThread, ThreadEvent } from '../../../../shared/types/thread'
import type { HttpAuditLog } from '../http-audit/store'
import type { ThreadManager } from './thread-manager'

const MAX_SEEN_TOOL_KEYS = 4096

type ToolEvent = Extract<ThreadEvent, { type: 'tool' }>

function auditAgentForProvider(provider: ConversationThread['provider']): string {
  if (provider === 'claude') return 'claude-code'
  return provider
}

function parseToolInput(toolName: string, detail: string): Record<string, unknown> {
  const trimmed = detail.trim()
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      /* fall through to shell command wrapper */
    }
  }
  if (/^(webfetch|web_fetch|fetch)$/i.test(toolName)) {
    const urlMatch = /https?:\/\/\S+|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?\/\S*/.exec(trimmed)
    return urlMatch ? { url: urlMatch[0] } : {}
  }
  return trimmed ? { command: trimmed } : {}
}

function rememberKey(seen: Set<string>, key: string): void {
  if (seen.size >= MAX_SEEN_TOOL_KEYS) {
    const oldest = seen.values().next().value
    if (oldest !== undefined) seen.delete(oldest)
  }
  seen.add(key)
}

/**
 * Inspects a conversation's tool events and ingests newly completed or failed HTTP-capable tool calls
 * into `HttpAuditLog`, deduplicated per `(thread.id, tool.id)`.
 */
export function ingestThreadToolEvents(
  thread: Pick<ConversationThread, 'id' | 'workspaceId' | 'provider' | 'nativeSessionId'>,
  events: readonly ThreadEvent[],
  httpAudit: Pick<HttpAuditLog, 'ingest'>,
  seenToolIds: Set<string>
): number {
  const byId = new Map<string, { name: string; detail: string; startedAt?: number; latest: ToolEvent }>()
  for (const event of events) {
    if (event.type !== 'tool' || !event.id) continue
    const prev = byId.get(event.id)
    const name = event.name && event.name !== 'Tool result' ? event.name : (prev?.name ?? event.name)
    const detail = event.detail?.trim() ? event.detail : (prev?.detail ?? '')
    const startedAt = prev?.startedAt ?? event.startedAt
    byId.set(event.id, { name, detail, startedAt, latest: event })
  }

  let totalAdded = 0
  for (const [toolId, entry] of byId) {
    const { latest, name, detail, startedAt } = entry
    if (latest.state !== 'completed' && latest.state !== 'failed') continue
    const dedupeKey = `${thread.id}:${toolId}`
    if (seenToolIds.has(dedupeKey)) continue
    rememberKey(seenToolIds, dedupeKey)

    const toolInput = parseToolInput(name, detail)
    if (Object.keys(toolInput).length === 0) continue

    const completedAt = typeof latest.completedAt === 'number' && Number.isFinite(latest.completedAt)
      ? latest.completedAt
      : Date.now()
    const durationMs = typeof startedAt === 'number' && Number.isFinite(startedAt)
      ? Math.max(0, completedAt - startedAt)
      : null

    totalAdded += httpAudit.ingest({
      threadId: thread.id,
      actor: `thread:${thread.id}`,
      workspaceId: thread.workspaceId,
      agent: auditAgentForProvider(thread.provider),
      sessionId: thread.nativeSessionId ?? null,
      at: completedAt,
      durationMs,
      record: {
        hook_event_name: latest.state === 'failed' ? 'PostToolUseFailure' : 'PostToolUse',
        tool_use_id: toolId,
        tool_name: name,
        tool_input: toolInput,
        tool_response: {
          stdout: latest.output ?? '',
          truncated: latest.outputTruncated === true
        },
        ...(thread.nativeSessionId ? { session_id: thread.nativeSessionId } : {})
      }
    })
  }
  return totalAdded
}

/**
 * Subscribes to `ThreadManager` change notifications and records completed/failed HTTP tool calls
 * from OxeChat conversations into `HttpAuditLog`.
 */
export function attachThreadHttpAudit(
  service: Pick<ThreadManager, 'subscribe' | 'readBackgroundSource'>,
  httpAudit: Pick<HttpAuditLog, 'ingest'>
): () => void {
  const seenToolIds = new Set<string>()
  const lastState = new Map<string, { len: number; hasPendingTool: boolean }>()
  return service.subscribe('*', (threadId) => {
    try {
      const { thread, events } = service.readBackgroundSource(threadId)
      const prev = lastState.get(threadId)
      const tail = events.length ? events[events.length - 1] : undefined
      if (prev && events.length === prev.len && !prev.hasPendingTool && tail?.type !== 'tool') return
      ingestThreadToolEvents(thread, events, httpAudit, seenToolIds)
      let hasPendingTool = false
      for (let i = events.length - 1; i >= 0; i--) {
        const ev = events[i]
        if (ev.type === 'tool' && ev.state === 'running') { hasPendingTool = true; break }
      }
      if (lastState.size > 64) {
        const oldest = lastState.keys().next().value
        if (oldest !== undefined) lastState.delete(oldest)
      }
      lastState.set(threadId, { len: events.length, hasPendingTool })
    } catch {
      /* fail-open: audit must never disrupt conversation flow */
    }
  })
}
