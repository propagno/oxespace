import type { ConversationThread, ThreadEvent } from '../../../../shared/types/thread'
import type { HttpAuditLog } from '../http-audit/store'
import type { ThreadManager } from './thread-manager'

const MAX_SEEN_TOOL_KEYS = 4096
const BACKFILL_THRESHOLD = 512
const MAX_PER_SLICE = 32
const SLICE_MS = 5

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

type AuditEntry = { name: string; detail: string; startedAt?: number; latest: ToolEvent; first: number }
type AuditThread = Pick<ConversationThread, 'id' | 'workspaceId' | 'provider' | 'nativeSessionId'>
type Audit = Pick<HttpAuditLog, 'ingest'>

function collectTools(events: readonly ThreadEvent[], from: number, seen: Set<string>) {
  const byId = new Map<string, AuditEntry>()
  for (let index = from; index < events.length; index++) {
    const event = events[index]
    if (event.type !== 'tool' || !event.id || seen.has(event.id)) continue
    const prev = byId.get(event.id)
    const name = event.name && event.name !== 'Tool result' ? event.name : (prev?.name ?? event.name)
    const detail = event.detail?.trim() ? event.detail : (prev?.detail ?? '')
    const startedAt = prev?.startedAt ?? event.startedAt
    byId.set(event.id, { name, detail, startedAt, latest: event, first: prev?.first ?? index })
  }
  return byId
}

function ingestTool(thread: AuditThread, entry: AuditEntry, httpAudit: Audit): number {
  const { latest, name, detail, startedAt } = entry
  const toolId = latest.id
  const toolInput = parseToolInput(name, detail)
  if (Object.keys(toolInput).length === 0) return 0

  const completedAt = typeof latest.completedAt === 'number' && Number.isFinite(latest.completedAt)
    ? latest.completedAt
    : Date.now()
  const durationMs = typeof startedAt === 'number' && Number.isFinite(startedAt)
    ? Math.max(0, completedAt - startedAt)
    : null

  return httpAudit.ingest({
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
  let totalAdded = 0
  for (const [toolId, entry] of collectTools(events, 0, new Set())) {
    if (entry.latest.state !== 'completed' && entry.latest.state !== 'failed') continue
    const key = `${thread.id}:${toolId}`
    if (seenToolIds.has(key)) continue
    seenToolIds.add(key)
    totalAdded += ingestTool(thread, entry, httpAudit)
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
  // Keep the cursor and tool identities only while their snapshot is alive. A
  // fixed FIFO alone evicts the next key on every lookup in a long history.
  const cursors = new WeakMap<ThreadEvent[], { id: string; length: number; from: number; seen: Set<string> }>()
  const recent = new Set<string>()
  const backlog = new Map<string, { thread: AuditThread; entry: AuditEntry }>()
  let scheduled: ReturnType<typeof setImmediate> | undefined
  const drain = () => {
    scheduled = undefined
    const until = performance.now() + SLICE_MS
    let count = 0
    for (const [key, job] of backlog) {
      backlog.delete(key)
      try { ingestTool(job.thread, job.entry, httpAudit) } catch { /* isolate failed audit records */ }
      if (++count >= MAX_PER_SLICE || performance.now() >= until) break
    }
    if (backlog.size) scheduled = setImmediate(drain)
  }

  const unsubscribe = service.subscribe('*', (threadId) => {
    try {
      const { thread, events } = service.readBackgroundSource(threadId)
      let cursor = cursors.get(events)
      if (!cursor || cursor.id !== threadId || events.length < cursor.length) {
        cursor = { id: threadId, length: 0, from: 0, seen: new Set<string>() }
        cursors.set(events, cursor)
      }
      // Running tools can settle in place behind a newer message, or arrive as
      // a separate Tool result. Retain their first slot until they settle.
      const tools = collectTools(events, cursor.from, cursor.seen)
      cursor.length = events.length
      cursor.from = events.length
      const backfill: AuditThread | null = tools.size > BACKFILL_THRESHOLD
        ? { id: thread.id, workspaceId: thread.workspaceId, provider: thread.provider, nativeSessionId: thread.nativeSessionId }
        : null
      for (const [id, entry] of tools) {
        if (entry.latest.state !== 'completed' && entry.latest.state !== 'failed') {
          cursor.from = Math.min(cursor.from, entry.first)
          continue
        }
        cursor.seen.add(id)
        const key = `${threadId}:${id}`
        if (recent.has(key) || backlog.has(key)) continue
        rememberKey(recent, key)
        if (backfill) backlog.set(key, { thread: backfill, entry })
        else {
          try { ingestTool(thread, entry, httpAudit) } catch { /* audit must not disrupt live tools */ }
        }
      }
      if (backlog.size && !scheduled) scheduled = setImmediate(drain)
    } catch {
      /* fail-open: audit must never disrupt conversation flow */
    }
  })
  return () => {
    unsubscribe()
    if (scheduled) clearImmediate(scheduled)
    backlog.clear()
    recent.clear()
  }
}
