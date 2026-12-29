import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDatabaseWithMetadata } from '../electron/main/db'
import { AntigravityConversationAdapter } from '../electron/main/services/conversation/antigravity-conversation'
import { ClaudeConversationAdapter } from '../electron/main/services/conversation/claude-conversation'
import type { ConversationTransport } from '../electron/main/services/conversation/codex-conversation'
import { JsonLinesDecoder } from '../electron/main/services/conversation/json-lines'
import { reduceThreadEvent } from '../electron/main/services/conversation/kernel/event-reducer'
import { ThreadHistory } from '../electron/main/services/conversation/thread-history'
import type { ThreadEvent, ThreadSnapshot } from '../shared/types/thread'

describe('OxeChat Backend Performance Proofs (Waves 1-4)', () => {
  it('Proof 1: Claude streaming emits zero per-token activity events so ThreadDeltaStream batching stays intact', async () => {
    let onData: ((chunk: Buffer) => void) | undefined
    const transport: ConversationTransport = {
      write: (line: string) => {
        const msg = JSON.parse(line) as { type?: string; request_id?: string }
        if (msg.type === 'control_request' && msg.request_id) {
          queueMicrotask(() => onData?.(Buffer.from(`${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id } })}\n`)))
        }
      },
      onData: cb => { onData = cb },
      onClose: () => {},
      close: async () => {}
    }
    const events: ThreadEvent[] = []
    const adapter = new ClaudeConversationAdapter(() => transport)
    await adapter.start({ rootPath: '/repo', nativeSessionId: null, access: 'workspace-write' }, event => events.push(event))
    await adapter.send('Stream fast')

    onData?.(Buffer.from(`${JSON.stringify({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg-1' } } })}\n`))
    onData?.(Buffer.from(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } })}\n`))
    for (let i = 0; i < 100; i++) {
      onData?.(Buffer.from(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `tok${i} ` } } })}\n`))
    }

    const deltas = events.filter(e => e.type === 'delta')
    const activities = events.filter(e => e.type === 'activity' && e.phase === 'responding')
    expect(deltas).toHaveLength(100)
    // Only 1 responding activity (at content_block_start), never 100!
    expect(activities).toHaveLength(1)
    await adapter.dispose()
  })

  it('Proof 2: SQLite uses WAL + synchronous=NORMAL, listThreads avoids CAST index mismatch, and incremental writes stay fast', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-perf-db-'))
    const dbPath = join(dir, 'test.sqlite')
    const { db } = openDatabaseWithMetadata(dbPath)
    try {
      expect(String(db.pragma('journal_mode', { simple: true })).toLowerCase()).toBe('wal')
      // SQLite synchronous=NORMAL is 1
      expect(db.pragma('synchronous', { simple: true })).toBe(1)

      const history = new ThreadHistory(db)
      const events: ThreadEvent[] = [
        { type: 'message', id: 'u1', role: 'user', text: 'Benchmark write' },
        ...Array.from({ length: 150 }, (_, i): ThreadEvent => ({ type: 'tool', id: `t-${i}`, name: 'Read', state: 'completed', detail: `file-${i}.ts` })),
        { type: 'message', id: 'a1', role: 'assistant', text: 'Initial' }
      ]
      const snapshot: ThreadSnapshot = {
        thread: {
          id: 't-bench', workspaceId: 'ws', projectId: 'p1', rootPath: '/repo', provider: 'claude',
          title: 'Perf', pinned: false, status: 'running', nativeSessionId: null, createdAt: 1, updatedAt: 1
        },
        events,
        turns: [{ id: 'u1', sequence: 1, status: 'running', startedAt: 1, configuration: {} }]
      }
      db.prepare('INSERT INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('p1', 'id:p1', '/repo', 'repo', 1, 1)
      db.prepare("INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json, history_version) VALUES (?, ?, ?, ?, '[]', 1)")
        .run(snapshot.thread.id, snapshot.thread.workspaceId, snapshot.thread.projectId, JSON.stringify(snapshot.thread))
      history.write(snapshot)

      const t0 = performance.now()
      for (let i = 0; i < 40; i++) {
        const last = snapshot.events[snapshot.events.length - 1]
        if (last.type === 'message') last.text += ` chunk-${i}`
        history.persistFrom(snapshot, snapshot.events.length - 1)
      }
      const elapsedMs = performance.now() - t0
      expect(elapsedMs).toBeLessThan(1_000)

      const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT data_json,
        (SELECT json_extract(turn.data_json, '$.status') FROM conversation_turns turn
         WHERE turn.thread_id = conversation_threads.id
         ORDER BY json_extract(turn.data_json, '$.sequence') DESC LIMIT 1) AS last_turn_status
        FROM conversation_threads`).all() as Array<{ detail: string }>
      expect(plan.some(row => /conversation_turns_sequence/i.test(row.detail))).toBe(true)
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('Proof 3: JsonLinesDecoder decodes a 4 MiB chunked frame in linear O(N) time', () => {
    const received: unknown[] = []
    const decoder = new JsonLinesDecoder(v => received.push(v), 8 * 1024 * 1024)
    const payload = Buffer.from(`${JSON.stringify({ ok: true, data: 'x'.repeat(4 * 1024 * 1024) })}\n`)
    const chunkSize = 8 * 1024
    const t0 = performance.now()
    for (let offset = 0; offset < payload.length; offset += chunkSize) {
      decoder.push(payload.subarray(offset, offset + chunkSize))
    }
    const elapsedMs = performance.now() - t0
    expect(received).toHaveLength(1)
    expect(elapsedMs).toBeLessThan(500)
  })

  it('Proof 4: reduceThreadEvent backward tail search handles 500 deltas on a 1,000-event thread rapidly', () => {
    const events: ThreadEvent[] = [
      ...Array.from({ length: 1_000 }, (_, i): ThreadEvent => ({ type: 'tool', id: `t-${i}`, name: 'Read', state: 'completed', detail: `f${i}` })),
      { type: 'message', id: 'a-live', role: 'assistant', text: '' }
    ]
    const snapshot: ThreadSnapshot = {
      thread: { id: 't1', workspaceId: 'ws', projectId: 'p1', rootPath: '/repo', provider: 'claude', title: 'T', pinned: false, status: 'running', nativeSessionId: null, createdAt: 1, updatedAt: 1 },
      events,
      turns: [{ id: 'u1', sequence: 1, status: 'running', startedAt: 1, configuration: {} }]
    }
    const ctx = { now: () => 10, pendingRequestCount: () => 0, invalidated: [], needsVerifiedDiff: false, needsCheckpoint: false }
    const t0 = performance.now()
    for (let i = 0; i < 500; i++) {
      reduceThreadEvent(snapshot, { type: 'delta', id: 'a-live', text: 'a' }, ctx)
    }
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(150)
    const last = snapshot.events[snapshot.events.length - 1]
    expect(last.type === 'message' && last.text.length).toBe(500)
  })

  it('Proof 5: Antigravity connects in one event loop turn with exactly three ordered configuration RPCs', async () => {
    // Selecting a model can reset thought_level. Its response defines the allowed efforts.
    let onData: ((chunk: Buffer) => void) | undefined
    const trace: string[] = []
    const transport: ConversationTransport = {
      write: (line: string) => {
        const { id, method, params } = JSON.parse(line)
        if (id === undefined) return
        let result: unknown = {}
        let step = method
        if (method === 'initialize') result = { protocolVersion: 1 }
        if (method === 'session/new') {
          result = {
            sessionId: 's1', models: { availableModels: [] },
            modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'auto' }] }
          }
        }
        if (method === 'session/set_config_option') {
          step = params.configId + '=' + params.value
          result = { configOptions: [
            { id: params.configId, currentValue: params.value },
            ...(params.configId === 'model' ? [{ id: 'thought_level', options: [{ value: 'medium' }] }] : [])
          ] }
        }
        if (method === 'session/set_mode') step = 'mode=' + params.modeId
        trace.push(step)
        queueMicrotask(() => {
          trace.push('ack ' + step)
          onData?.(Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n'))
        })
      },
      onData: cb => { onData = cb },
      onClose: () => {},
      close: async () => {}
    }
    const adapter = new AntigravityConversationAdapter(() => transport)
    const nextTurn = setImmediate(() => trace.push('yield'))
    try {
      await adapter.start({ rootPath: '/repo', nativeSessionId: null, access: 'full-access', model: 'gemini-4-neon', reasoningEffort: 'medium' }, () => {})
      expect(trace).toEqual(['initialize', 'session/new', 'model=gemini-4-neon', 'thought_level=medium', 'mode=auto']
        .flatMap(step => [step, 'ack ' + step]))
    } finally {
      clearImmediate(nextTurn)
      await adapter.dispose()
    }
  })
})
