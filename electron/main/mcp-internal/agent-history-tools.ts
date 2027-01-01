import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import type { ThreadEvent } from '../../../shared/types/thread'
import { agentHistoryMessage } from '../services/conversation/agent-context'
import { directAgent } from '../services/conversation/agent-runtime'
import { inputError } from './contract-validator'
import type { ToolContext, ToolEntry } from './tool-registry'

const SEARCH = 'oxespace_history_search'
const READ = 'oxespace_history_read'
const MAX_RESULTS = 6
const EXCERPT = 256
const PAGE = 1_800
const SCAN_BYTES = 1024 * 1024
type Db = NonNullable<ToolContext['db']>
type Row = { seq: number; data: string | null }

function result(value: unknown, isError = false) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], ...(isError ? { isError } : {}) }
}

const denied = () => result({ code: 'denied', message: 'History requires the current direct Agent conversation.' }, true)
const missing = () => result({ code: 'not-found' }, true)

async function currentConversation(ctx: ToolContext) {
  const authenticate = () => ctx.executions?.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
  const caller = authenticate()
  if (caller?.owner.kind !== 'thread' || !ctx.db || !ctx.threads || ctx.signal?.aborted) return
  const manager = await ctx.threads
  if (ctx.signal?.aborted || authenticate() !== caller) return
  const id = caller.owner.id
  // Do not use the cached tool roles here. A channel may have bound this lane after launch.
  if (ctx.db.prepare('SELECT 1 FROM channel_members WHERE thread_id=? UNION ALL SELECT 1 FROM channel_helpers WHERE thread_id=? LIMIT 1').get(id, id)) return
  const t = manager.readThread(id)
  if (t.id !== id || t.archived || !directAgent(t) || t.workspaceId !== caller.workspaceId || resolve(t.rootPath) !== caller.canonicalRoot) return
  const target = t.agentRuntime?.target
  if (target && (target.kind !== 'direct' || target.conversationId !== id)) return
  if (t.agentOwnerId) {
    const owner = ctx.oxeAgents?.getBySlug(t.projectId.slice('oxeagent:'.length))
    if (owner?.id !== t.agentOwnerId || owner.archived || owner.homePath !== t.rootPath) return
  }
  // Live event rows share the originating prompt's turn_id, including steering and partial replies.
  let before = Number.MAX_SAFE_INTEGER
  if (t.status === 'running' || t.status === 'approval') {
    const row = ctx.db.prepare('SELECT MIN(seq) AS start FROM conversation_events WHERE thread_id=? AND turn_id=' +
      '(SELECT turn_id FROM conversation_events WHERE thread_id=? ORDER BY seq DESC LIMIT 1)').get(id, id) as { start: number | null }
    if (row.start === null) return
    before = row.start
  }
  return { db: ctx.db, id, before }
}

type Scope = { db: Db; id: string; before: number }

// Both tables are indexed by (thread_id, seq). Negative sequences are already imported local pages.
// Never ask a provider to load more history, and never materialize an oversized tool event.
function rows({ db, id, before }: Scope, cursor: number, count: number) {
  const sql = 'SELECT seq, CASE WHEN length(CAST(data_json AS BLOB)) <= ? THEN data_json END AS data FROM (' +
    'SELECT seq, data_json FROM conversation_events WHERE thread_id=? AND seq<? UNION ALL ' +
    'SELECT seq, data_json FROM conversation_native_history WHERE thread_id=? AND seq<?) ORDER BY seq DESC LIMIT ?'
  const end = Math.min(cursor, before)
  return db.prepare(sql).iterate(SCAN_BYTES, id, end, id, end, count) as Iterable<Row>
}

function messageAt(scope: Scope, row: Row) {
  if (!row.data) return
  const message = agentHistoryMessage(JSON.parse(row.data) as ThreadEvent)
  if (!message) return
  // Bind the lookup to this conversation and message, even across rewinds or colliding provider IDs.
  const digest = createHash('sha256').update(JSON.stringify([scope.id, row.seq, message.id, message.text])).digest('hex')
  return { ...message, sourceId: row.seq + '.' + digest }
}

function read(scope: Scope, sourceId: string, offset: number) {
  const seq = Number(sourceId.split('.')[0])
  if (!Number.isSafeInteger(seq) || seq >= scope.before) return missing()
  for (const row of rows(scope, seq + 1, 1)) {
    const message = messageAt(scope, row)
    if (!message || message.sourceId !== sourceId || offset >= message.text.length) return missing()
    const text = message.text.slice(offset, offset + PAGE)
    const more = offset + text.length < message.text.length
    return result({ sourceId, role: message.role, text, offset, nextOffset: more ? offset + text.length : null,
      truncated: more || !!message.textTruncated })
  }
  return missing()
}

function search(scope: Scope, query: string, before: number, limit: number) {
  const needle = query.trim().toLowerCase()
  const matches = []
  let bytes = 0, scanned = 0, next = before, omitted = false
  for (const row of rows(scope, before, 513)) {
    if (scanned >= 512 || matches.length >= limit || bytes >= SCAN_BYTES) return result({ matches, nextBefore: next, truncated: true })
    scanned++
    next = row.seq
    if (!row.data) { omitted = true; continue }
    bytes += Buffer.byteLength(row.data)
    const message = messageAt(scope, row)
    if (!message) continue
    if (message.textTruncated) omitted = true
    const index = message.text.toLowerCase().indexOf(needle)
    if (index < 0) continue
    const offset = Math.max(0, index - 64)
    matches.push({ sourceId: message.sourceId, role: message.role, offset,
      text: message.text.slice(offset, offset + EXCERPT), truncated: !!message.textTruncated || offset > 0 || message.text.length > EXCERPT })
  }
  return result({ matches, nextBefore: null, truncated: omitted })
}

function historyTool(name: typeof READ | typeof SEARCH, description: string, properties: Record<string, unknown>, required: string): ToolEntry {
  return {
    requiresWorkspace: true,
    outputLimit: 12_000,
    descriptor: {
      name, description,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties, required: [required], additionalProperties: false }
    },
    async handler(args, ctx) {
      const { capabilities } = await import('./tool-registry')
      if (inputError(capabilities.routes.get(name), args)) return result({ code: 'invalid' }, true)
      const { query, sourceId, offset = 0, limit = 5, before = Number.MAX_SAFE_INTEGER } = args as {
        query?: string; sourceId?: string; offset?: number; limit?: number; before?: number
      }
      if (name === SEARCH && !query?.trim()) return result({ code: 'invalid' }, true)
      try {
        const scope = await currentConversation(ctx)
        if (!scope || ctx.signal?.aborted || !ctx.executions?.isLive(ctx.executionId)) return denied()
        return name === READ ? read(scope, sourceId!, offset) : search(scope, query!, before, limit)
      } catch {
        // Never relay authentication, database, profile or transcript errors to a model.
        return denied()
      }
    }
  }
}

export const AGENT_HISTORY_TOOLS = [
  historyTool(SEARCH, 'Search earlier public messages in this direct Agent conversation. Literal query, newest first. Pass nextBefore as before even for empty pages.', {
    query: { type: 'string', minLength: 1, maxLength: 160 },
    limit: { type: 'integer', minimum: 1, maximum: MAX_RESULTS },
    before: { type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }
  }, 'query'),
  historyTool(READ, 'Read a redacted message in this direct Agent conversation. Use sourceId and offset from history_search, then nextOffset.', {
    sourceId: { type: 'string', minLength: 66, maxLength: 82 },
    offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
  }, 'sourceId')
]
