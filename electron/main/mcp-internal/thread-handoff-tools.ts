import { createHash } from 'node:crypto'
import type { ToolContext, ToolEntry } from './tool-registry'
import { ThreadProjectService } from '../services/conversation/thread-projects'
import { turnVerdict } from '../../../shared/threadTurnVerdict'
import type { ThreadProvider, ThreadSnapshot } from '../../../shared/types/thread'

function input(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Arguments must be an object')
  return args as Record<string, unknown>
}

function key(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(value)) throw new Error('key must contain 8–100 letters, digits, _ or -')
  return value
}

function origin(ctx: ToolContext, write = false): string {
  ctx.signal?.throwIfAborted()
  const execution = ctx.executions?.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
  if (!execution || execution.owner.kind !== 'thread') throw new Error('Open this tool from a live OXESpace Thread execution')
  if (write && execution.access === 'read-only') throw new Error('Read-only executions cannot create or prompt another Thread.')
  return execution.owner.id
}

// An execution can end while the thread service or a worktree is being resolved.
function assertLiveOrigin(ctx: ToolContext, expected: string, write = false): void {
  if (origin(ctx, write) !== expected) throw new Error('The originating Thread execution changed')
}

type Db = NonNullable<ToolContext['db']>

function replayCreation(db: Db, originId: string, requestKey: string, hash: string, projectId: string) {
  const existing = db.prepare(`SELECT h.destination_thread_id, i.input_sha256 FROM mcp_thread_handoffs h
    LEFT JOIN mcp_handoff_intents i ON i.destination_thread_id = h.destination_thread_id
    WHERE h.origin_thread_id = ? AND h.request_key = ?`).get(originId, requestKey) as
    { destination_thread_id: string; input_sha256: string | null } | undefined
  if (!existing) return
  if (existing.input_sha256 && existing.input_sha256 !== hash) throw new Error('This key was already used for a different Thread creation request')
  // Older records cannot prove the original ref or provider. Surface the prior receipt
  // for reconciliation without ever issuing a new create or claiming a verified replay.
  return result({ threadId: existing.destination_thread_id, created: false, projectId,
    ...(!existing.input_sha256 ? { legacyIntentUnknown: true, note: 'Inspect this pre-migration destination before sending a message.' } : {}) })
}

/** The model a Thread last reported (its latest configuration event), or null when it never said. */
function threadModel(snapshot: ThreadSnapshot): string | null {
  for (let i = snapshot.events.length - 1; i >= 0; i--) {
    const event = snapshot.events[i]
    if (event.type === 'configuration' && typeof event.model === 'string' && event.model) return event.model
  }
  return null
}

/** OXE-298 (CA-4): one append-only trail row per handoff step: who authored it, with which provider and model, when. */
function recordTrail(db: Db, destinationThreadId: string, step: 'create' | 'send', author: ThreadSnapshot, state: string | null): void {
  db.prepare('INSERT INTO mcp_thread_handoff_trail (destination_thread_id, step, author_thread_id, author_native_session_id, provider, model, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(destinationThreadId, step, author.thread.id, author.thread.nativeSessionId ?? null, author.thread.provider, threadModel(author), state, Date.now())
}

interface TrailRow { step: string; author_thread_id: string; author_native_session_id: string | null; provider: string; model: string | null; state: string | null; created_at: number; destination_thread_id: string }

/** The trail of one destination, oldest first, with each timestamp in UTC (ISO-8601). */
export function handoffTrail(db: Db, destinationThreadId: string) {
  const rows = db.prepare('SELECT step, author_thread_id, author_native_session_id, provider, model, state, created_at, destination_thread_id FROM mcp_thread_handoff_trail WHERE destination_thread_id = ? ORDER BY id')
    .all(destinationThreadId) as TrailRow[]
  return rows.map(row => ({
    step: row.step,
    authorSessionId: row.author_thread_id,
    authorNativeSessionId: row.author_native_session_id,
    provider: row.provider,
    model: row.model,
    ...(row.state ? { state: row.state } : {}),
    destinationThreadId: row.destination_thread_id,
    timestampUtc: new Date(row.created_at).toISOString()
  }))
}

function result(value: unknown, isError = false) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], ...(isError ? { isError: true } : {}) }
}

/** Status and messages of a Thread since a cursor, with the latest turn's outcome; bounded for a model to read. */
export function threadReadout(snapshot: ThreadSnapshot, cursor: number | undefined, limit: number) {
  const indexed = snapshot.events.map((event, index) => ({ event, index }))
    .filter(({ event, index }) => event.type === 'message' && (cursor === undefined || index >= cursor))
  const window = cursor === undefined ? indexed.slice(-limit) : indexed.slice(0, limit)
  const MAX_TEXT = 4000, MAX_TOTAL = 32_000
  let total = 0, truncated = false
  const messages: Array<{ role: string; text: string }> = []
  for (const { event } of window) {
    if (event.type !== 'message') continue
    let text = event.text
    if (text.length > MAX_TEXT) { text = `${text.slice(0, MAX_TEXT)}…`; truncated = true }
    if (total + text.length > MAX_TOTAL) { truncated = true; break }
    total += text.length
    messages.push({ role: event.role, text })
  }
  const last = messages.length ? window[messages.length - 1] : undefined
  const nextCursor = last ? last.index + 1 : cursor ?? snapshot.events.length
  const pending = snapshot.events.filter(event => event.type === 'request' && event.request.state === 'pending').length
  // Files, tool outcomes and failure guidance of the latest turn, so a supervisor need not infer them
  // from prose. The closing message is already among `messages`.
  const latestTurn = snapshot.turns?.at(-1)
  const verdict = latestTurn ? turnVerdict(snapshot, latestTurn.id) : undefined
  const lastTurn = verdict ? (({ summary: _summary, ...rest }) => rest)(verdict) : null
  return {
    status: snapshot.thread.status,
    lastTurnStatus: snapshot.thread.lastTurnStatus ?? null,
    turns: snapshot.turns?.length ?? 0,
    pendingRequests: pending,
    lastTurn,
    messages,
    cursor: nextCursor,
    hasMore: indexed.some(row => row.index >= nextCursor),
    ...(truncated ? { truncated: true } : {}),
    ...(snapshot.thread.status === 'running' ? { note: 'The destination is still working; read again later with this cursor.' } : {})
  }
}

const requestKey = { type: 'string', minLength: 8, maxLength: 100, description: 'Stable caller-generated idempotency key. Reuse the same key only when retrying the same action.' }

export const THREAD_HANDOFF_TOOLS: ToolEntry[] = [
  {
    descriptor: { name: 'oxespace_thread_create', description: 'Create a new OxeChat conversation in this project (same provider by default, or pass provider: claude, codex, or antigravity). Requires a stable key; retrying the key returns the same destination.', inputSchema: {
      type: 'object',
      properties: {
        key: requestKey,
        provider: { type: 'string', enum: ['claude', 'codex', 'antigravity'], description: 'Optional provider (defaults to this conversation\'s provider).' },
        worktree: { type: 'string', maxLength: 500, description: 'Optional existing Git worktree path.' },
        gitRef: { type: 'string', maxLength: 200, description: 'Optional Git branch, tag, or commit ref.' }
      },
      required: ['key'],
      additionalProperties: false
    } },
    requiresWorkspace: true,
    handler: async (args, ctx) => {
      const values = input(args)
      const originId = origin(ctx, true), requestKey = key(values.key)
      if (!ctx.db || !ctx.threads) throw new Error('Thread service is unavailable')
      const manager = await ctx.threads
      assertLiveOrigin(ctx, originId, true)
      const author = manager.read(originId)
      const source = author.thread
      let targetProvider: ThreadProvider = source.provider
      if (values.provider !== undefined) {
        if (values.provider !== 'claude' && values.provider !== 'codex' && values.provider !== 'antigravity') {
          throw new Error('provider must be claude, codex, or antigravity')
        }
        targetProvider = values.provider
      }
      const project = new ThreadProjectService(ctx.db).context(source.projectId, source.rootPath)
      const worktreeArg = typeof values.worktree === 'string' && values.worktree.trim() ? values.worktree.trim() : undefined
      const gitRefArg = typeof values.gitRef === 'string' && values.gitRef.trim() ? values.gitRef.trim() : undefined
      const hash = createHash('sha256').update(JSON.stringify([1, originId, project.projectId, project.rootPath, targetProvider, worktreeArg, gitRefArg])).digest('hex')
      const previous = replayCreation(ctx.db, originId, requestKey, hash, project.projectId)
      if (previous) return previous
      const target = worktreeArg || gitRefArg
        ? await (await import('../services/handoff/worktree-ref')).resolveHandoffWorktreeRef(project.rootPath, { worktree: worktreeArg, gitRef: gitRefArg })
        : { worktreePath: project.rootPath, branch: null, gitRef: null, commit: null, isDefault: true }
      const db = ctx.db
      const created = db.transaction(() => {
        ctx.signal?.throwIfAborted()
        const execution = ctx.executions?.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
        if (!execution || execution.owner.kind !== 'thread' || execution.owner.id !== originId) throw new Error('Origin execution has ended')
        if (execution.access === 'read-only') throw new Error('Read-only executions cannot create or prompt another Thread.')
        const replay = replayCreation(db, originId, requestKey, hash, project.projectId)
        if (replay) return replay
        const count = db.prepare('SELECT COUNT(*) AS value FROM mcp_thread_handoffs WHERE origin_thread_id = ?').get(originId) as { value: number }
        if (count.value >= 5) throw new Error('This origin Thread has reached the limit of 5 MCP-created destinations')
        const nodeId = ctx.executions?.budget?.reserve(execution)
        const snapshot = manager.create({ workspaceId: `thread:${project.projectId}`, projectId: project.projectId, rootPath: target.worktreePath, provider: targetProvider })
        if (nodeId) ctx.executions?.budget?.bind(nodeId, { kind: 'thread', id: snapshot.thread.id }, true)
        db.prepare('INSERT INTO mcp_thread_handoffs (origin_thread_id, request_key, destination_thread_id, created_at) VALUES (?, ?, ?, ?)')
          .run(originId, requestKey, snapshot.thread.id, Date.now())
        db.prepare('INSERT INTO mcp_handoff_intents (destination_thread_id, input_sha256) VALUES (?, ?)').run(snapshot.thread.id, hash)
        recordTrail(db, snapshot.thread.id, 'create', author, null)
        return snapshot.thread.id
      }).immediate()
      if (typeof created !== 'string') return created
      const worktreeMeta = worktreeArg || gitRefArg
        ? {
          worktree: target.worktreePath,
          ...(target.branch ? { branch: target.branch } : {}),
          ...(target.gitRef ? { gitRef: target.gitRef } : {}),
          ...(target.commit ? { commit: target.commit } : {})
        }
        : {}
      return result({ threadId: created, created: true, projectId: project.projectId, provider: targetProvider, ...worktreeMeta, next: 'Use oxespace_thread_send with this threadId and a new idempotency key.' })
    }
  },
  {
    descriptor: { name: 'oxespace_thread_send', description: 'Send one text message to a Thread created by this origin via oxespace_thread_create. Requires a stable key; an uncertain prior delivery is never repeated automatically.', inputSchema: {
      type: 'object', properties: { threadId: { type: 'string' }, key: requestKey, text: { type: 'string', minLength: 1, maxLength: 65536 } }, required: ['threadId', 'key', 'text'], additionalProperties: false
    } },
    requiresWorkspace: true,
    handler: async (args, ctx) => {
      const originId = origin(ctx, true), values = input(args), requestKey = key(values.key)
      if (!ctx.db || !ctx.threads) throw new Error('Thread service is unavailable')
      const threadId = values.threadId
      const message = values.text
      if (typeof threadId !== 'string' || !threadId || typeof message !== 'string' || !message.trim() || Buffer.byteLength(message) > 65536) throw new Error('Provide a destination threadId and a nonempty message up to 65536 bytes')
      // Resolve the service before reserving a key. No asynchronous gap between lookup and reservation.
      const manager = await ctx.threads
      assertLiveOrigin(ctx, originId, true)
      const owned = ctx.db.prepare('SELECT 1 FROM mcp_thread_handoffs WHERE origin_thread_id = ? AND destination_thread_id = ?').get(originId, threadId)
      if (!owned) throw new Error('Destination Thread was not created by this origin execution')
      const hash = createHash('sha256').update(message).digest('hex')
      const previous = ctx.db.prepare('SELECT text_sha256, state FROM mcp_thread_handoff_sends WHERE destination_thread_id = ? AND request_key = ?')
        .get(threadId, requestKey) as { text_sha256: string; state: string } | undefined
      if (previous) {
        if (previous.text_sha256 !== hash) throw new Error('This key was already used for a different message')
        return result({ threadId, state: previous.state, repeated: true, ...(previous.state === 'started' || previous.state === 'unknown' ? { delivery: 'unknown', next: 'Inspect the destination Thread before deciding whether to send a new message.' } : {}) })
      }
      const count = ctx.db.prepare('SELECT COUNT(*) AS value FROM mcp_thread_handoff_sends WHERE destination_thread_id = ?').get(threadId) as { value: number }
      if (count.value >= 20) throw new Error('This destination Thread has reached the limit of 20 MCP messages')
      const author = manager.read(originId)
      ctx.db.prepare('INSERT INTO mcp_thread_handoff_sends (destination_thread_id, request_key, text_sha256, state, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(threadId, requestKey, hash, 'started', Date.now())
      try {
        // The destination's model reads this as a teammate's request, never as the person's (see teammate-envelope).
        await manager.send(threadId, message, [], { author: { kind: 'agent', label: author.thread.title, threadId: originId, provider: author.thread.provider } })
        ctx.db.prepare("UPDATE mcp_thread_handoff_sends SET state = 'submitted', updated_at = ? WHERE destination_thread_id = ? AND request_key = ?")
          .run(Date.now(), threadId, requestKey)
        recordTrail(ctx.db, threadId, 'send', author, 'submitted')
        return result({ threadId, state: 'submitted', delivery: 'accepted-by-thread', note: 'The agent turn may still be running.' })
      } catch (error) {
        ctx.db.prepare("UPDATE mcp_thread_handoff_sends SET state = 'unknown', updated_at = ? WHERE destination_thread_id = ? AND request_key = ?")
          .run(Date.now(), threadId, requestKey)
        recordTrail(ctx.db, threadId, 'send', author, 'unknown')
        return result({ threadId, state: 'unknown', delivery: 'unknown', error: error instanceof Error ? error.message : 'Thread submission failed', next: 'Inspect the destination Thread before deciding whether to send a new message.' }, true)
      }
    }
  }
  ,
  {
    descriptor: { name: 'oxespace_thread_read', description: 'Read what happened in a Thread this origin created with oxespace_thread_create: its status and the messages since a cursor. Pass the returned cursor next time to read only new messages.', inputSchema: {
      type: 'object', properties: {
        threadId: { type: 'string' },
        cursor: { type: 'integer', minimum: 0, description: 'Value returned by a previous read; omit to read the latest messages.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum messages to return (default 20).' }
      }, required: ['threadId'], additionalProperties: false
    } },
    requiresWorkspace: true,
    handler: async (args, ctx) => {
      const originId = origin(ctx), values = input(args)
      if (!ctx.db || !ctx.threads) throw new Error('Thread service is unavailable')
      const threadId = values.threadId
      if (typeof threadId !== 'string' || !threadId) throw new Error('Provide the destination threadId')
      const manager = await ctx.threads
      assertLiveOrigin(ctx, originId)
      // Only the lineage this origin created is readable: its handoffs.
      const owned = ctx.db.prepare('SELECT 1 FROM mcp_thread_handoffs WHERE origin_thread_id = ? AND destination_thread_id = ?').get(originId, threadId)
      if (!owned) throw new Error('Destination Thread was not created by this origin execution')
      const limit = typeof values.limit === 'number' && Number.isInteger(values.limit) ? Math.min(50, Math.max(1, values.limit)) : 20
      const cursor = typeof values.cursor === 'number' && Number.isInteger(values.cursor) && values.cursor >= 0 ? values.cursor : undefined
      return result({ threadId, ...threadReadout(manager.read(threadId), cursor, limit), trail: handoffTrail(ctx.db, threadId) })
    }
  }
]
