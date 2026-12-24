import { randomUUID } from 'node:crypto'
import { channel } from 'node:diagnostics_channel'
import type { ConversationThread } from '../../../../shared/types/thread'
import type { BackgroundShell } from './thread-background'

// E1 is an internal, read-only projection. Do not include titles, paths, native
// sessions, commands, queue contents, event payloads or authentication data.
export type CatalogRow =
  | { kind: 'thread'; id: string; workspaceId: string; projectId: string; status: ConversationThread['status']
    generation?: number; parentThreadId?: string; lastTurnStatus?: ConversationThread['lastTurnStatus']
    updatedAt: number; pinned: boolean; archived: boolean; running: number; unconfirmed: boolean }
  | { kind: 'shell'; id: string; threadId: string; state: BackgroundShell['state']; since: number }

export function threadRow(row: ConversationThread): Extract<CatalogRow, { kind: 'thread' }> {
  return {
    kind: 'thread', id: row.id, workspaceId: row.workspaceId, projectId: row.projectId,
    generation: row.generation, parentThreadId: row.parentThreadId, status: row.status,
    lastTurnStatus: row.lastTurnStatus, updatedAt: row.updatedAt, pinned: row.pinned,
    archived: !!row.archived, running: row.background?.running ?? 0, unconfirmed: !!row.background?.unconfirmed
  }
}

interface Cursor { version: 1; host: string; scope: string; position: number }
interface Snapshot extends Cursor { kind: 'reset'; rows: readonly CatalogRow[] }
interface Delta extends Cursor {
  kind: 'delta'
  base: number
  updates: readonly CatalogRow[]
  removed: readonly string[]
  order?: readonly string[]
}
type Recovery = Snapshot | { kind: 'replay'; changes: readonly Delta[] }

const MAX_ROWS = 2_048
const MAX_ROW_BYTES = 2_048
const WINDOW_BYTES = 256 * 1024
const WINDOW_MS = 30_000
const WINDOW_CHANGES = 128
const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value))
const sameScope = (a: Cursor, b: Cursor): boolean => a.version === b.version && a.host === b.host && a.scope === b.scope
const same = (a: CatalogRow | undefined, b: CatalogRow): boolean => JSON.stringify(a) === JSON.stringify(b)
const validId = (id: string): boolean => typeof id === 'string' && id.length > 0 && id.length <= 256 && !id.includes('\0')

/** A single authorized scope. Only results of actual list reads are observed.
 * A filtered read has authority over exactly the requested IDs, never over
 * global membership or order in the rest of the catalog. */
export class ThreadCatalogShadow {
  private readonly scope = randomUUID()
  private position = 0
  private rows = new Map<string, CatalogRow>()
  private readonly journal: { at: number; size: number; delta: Delta }[] = []
  private retained = 0

  constructor(private readonly host: string, private readonly now = (): number => performance.now()) {}

  cursor(): Cursor { return { version: 1, host: this.host, scope: this.scope, position: this.position } }

  observe(rows: readonly CatalogRow[], filter?: readonly string[]): void {
    if (rows.length > MAX_ROWS || (filter && (filter.length > 64 || !filter.every(validId)))) throw Error('Catalog input limit')
    const pending = new Set(filter ?? this.rows.keys())
    const updates: CatalogRow[] = []
    const seen = new Set<string>()
    for (const row of rows) {
      if (!validId(row.id) || seen.has(row.id) || (filter && !pending.has(row.id)) ||
          (row.kind === 'thread'
            ? !validId(row.workspaceId) || !validId(row.projectId) || (row.parentThreadId !== undefined && !validId(row.parentThreadId))
            : !validId(row.threadId)) || bytes(row) > MAX_ROW_BYTES) throw Error('Invalid catalog record')
      seen.add(row.id)
      pending.delete(row.id)
      if (!same(this.rows.get(row.id), row)) updates.push({ ...row })
    }
    const removed = [...pending].filter(id => this.rows.has(id))
    if (filter && !updates.length && !removed.length) return
    const next = new Map(this.rows)
    for (const id of removed) next.delete(id)
    for (const row of updates) next.set(row.id, row)
    if (next.size > MAX_ROWS) throw Error('Catalog capacity')
    const order = !filter && [...next.keys()].some((id, i) => rows[i].id !== id) ? [...seen] : undefined
    if (!updates.length && !removed.length && !order) return
    if (this.position >= Number.MAX_SAFE_INTEGER) throw Error('Catalog cursor exhausted')
    const base = this.position++
    this.rows = order ? new Map(order.map(id => [id, next.get(id)!])) : next
    const delta: Delta = { ...this.cursor(), kind: 'delta', base, updates, removed, order }
    const size = bytes(delta)
    const at = this.now()
    this.journal.push({ at, size, delta })
    this.retained += size
    this.expire(at)
  }

  private expire(now: number): void {
    while (this.journal.length && (this.journal.length > WINDOW_CHANGES || this.retained > WINDOW_BYTES ||
      now - this.journal[0].at >= WINDOW_MS)) {
      this.retained -= this.journal.shift()!.size
    }
  }

  recover(from?: Cursor): Recovery {
    this.expire(this.now())
    if (from && sameScope(from, this.cursor()) && Number.isSafeInteger(from.position) &&
        from.position >= (this.journal[0]?.delta.base ?? this.position) && from.position <= this.position) {
      return { kind: 'replay', changes: this.journal.filter(entry => entry.delta.base >= from.position).map(entry => entry.delta) }
    }
    return { ...this.cursor(), kind: 'reset', rows: [...this.rows.values()] }
  }
}

/** Consumer oracle for the in-process experiment. A reset is only accepted
 * as the answer to a synchronous authoritative read of the current scope. */
export class CatalogReplica {
  cursor?: Cursor
  private rows = new Map<string, CatalogRow>()
  list(): CatalogRow[] { return [...this.rows.values()] }
  get(id: string): CatalogRow | undefined { return this.rows.get(id) }

  apply(recovery: Recovery): boolean {
    if (recovery.kind === 'reset') {
      const { rows, version, host, scope, position } = recovery
      if (this.cursor && (!sameScope(recovery, this.cursor) || position < this.cursor.position)) return false
      this.rows = new Map(rows.map(row => [row.id, row]))
      this.cursor = { version, host, scope, position }
      return true
    }
    if (!this.cursor) return false
    if (!recovery.changes.length) return true
    let cursor = this.cursor
    let next = new Map(this.rows)
    for (const change of recovery.changes) {
      if (!sameScope(change, cursor) || !Number.isSafeInteger(change.position) || change.position !== change.base + 1) return false
      if (change.position <= cursor.position) continue
      if (change.base !== cursor.position) return false
      for (const id of change.removed) next.delete(id)
      for (const row of change.updates) next.set(row.id, row)
      if (change.order) {
        if (change.order.length !== next.size || new Set(change.order).size !== next.size || change.order.some(id => !next.has(id))) return false
        next = new Map(change.order.map(id => [id, next.get(id)!]))
      }
      cursor = { ...cursor, position: change.position }
    }
    this.rows = next
    this.cursor = cursor
    return true
  }
}

const metrics = channel('oxespace.chat.catalog')
const MAX_SHELL_SCOPES = 4
const MAX_SHELLS = 128

interface Projection {
  catalog: ThreadCatalogShadow
  replica: CatalogReplica
}

interface WindowState {
  frame: object
  threads?: Projection
  visibility: Map<string, string>
  background: Map<string, Projection>
}

interface ReadContext {
  sender: { isDestroyed(): boolean; mainFrame: object }
  senderFrame: object | null
}

// This signature never leaves the main process or enters the journal. Changing
// the authorization context invalidates old cursors, even for a reused ID.
function visibility(thread: ConversationThread): string {
  const signature = JSON.stringify([thread.workspaceId, thread.projectId, thread.generation, thread.configurationRevision,
    thread.provider, thread.accountId, thread.access, thread.approvalPolicy, thread.networkAccess, thread.mode])
  if (signature.length > 1024) throw Error('Catalog visibility limit')
  return signature
}

/** Behind OXESPACE_CATALOG_SHADOW. Called only after the IPC sender guard and
 * existing service authorization. No extra reads, subscriptions or renderer API.
 * Each frame owns a thread catalog and a bounded set of independent shell scopes. */
export class ThreadCatalogObserver {
  private readonly host = randomUUID()
  private windows = new WeakMap<object, WindowState>()
  private stopped = false

  stop(): void {
    this.stopped = true
    this.windows = new WeakMap()
  }

  private projection(): Projection {
    return { catalog: new ThreadCatalogShadow(this.host), replica: new CatalogReplica() }
  }

  private observe(event: ReadContext, kind: CatalogRow['kind'], read: (window: WindowState) => {
    projection: Projection; rows: CatalogRow[]; filter?: string[]
  } | undefined): void {
    if (this.stopped) return
    const started = performance.now()
    try {
      const { sender, senderFrame } = event
      if (!senderFrame || sender.isDestroyed() || sender.mainFrame !== senderFrame) {
        this.windows.delete(sender)
        return
      }
      let window = this.windows.get(sender)
      if (!window || window.frame !== senderFrame) {
        window = { frame: senderFrame, visibility: new Map(), background: new Map() }
        this.windows.set(sender, window)
      }
      const sample = read(window)
      if (!sample) return
      const { projection: { catalog, replica }, rows, filter } = sample
      catalog.observe(rows, filter)
      const recovery = catalog.recover(replica.cursor)
      const applied = replica.apply(recovery)
      const expected = filter ? new Map(rows.map(row => [row.id, row])) : undefined
      const equal = applied && (expected && filter
        ? filter.every(id => {
          const row = expected.get(id)
          return row ? same(replica.get(id), row) : !replica.get(id)
        })
        : JSON.stringify(replica.list()) === JSON.stringify(rows))
      if (!equal) this.windows.delete(sender)
      if (metrics.hasSubscribers) metrics.publish({
        kind, equal, reset: recovery.kind === 'reset', filtered: !!filter, count: rows.length,
        observedBytes: bytes(rows), recoveryBytes: bytes(recovery), elapsedMs: performance.now() - started
      })
    } catch {
      // Discard partial state. Diagnostics must not fail an authorized IPC read.
      this.windows.delete(event.sender)
      if (metrics.hasSubscribers) metrics.publish({ kind, discarded: true })
    }
  }

  threads(event: ReadContext, threads: ConversationThread[], filter?: string[]): void {
    this.observe(event, 'thread', window => {
      // A partial result cannot initialize a global catalog or establish its order.
      if (filter && !window.threads) return
      if (threads.length > MAX_ROWS || (filter && (filter.length > 64 || !filter.every(validId)))) throw Error('Catalog input limit')
      const visible = new Map(threads.map(thread => [thread.id, visibility(thread)]))
      const previous = window.visibility
      if (threads.some(({ id }) => previous.has(id) && previous.get(id) !== visible.get(id))) {
        window.threads = undefined
        previous.clear()
        window.background.clear()
        if (filter) return
      }
      for (const id of filter ?? window.background.keys()) if (!visible.has(id)) window.background.delete(id)
      if (filter) {
        for (const id of filter) previous.delete(id)
        for (const [id, key] of visible) previous.set(id, key)
      } else window.visibility = visible
      window.threads ??= this.projection()
      return { projection: window.threads, rows: threads.map(threadRow), filter }
    })
  }

  background(event: ReadContext, threadId: string, shells: BackgroundShell[]): void {
    this.observe(event, 'shell', window => {
      if (!validId(threadId) || shells.length > MAX_SHELLS) throw Error('Shell input limit')
      const scopes = window.background
      const projection = scopes.get(threadId) ?? this.projection()
      scopes.delete(threadId)
      scopes.set(threadId, projection)
      if (scopes.size > MAX_SHELL_SCOPES) scopes.delete(scopes.keys().next().value!)
      // Agent commands and OXESpace jobs may reuse the same source ID.
      return { projection, rows: shells.map(({ id, startedBy, state, since }) => {
        if (!validId(id)) throw Error('Invalid shell ID')
        return { kind: 'shell' as const, id: startedBy + ':' + id, threadId, state, since }
      }) }
    })
  }
}
