import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import type { Statement } from 'better-sqlite3'
import type { AppDatabase } from '../../db'
import { compatibleEvent, destinations, executionCapabilities, validThreadEvent } from '../../../../shared/threadExecution'
import type { ThreadEvent, ThreadSnapshot } from '../../../../shared/types/thread'
import { evidenceCopy, toolEvidence } from './thread-evidence'
import { deferProjection, type PackedProjection } from './journal-compaction'

type Thread = ThreadSnapshot['thread']
export type Change = { slot: number; event: ThreadEvent; turnId?: string; operationId?: string }
export interface ExecutionFact {
  schemaVersion: 3
  sequence: number
  eventId: string
  threadId: string
  workspaceId: string
  sessionId: string
  generation: number
  provider: Thread['provider']
  turnId?: string
  operationId?: string
  correlationId: string
  causationId?: string
  agentId?: string
  itemId?: string
  messageId?: string
  toolCallId?: string
  timestamp: number
  slot: number
  status?: string
  metadata: { origin: 'legacy' | 'runtime'; destination: string; acknowledgement: string }
  body: { type: 'put'; payload: ThreadEvent } | { type: 'truncate' } | { type: 'unsupported' }
}

type Row = { seq: number; digest: string; data: Buffer }
type Head = { seq: number; size: number; digest: string; dirty: number; seed: Buffer | null }
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex')
function pack(value: unknown): Buffer {
  const data = Buffer.from(JSON.stringify(value))
  return data.length < 2048 ? data : Buffer.concat([Buffer.from([0]), deflateRawSync(data, { level: 1 })])
}
function unpack(row: Row): unknown {
  if (hash(row.data) !== row.digest) throw Error('Timeline checksum mismatch')
  return JSON.parse((row.data[0] === 0 ? inflateRawSync(row.data.subarray(1)) : row.data).toString('utf8'))
}

/** Retain only display evidence. Replaying a decision never re-registers it with an adapter. */
function safePayload(event: ThreadEvent): ThreadEvent {
  event = compatibleEvent(event)
  if (event.type === 'request') {
    const { schema: _schema, requestedPermissions: _permissions, ...request } = event.request
    return evidenceCopy({ ...event, request })
  }
  return evidenceCopy(event.type === 'tool' ? toolEvidence(event) : event)
}

export function applyExecutionFact(events: ThreadEvent[], fact: ExecutionFact): void {
  if (fact.schemaVersion !== 3 || !Number.isSafeInteger(fact.slot) || fact.slot < 0 || fact.slot > events.length) throw Error('Invalid timeline position')
  if (fact.body.type === 'truncate') events.length = fact.slot
  else if (fact.body.type === 'put' && validThreadEvent(fact.body.payload)) events[fact.slot] = fact.body.payload
  else throw Error('Unsupported timeline record')
}

/** One cursor per conversation. All appends share the v2 projection's SQLite transaction. */
export class ExecutionJournal {
  // Remember lengths only for projections packed here, never a caller's mutable
  // snapshot. A rollback, eviction or new process simply takes the normal path.
  private readonly packedSizes = new Map<string, number>()
  private headQuery?: Statement<[number, string], Head>
  private lastQuery?: Statement<[string], Row & { size: number; event_id: string }>

  constructor(private readonly db: AppDatabase) {}

  private verifiedHead(id: string, bootstrap = false) {
    // Reuse the statements, never the integrity verdict. Only bootstrap can
    // restore a missing first fact and needs the potentially large seed buffer.
    this.headQuery ??= this.db.prepare<[number, string], Head>('SELECT seq,size,digest,dirty,CASE WHEN ? THEN seed END AS seed FROM thread_execution_heads WHERE thread_id=?')
    this.lastQuery ??= this.db.prepare<[string], Row & { size: number; event_id: string }>('SELECT seq,size,event_id,digest,data FROM thread_execution_v3 WHERE thread_id=? ORDER BY seq DESC LIMIT 1')
    const expected = this.headQuery.get(bootstrap ? 1 : 0, id)
    const last = this.lastQuery.get(id)
    if (!expected && !last) return
    if (!last && bootstrap && expected?.seq === 1 && expected.seed && process.env.OXE_THREAD_REPLAY !== 'off') {
      const fact = unpack({ ...expected, data: expected.seed }) as ExecutionFact
      if (fact.threadId !== id || fact.sequence !== 1) throw Error('Invalid timeline seed')
      this.db.prepare('INSERT INTO thread_execution_v3(thread_id,seq,event_id,slot,size,digest,data) VALUES (?,1,?,?,?,?,?)')
        .run(id, fact.eventId, fact.slot, expected.size, expected.digest, expected.seed)
      return { ...expected, event_id: fact.eventId }
    }
    if (!expected || !last || expected.seq !== last.seq || expected.size !== last.size ||
        expected.digest !== last.digest || expected.digest !== hash(last.data)) throw Error('Timeline head mismatch')
    return { ...expected, event_id: last.event_id }
  }

  /** A checkpoint is a slot projection. All preceding facts remain in the journal
   * for ordered replay. Truncation always establishes a new checkpoint boundary,
   * so no earlier truncate can occur between the base and this transaction. */
  private checkpoint(id: string, prior: number, sequence: number, size: number, rewind: boolean): Buffer {
    let unchanged: Buffer | undefined
    let events: ThreadEvent[] = []
    if (prior) {
      const row = this.db.prepare('SELECT seq,digest,data FROM thread_execution_snapshots WHERE thread_id=? AND seq=?').get(id, prior) as Row
      try {
        // A rewind to a known checkpoint can drop a whole appended suffix.
        // Reuse its verified bytes only if no retained slot has been revised.
        if (rewind && this.packedSizes.get(row.digest) === size && hash(row.data) === row.digest &&
            !this.db.prepare('SELECT 1 FROM thread_execution_v3 WHERE thread_id=? AND seq>? AND seq<=? AND slot<? LIMIT 1')
              .get(id, prior, sequence, size)) {
          unchanged = row.data
        } else {
          const value = unpack(row)
          if (!Array.isArray(value) || !value.every(validThreadEvent)) throw Error('Invalid timeline base')
          events = value
        }
      } catch {
        // Use the normal verified fallback when the latest checkpoint is damaged.
        return pack(this.replay(id).events)
      }
    }
    // A stream can revise the same large message 512 times. Decode only its final
    // evidence. Count all rows to detect a sequence gap before compacting.
    const tail = this.db.prepare(`SELECT f.seq,f.slot,f.digest,f.data,t.revisions
      FROM (SELECT slot,MAX(seq) AS latest,COUNT(*) AS revisions FROM thread_execution_v3
            WHERE thread_id=? AND seq>? AND seq<=? GROUP BY slot) t
      JOIN thread_execution_v3 f ON f.thread_id=? AND f.seq=t.latest ORDER BY t.slot`)
    let count = 0
    for (const row of tail.iterate(id, prior, sequence, id) as Iterable<Row & { slot: number; revisions: number }>) {
      const fact = unpack(row) as ExecutionFact
      if (fact.threadId !== id || fact.sequence !== row.seq || fact.slot !== row.slot) throw Error('Timeline gap')
      // A rewind can discard slots introduced since the last checkpoint.
      // Their facts count toward continuity but must not follow the truncate.
      if (unchanged && row.slot <= size) {
        if (fact.slot !== size || fact.schemaVersion !== 3 || fact.body.type !== 'truncate' ||
            fact.sequence !== sequence) throw Error('Invalid timeline rewind')
      } else if (row.slot <= size) applyExecutionFact(events, fact)
      count += row.revisions
    }
    if (count !== sequence - prior || (!unchanged && events.length !== size)) throw Error('Incomplete timeline checkpoint')
    return unchanged ?? pack(events)
  }

  append(thread: Thread, changes: Change[], size: number, truncated: boolean, base: () => Change[]): void {
    if (!this.db.inTransaction) throw Error('Timeline writes require a transaction')
    if (!size && !changes.length && !truncated) return
    const last = this.verifiedHead(thread.id)
    if (last && !changes.length && !truncated) return
    const prior = this.db.prepare('SELECT seq FROM thread_execution_snapshots WHERE thread_id = ? ORDER BY seq DESC LIMIT 1').get(thread.id) as { seq: number } | undefined
    let sequence = last?.seq ?? prior?.seq ?? 0
    let cause = last?.event_id
    const legacy = sequence === 0 && (changes.length !== size || changes.some((entry, i) => entry.slot !== i))
    if (legacy) changes = base()
    const checkpoint = sequence + changes.length - (prior?.seq ?? 0) >= 512 || truncated
    // A complete import already visits every slot in order. Keep its sanitized payloads
    // only until the checkpoint is packed, never across a transaction or a rollback.
    const complete = checkpoint && changes.length === size && changes.every((entry, index) => entry.slot === index)
      ? [] as ThreadEvent[] : undefined
    const insert = this.db.prepare('INSERT INTO thread_execution_v3 (thread_id,seq,event_id,slot,size,digest,data) VALUES (?,?,?,?,?,?,?)')
    const write = (slot: number, change?: Change) => {
      const event = change && compatibleEvent(change.event)
      const itemId = event && 'id' in event ? event.id : undefined
      const turnId = change?.turnId
      const generation = thread.generation ?? 1
      const fact: ExecutionFact = {
        schemaVersion: 3, sequence: ++sequence, eventId: randomUUID(), threadId: thread.id, workspaceId: thread.workspaceId,
        sessionId: thread.nativeSessionId ?? thread.id + ':' + generation, generation, provider: thread.provider,
        turnId, operationId: change?.operationId, itemId, correlationId: change?.operationId ?? turnId ?? thread.id,
        causationId: cause, timestamp: Date.now(), slot,
        messageId: event?.type === 'message' ? itemId : undefined,
        toolCallId: event?.type === 'tool' ? itemId : undefined,
        agentId: event?.type === 'tool' ? event.agentId : event?.type === 'subagent' ? event.senderThreadId : undefined,
        status: event && 'state' in event ? event.state : event?.type === 'completed' ? event.status : event?.type === 'request' ? event.request.state : undefined,
        metadata: { origin: legacy ? 'legacy' : 'runtime', acknowledgement: executionCapabilities[thread.provider].acknowledgement,
          destination: event ? destinations[event.type] ?? 'quarantine' : 'truncate' },
        body: !event ? { type: 'truncate' } : validThreadEvent(event) ? { type: 'put', payload: safePayload(event) } : { type: 'unsupported' }
      }
      if (complete && fact.body.type === 'put') complete.push(fact.body.payload)
      const data = pack(fact)
      insert.run(thread.id, sequence, fact.eventId, slot, size, hash(data), data)
      cause = fact.eventId
    }
    for (const change of changes) write(change.slot, change)
    if (truncated && !legacy) write(size)
    this.db.prepare(`INSERT INTO thread_execution_heads(thread_id,seq,size,digest,seed)
      SELECT thread_id,seq,size,digest,CASE WHEN seq=1 THEN data END FROM thread_execution_v3 WHERE thread_id=? AND seq=?
      ON CONFLICT(thread_id) DO UPDATE SET seq=excluded.seq,size=excluded.size,digest=excluded.digest,seed=excluded.seed,dirty=0`)
      .run(thread.id, sequence)
    if (truncated) this.db.prepare('DELETE FROM thread_execution_deleted_envelopes WHERE thread_id=? AND seq>=?').run(thread.id, size)
    // A checkpoint is a sanitized projection, never a bag of commands to dispatch.
    if (checkpoint) {
      // Never defer a rewind, import or first base. A second interval
      // without a finished snapshot forces synchronous backpressure.
      if (!truncated && !complete && prior && size >= 1024 &&
          deferProjection(this.db, thread.id, prior.seq, sequence)) return
      // Only use persisted evidence (including this transaction's tail). The
      // caller's mutable snapshot can contain speculative edits before eventsFrom.
      const data = complete?.length === size ? pack(complete) : this.checkpoint(thread.id, prior?.seq ?? 0, sequence, size, truncated)
      const digest = hash(data)
      this.db.prepare('INSERT OR REPLACE INTO thread_execution_snapshots(thread_id,seq,digest,data) VALUES (?,?,?,?)').run(thread.id, sequence, digest, data)
      this.packedSizes.set(digest, size)
      if (this.packedSizes.size > 16) this.packedSizes.delete(this.packedSizes.keys().next().value!)
      const keep = this.db.prepare('SELECT seq FROM thread_execution_snapshots WHERE thread_id=? ORDER BY seq DESC LIMIT 1 OFFSET 1').get(thread.id) as { seq: number } | undefined
      if (keep || truncated) {
        const floor = truncated ? sequence : keep!.seq
        this.db.prepare('DELETE FROM thread_execution_snapshots WHERE thread_id=? AND seq < ?').run(thread.id, floor)
        this.db.prepare('DELETE FROM thread_execution_v3 WHERE thread_id=? AND seq < ?').run(thread.id, floor)
      }
    }
  }

  /** Normal window reads only verify the head. Out-of-band projection edits require replay. */
  reconcile(thread: Thread, bootstrap = false): void {
    const id = thread.id
    const head = this.verifiedHead(id, bootstrap)
    if (!head) {
      // Import only on a full load. Opening a renderer window must stay paginated.
      if (bootstrap) this.db.transaction(() => {
        const rows = this.db.prepare('SELECT seq,turn_id,data_json FROM conversation_events WHERE thread_id=? ORDER BY seq').all(id) as Array<{ seq: number; turn_id: string | null; data_json: string }>
        if (!rows.length || rows.some((row, index) => row.seq !== index)) return
        this.append(thread, [], rows.length, false, () => rows.map(row => ({
          slot: row.seq, turnId: row.turn_id ?? undefined, event: JSON.parse(row.data_json) as ThreadEvent
        })))
      })()
      return
    }
    if (!head.dirty || process.env.OXE_THREAD_REPLAY === 'off') return
    this.db.transaction(() => {
      const { events, sequence } = this.replay(id)
      if (events.length !== head.size || sequence !== head.seq) throw Error('Incomplete timeline replay')
      const current = this.db.prepare('SELECT turn_id,data_json FROM conversation_events WHERE thread_id=? AND seq=?')
      const upsert = this.db.prepare(`INSERT INTO conversation_events(thread_id,seq,turn_id,data_json,rev) VALUES (?,?,?,?,0)
        ON CONFLICT(thread_id,seq) DO UPDATE SET turn_id=excluded.turn_id,data_json=excluded.data_json`)
      const restore = this.db.prepare(`INSERT INTO conversation_event_envelopes
        (thread_id,seq,event_id,operation_id,turn_id,generation,schema_version,created_at,updated_at)
        SELECT thread_id,seq,event_id,operation_id,turn_id,generation,schema_version,created_at,updated_at
        FROM thread_execution_deleted_envelopes WHERE thread_id=? AND seq<?
        ON CONFLICT(thread_id,seq) DO NOTHING`)
      let changed = this.db.prepare('DELETE FROM conversation_events WHERE thread_id=? AND seq>=?').run(id, events.length).changes > 0
      const repaired: Change[] = []
      const owners: Change[] = []
      let turn: string | null = null
      events.forEach((event, slot) => {
        if (event.type === 'message' && event.role === 'user' && event.phase !== 'steer') turn = event.id
        const original = { slot, turnId: turn ?? undefined, event }
        const row = current.get(id, slot) as { turn_id: string | null; data_json: string } | undefined
        let live: ThreadEvent | undefined
        if (row) {
          try { live = JSON.parse(row.data_json) as ThreadEvent } catch { /* Replace malformed JSON from verified evidence. */ }
        }
        const matches = live && validThreadEvent(compatibleEvent(live)) && isDeepStrictEqual(safePayload(live), event)
        if (row && matches) {
          if (row.turn_id !== turn) {
            upsert.run(id, slot, turn, row.data_json)
            changed = true
          }
          owners.push(original)
          return
        }
        if (live?.type === 'request' && live.request?.state === 'pending') throw Error('Active request diverges from timeline')
        const expires = event.type === 'request' && event.request.state === 'pending'
        const value: ThreadEvent = expires ? { ...event, request: { ...event.request, state: 'expired' } } : event
        upsert.run(id, slot, turn, JSON.stringify(value))
        changed = true
        if (expires) repaired.push({ ...original, event: value })
        owners.push({ ...original, event: value })
      })
      if (restore.run(id, events.length).changes) changed = true
      this.db.prepare('DELETE FROM thread_execution_deleted_envelopes WHERE thread_id=?').run(id)
      this.db.prepare('UPDATE thread_execution_heads SET dirty=0 WHERE thread_id=?').run(id)
      if (repaired.length) this.append(thread, repaired, events.length, false, () => owners)
      if (changed) this.db.prepare('UPDATE conversation_threads SET epoch=?,revision=revision+1 WHERE id=?').run(randomUUID(), id)
    })()
  }

  /** Only called on an isolated read transaction. Never use a renderer snapshot. */
  packProjection(id: string): PackedProjection {
    const { events, sequence } = this.replay(id)
    const head = this.verifiedHead(id)
    if (!head || head.seq !== sequence) throw Error('Timeline head mismatch')
    const data = pack(events)
    return { seq: sequence, head: head.digest, data, digest: hash(data) }
  }

  replay(id: string): { events: ThreadEvent[]; sequence: number } {
    const snapshots = this.db.prepare('SELECT seq,digest,data FROM thread_execution_snapshots WHERE thread_id=? ORDER BY seq DESC')
    let hadSnapshot = false
    let events: ThreadEvent[] = [], sequence = 0
    // Loading the preceding checkpoint is only necessary on fallback.
    for (const snapshot of snapshots.iterate(id) as Iterable<Row>) {
      hadSnapshot = true
      try {
        const value = unpack(snapshot)
        if (!Array.isArray(value) || !value.every(validThreadEvent)) continue
        events = value
        sequence = snapshot.seq
        break
      } catch { /* Try the previous verified base, then a contiguous journal. */ }
    }
    const tail = this.db.prepare('SELECT seq,digest,data FROM thread_execution_v3 WHERE thread_id=? AND seq>? ORDER BY seq')
    for (const row of tail.iterate(id, sequence) as Iterable<Row>) {
      const fact = unpack(row) as ExecutionFact
      if (fact.threadId !== id || fact.sequence !== row.seq || row.seq !== sequence + 1) throw Error('Timeline gap')
      applyExecutionFact(events, fact)
      sequence = row.seq
    }
    const head = this.verifiedHead(id)
    if ((head?.seq ?? 0) !== sequence || (head?.size ?? 0) !== events.length) throw Error('Incomplete timeline replay')
    if (!sequence && hadSnapshot) throw Error('No valid timeline checkpoint')
    return { events, sequence }
  }
}
