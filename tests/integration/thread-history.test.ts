import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyThreadDelta } from '../../src/store/threadDelta'
import * as rust from '../../electron/main/services/conversation/rust-chat'
import { openInMemoryDatabase, runMigrations, type AppDatabase } from '../../electron/main/db'
import { ThreadHistory } from '../../electron/main/services/conversation/thread-history'
import type { ThreadSnapshot } from '../../shared/types/thread'

const databases: AppDatabase[] = []
afterEach(() => { for (const db of databases.splice(0)) db.close() })
function fixture() {
  const db = openInMemoryDatabase(); databases.push(db)
  db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('ws', 'Repo', '/repo', '1x1', 'builtin-claude')").run()
  db.prepare("INSERT INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at) VALUES ('project', '/repo', '/repo', 'Repo', 1, 1)").run()
  const snapshot: ThreadSnapshot = { thread: { id: 'thread', workspaceId: 'ws', projectId: 'project', rootPath: '/repo', provider: 'codex', nativeSessionId: null, title: 'Legacy', pinned: false, status: 'idle', createdAt: 1, updatedAt: 1 }, events: [{ type: 'message', id: 'user', role: 'user', text: 'Keep this history' }] }
  db.prepare('INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json) VALUES (?, ?, ?, ?, ?)').run('thread', 'ws', 'project', JSON.stringify(snapshot.thread), JSON.stringify(snapshot.events))
  return { db, snapshot, history: new ThreadHistory(db) }
}
const patch = '--- a/file.ts\n+++ b/file.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n context\n'
describe('indexed Thread history', () => {
  it('shares the initial page counts without retaining a stale cursor or imported history', () => {
    const { history, snapshot, db } = fixture()
    snapshot.thread.nativeHistoryCursor = { before: 3, size: 8, identity: 'older' }
    history.write(snapshot)
    expect(history.readWindow('thread').page).toEqual({ before: 0, hasMore: true, total: 1, live: 1 })
    expect(history.page('thread')).toEqual({ events: snapshot.events, before: 0, hasMore: true, total: 1 })
    delete snapshot.thread.nativeHistoryCursor
    history.updateThreadMetadata(snapshot.thread)
    history.prependNative('thread', [{ type: 'message', id: 'older', role: 'assistant', text: 'Earlier' }])
    expect(history.readWindow('thread', 1, 1).page).toEqual({ before: 0, hasMore: true, total: 2, live: 1 })
    expect(history.readWindow('thread', 2, 1).page).toEqual({ hasMore: false, total: 2, live: 1 })
    db.prepare('DELETE FROM conversation_threads WHERE id = ?').run('thread')
    expect(() => history.readWindow('thread')).toThrow()
    expect(() => history.page('thread')).toThrow()
  })
  it('checks the journal on every visit and only restores a missing first fact from the seed on a full read', () => {
    const { history, snapshot, db } = fixture()
    history.write(snapshot)
    expect(history.readWindow('thread').events).toEqual(snapshot.events)
    db.exec("DELETE FROM thread_execution_v3 WHERE thread_id='thread'")
    expect(() => history.readWindow('thread')).toThrow('head mismatch')
    expect(history.read('thread').events).toEqual(snapshot.events)
    expect(history.readWindow('thread').events).toEqual(snapshot.events)
  })
  it('seeks by revision and returns only complete deltas in slot order, even with ties', () => {
    const { history, snapshot, db } = fixture()
    for (let i = 1; i <= 501; i++) snapshot.events.push({ type: 'message', id: 'm' + i, role: 'assistant', text: 'ação 🚀' })
    history.write(snapshot)
    const { epoch } = history.readWindow('thread').sync!
    // The newest revision edits an early slot. Several earlier edits share a revision.
    db.prepare("UPDATE conversation_threads SET revision=6 WHERE id='thread'").run()
    db.prepare(`UPDATE conversation_events SET rev=CASE
      WHEN seq=1 THEN 6 WHEN seq=2 THEN 3 WHEN seq=3 THEN 2 WHEN seq=0 THEN 1 ELSE 4 END
      WHERE thread_id='thread'`).run()
    for (const [revision, count] of [[6, 0], [5, 1], [3, 499], [2, 500], [1, 501]]) {
      const delta = history.readSince('thread', { epoch, revision })
      if (count > 500) {
        expect(delta).toEqual({ ok: false, reset: 'limit' })
        continue
      }
      const expected = db.prepare('SELECT seq FROM conversation_events WHERE thread_id=? AND rev>? ORDER BY seq')
        .pluck().all('thread', revision)
      expect(expected).toHaveLength(count)
      expect(delta.ok && delta.events.map(e => e.seq)).toEqual(expected)
    }
  })

  it('retains the complete file manifest across writes and reloads beyond 100 paths', () => {
    const f = fixture()
    const files = Array.from({ length: 101 }, (_, i) => ({ path: `src/${i}.ts`, kind: 'update' as const }))
    f.snapshot.events.push({ type: 'turn-diff', id: 'diff', turnId: 'turn', files },
      { type: 'tool', id: 'tool', name: 'Edit', detail: '', state: 'completed', files })
    f.history.write(f.snapshot)
    for (const snapshot of [f.snapshot, f.history.read('thread')]) {
      for (const event of snapshot.events.slice(-2)) expect(event).toMatchObject({ files })
    }
  })

  it('filters credentials before debug labels, search and payload rendering', () => {
    const f = fixture()
    f.snapshot.events.push({ type: 'tool', id: 'shell', name: 'Shell', state: 'completed',
      detail: 'password=synthetic-canary', output: 'Authorization: Bearer synthetic-canary' })
    f.history.write(f.snapshot)
    expect(JSON.stringify(f.history.readWindow('thread').events)).not.toContain('synthetic-canary')
    // Legacy rows must also be redacted on read, before matching the filter.
    f.db.prepare('UPDATE conversation_events SET data_json = ? WHERE thread_id = ? AND seq = 1')
      .run(JSON.stringify(f.snapshot.events[1]), 'thread')
    expect(JSON.stringify(f.history.debugEvents('thread'))).not.toContain('synthetic-canary')
    expect(f.history.debugEvents('thread', { filter: 'synthetic-canary' }).matched).toBe(0)
  })

  it('reads a conversation\'s metadata without its events, and leaves a pre-journal row to read()', () => {
    const f = fixture()
    // A legacy row has no journal yet: the metadata read declines so the caller migrates it first.
    expect(f.history.readThread('thread')).toBeUndefined()
    f.history.read('thread')
    expect(f.history.readThread('thread')).toMatchObject({ id: 'thread', provider: 'codex', rootPath: '/repo' })
    expect(() => f.history.readThread('missing')).toThrow('thread.notFound')
  })
  it('keeps actionable requests outside the renderer history window until resolved', () => {
    const f = fixture()
    f.snapshot.thread.status = 'approval'
    const request = { id: 'input', nativeId: 'input', nativeMethod: 'mcpServer/elicitation/request', kind: 'elicitation' as const, title: 'Memory confirmation', generation: 1, createdAt: 1, state: 'pending' as const }
    f.snapshot.events.push({ type: 'request', id: request.id, request }, ...Array.from({ length: 300 }, (_, index) => ({ type: 'tool' as const, id: `tool-${index}`, name: 'commandExecution', state: 'completed' as const, detail: 'check' })))
    f.history.write(f.snapshot)
    const window = f.history.readWindow('thread', 20)
    expect(window.events).toHaveLength(20)
    expect(window.events.some(event => event.type === 'request')).toBe(false)
    expect(window.pendingRequests).toEqual([request])
    const event = f.snapshot.events.find(event => event.type === 'request')!
    if (event.type === 'request') event.request.state = 'resolved'
    f.history.write(f.snapshot)
    expect(f.history.readWindow('thread', 20).pendingRequests).toEqual([])
  })
  it('lists pending requests across conversations waiting for approval, as titles only', () => {
    const f = fixture()
    const request = { id: 'run', nativeId: 'run', nativeMethod: 'item/commandExecution/requestApproval', kind: 'approval' as const, title: 'Run the tests', command: 'npm test', generation: 1, createdAt: 5, state: 'pending' as const }
    const resolved = { ...request, id: 'old', title: 'Earlier', state: 'resolved' as const }
    f.snapshot.events.push({ type: 'request', id: resolved.id, request: resolved }, { type: 'request', id: request.id, request })
    f.history.write(f.snapshot)
    // Not waiting: its pending event is not reported.
    expect(f.history.pendingRequestsAll()).toEqual([])
    f.snapshot.thread.status = 'approval'
    f.history.write(f.snapshot)
    expect(f.history.pendingRequestsAll()).toEqual([{ threadId: 'thread', workspaceId: 'ws', threadTitle: 'Legacy', requestId: 'run', kind: 'approval', title: 'Run the tests', createdAt: 5, generation: 1 }])
  })
  it('exports persisted earlier pages without changing the live journal and clears them explicitly on native replacement', () => {
    const f = fixture()
    f.history.read('thread')
    const older = { type: 'message', id: 'older', role: 'user', text: 'Earlier native history' } as const
    f.history.prependNative('thread', [older])
    f.history.prependNative('thread', [older])
    expect(f.history.readImported('thread').events).toEqual([older, ...f.snapshot.events])
    expect(f.history.read('thread').events).toEqual(f.snapshot.events)
    const reopened = new ThreadHistory(f.db)
    expect(reopened.page('thread').events).toEqual([older, ...f.snapshot.events])
    reopened.clearNativePages('thread')
    expect(reopened.readImported('thread').events).toEqual(f.snapshot.events)
  })
  it('imports legacy messages exactly once, without inventing execution times', () => {
    const f = fixture()
    expect(f.history.read('thread').events).toEqual(f.snapshot.events)
    expect(f.history.read('thread').turns).toEqual([])
    expect(f.db.prepare('SELECT events_json, history_version FROM conversation_threads').get()).toEqual({ events_json: '[]', history_version: 1 })
    expect(f.db.prepare('SELECT COUNT(*) AS count FROM conversation_events').get()).toEqual({ count: 1 })
  })
  it('keeps patches out of snapshots, isolates ownership and survives a new reader', () => {
    const f = fixture()
    f.snapshot.events.push({ type: 'tool', id: 'edit', name: 'fileChange', state: 'completed', detail: 'file.ts', files: [{ path: 'file.ts', source: 'native-patch', kind: 'update', state: 'completed', patch }] })
    f.history.write(f.snapshot)
    const snapshot = new ThreadHistory(f.db).read('thread'), tool = snapshot.events[1]
    expect(JSON.stringify(snapshot)).not.toContain('--- a/file.ts')
    expect(tool).toMatchObject({ files: [{ additions: 1, deletions: 1 }] })
    if (tool.type !== 'tool') throw Error('Missing tool')
    const artifactId = tool.files![0].artifactId!
    expect(f.history.artifact('thread', artifactId)).toMatchObject({ content: patch, truncated: false, bytes: Buffer.byteLength(patch) })
    expect(() => f.history.artifact('another-thread', artifactId)).toThrow('not available')
    f.history.write(snapshot)
    expect(f.db.prepare('SELECT COUNT(*) AS count FROM conversation_artifacts').get()).toEqual({ count: 1 })
    expect(f.db.prepare('SELECT turn_id FROM conversation_events WHERE seq = 1').get()).toEqual({ turn_id: 'user' })
  })
  it('marks oversized evidence partial and does not publish misleading totals', () => {
    const f = fixture()
    f.snapshot.events.push({ type: 'tool', id: 'large', name: 'fileChange', state: 'completed', detail: '', files: [{ path: 'large', source: 'native-patch', kind: 'update', state: 'completed', patch: patch + '+x\n'.repeat(190000) }] })
    f.history.write(f.snapshot)
    const tool = f.history.read('thread').events[1]
    if (tool.type !== 'tool') throw Error('Missing tool')
    expect(tool.files![0]).toMatchObject({ truncated: true })
    expect(tool.files![0].additions).toBeUndefined()
    expect(f.history.artifact('thread', tool.files![0].artifactId!).bytes).toBeLessThanOrEqual(512 * 1024 + 3)
  })
  it('replaces rewound history and cascades private evidence when the Thread is deleted', () => {
    const f = fixture()
    f.snapshot.events.push({ type: 'tool', id: 'edit', name: 'fileChange', state: 'completed', detail: '', files: [{ path: 'a', source: 'native-patch', kind: 'update', state: 'completed', patch }] })
    f.history.write(f.snapshot)
    f.snapshot.events = []
    f.history.write(f.snapshot)
    expect(f.history.read('thread').events).toEqual([])
    f.db.prepare("DELETE FROM conversation_threads WHERE id = 'thread'").run()
    expect(f.db.prepare('SELECT COUNT(*) AS count FROM conversation_artifacts').get()).toEqual({ count: 0 })
  })
  it('does not rewrite unchanged event rows when only a streamed answer changes', () => {
    const f = fixture()
    f.snapshot.events.push({ type: 'message', id: 'assistant', role: 'assistant', text: 'First' })
    f.history.write(f.snapshot)
    f.db.exec('CREATE TABLE updates (seq INTEGER); CREATE TRIGGER track_updates AFTER UPDATE ON conversation_events BEGIN INSERT INTO updates VALUES (NEW.seq); END;')
    f.snapshot.events[1] = { type: 'message', id: 'assistant', role: 'assistant', text: 'First second' }
    f.history.write(f.snapshot)
    expect(f.db.prepare('SELECT seq FROM updates').all()).toEqual([{ seq: 1 }])
  })
  it('updates Thread metadata without scanning or touching event and turn rows', () => {
    const f = fixture()
    f.snapshot.turns = [{ id: 'user', sequence: 1, startedAt: 1, status: 'completed', configuration: { access: 'read-only', networkAccess: false, approvalPolicy: 'on-request', mode: 'default', hooksEnabled: false } }]
    f.history.rewriteHistory(f.snapshot)
    f.db.exec(`
      CREATE TABLE history_touches (table_name TEXT);
      CREATE TRIGGER track_event_touch AFTER UPDATE ON conversation_events BEGIN INSERT INTO history_touches VALUES ('event'); END;
      CREATE TRIGGER track_turn_touch AFTER UPDATE ON conversation_turns BEGIN INSERT INTO history_touches VALUES ('turn'); END;
    `)
    f.snapshot.thread.title = 'Renamed without history rewrite'
    f.history.updateThreadMetadata(f.snapshot.thread)

    expect(f.history.read('thread')).toMatchObject({ thread: { title: 'Renamed without history rewrite' }, events: f.snapshot.events, turns: f.snapshot.turns })
    expect(f.db.prepare('SELECT * FROM history_touches').all()).toEqual([])
  })
  it('persists stable v2 envelopes and updates only the declared event tail', () => {
    const f = fixture()
    f.snapshot.events.push(
      { type: 'message', id: 'assistant', role: 'assistant', text: 'First' },
      { type: 'tool', id: 'tool', name: 'read', state: 'running', detail: 'file.ts' }
    )
    f.history.write(f.snapshot)
    const before = f.db.prepare('SELECT seq, event_id, generation, schema_version FROM conversation_event_envelopes ORDER BY seq').all()
    f.db.exec('CREATE TABLE envelope_updates (seq INTEGER); CREATE TRIGGER track_envelope_updates AFTER UPDATE ON conversation_event_envelopes BEGIN INSERT INTO envelope_updates VALUES (NEW.seq); END;')
    f.snapshot.events[2] = { type: 'tool', id: 'tool', name: 'read', state: 'completed', detail: 'file.ts' }
    f.history.write(f.snapshot, { eventsFrom: 2, operationId: 'operation' })
    expect(f.db.prepare('SELECT seq FROM envelope_updates').all()).toEqual([{ seq: 2 }])
    expect(f.db.prepare('SELECT seq, event_id, generation, schema_version FROM conversation_event_envelopes ORDER BY seq').all()).toEqual(before)
    expect(f.db.prepare('SELECT operation_id FROM conversation_event_envelopes WHERE seq = 2').get()).toEqual({ operation_id: 'operation' })
  })
  it('keeps operation transitions monotonic and preserves unknown recovery state', () => {
    const f = fixture()
    const operation = f.history.beginOperation({ id: 'op', threadId: 'thread', turnId: 'user', generation: 3, kind: 'turn' })
    expect(operation.state).toBe('created')
    expect(f.history.transitionOperation('thread', 'op', 'running')?.state).toBe('running')
    expect(f.history.transitionOperation('thread', 'op', 'sent')?.state).toBe('running')
    expect(f.history.settleOpenOperations('thread', 'unknown', 'restart')).toBe(1)
    expect(f.history.transitionOperation('thread', 'op', 'completed')?.state).toBe('unknown')
    expect(f.history.operations('thread')).toEqual([expect.objectContaining({ id: 'op', turnId: 'user', generation: 3, kind: 'turn', state: 'unknown', error: 'restart' })])
  })
  it('returns a bounded latest window and stable cursors for long conversations', () => {
    const f = fixture()
    f.snapshot.events = Array.from({ length: 1000 }, (_, index) => ({ type: 'message' as const, id: `m${index}`, role: index % 2 ? 'assistant' as const : 'user' as const, text: `Message ${index}` }))
    f.history.write(f.snapshot)
    const initial = f.history.readWindow('thread', 200)
    expect(initial.events).toHaveLength(200)
    expect(initial.events[0]).toMatchObject({ id: 'm800' })
    expect(initial.page).toEqual({ before: 800, hasMore: true, total: 1000, live: 1000 })
    const previous = f.history.page('thread', initial.page!.before, 200)
    expect(previous.events[0]).toMatchObject({ id: 'm600' })
    expect(previous.before).toBe(600)
  })
  it('budgets earlier pages in UTF-8 bytes without skipping a single oversized message', () => {
    const f = fixture()
    const texts = ['first', 'x'.repeat(600 * 1024), '🌊'.repeat(70000), 'ç'.repeat(140000), 'last']
    f.snapshot.events = texts.map((text, i) => ({ type: 'message', id: 'msg-' + i, role: 'user', text }))
    f.history.write(f.snapshot)
    const latest = f.history.page('thread', 5, 50)
    expect(latest.events).toEqual(f.snapshot.events.slice(3))
    expect(latest.before).toBe(3)
    const middle = f.history.page('thread', latest.before, 50)
    expect(middle.events).toEqual(f.snapshot.events.slice(2, 3))
    const large = f.history.page('thread', middle.before, 50)
    expect(large.events).toEqual(f.snapshot.events.slice(1, 2))
    const first = f.history.page('thread', large.before, 50)
    expect(first.hasMore).toBe(false)
    expect([...first.events, ...large.events, ...middle.events, ...latest.events]).toEqual(f.snapshot.events)
  })
  it('refuses to persist a paginated renderer projection over complete history', () => {
    const f = fixture()
    f.snapshot.events = Array.from({ length: 12 }, (_, index) => ({ type: 'message' as const, id: `m${index}`, role: 'user' as const, text: `Message ${index}` }))
    f.history.write(f.snapshot)
    const projection = f.history.readWindow('thread', 5)
    expect(() => f.history.write(projection)).toThrow('paginated Thread projection')
    expect(f.history.read('thread').events).toHaveLength(12)
    expect(f.history.read('thread').events[0]).toMatchObject({ id: 'm0' })
  })
  it('keeps more than 10,000 and 2 MiB of history writable while renderer reads stay bounded', () => {
    const f = fixture()
    const body = 'x'.repeat(240)
    f.snapshot.events = Array.from({ length: 10020 }, (_, index) => ({ type: 'message' as const, id: `long-${index}`, role: index % 2 ? 'assistant' as const : 'user' as const, text: `${index}:${body}` }))
    f.history.write(f.snapshot)
    const window = f.history.readWindow('thread', 250)
    expect(window.events).toHaveLength(250)
    expect(window.page).toMatchObject({ hasMore: true, total: 10020 })
    const complete = f.history.read('thread')
    complete.events.push({ type: 'message', id: 'long-next', role: 'user', text: 'Continue after a long conversation' })
    f.history.write(complete)
    expect(f.history.page('thread', undefined, 1)).toMatchObject({ total: 10021, events: [{ id: 'long-next' }] })
    expect(f.history.page('thread', 1, 1).events).toMatchObject([{ id: 'long-0' }])
  })
  it.each(['sent', 'acknowledged', 'running'] as const)('keeps delivery separate from failure after %s', state => {
    const f = fixture()
    const op = f.history.beginOperation({ threadId: 'thread', turnId: 't', generation: 1, kind: 'turn' })
    f.snapshot.turns = [{ id: 't', operationId: op.id, sequence: 1, status: 'failed', configuration: {} }]
    f.snapshot.events = [{ type: 'message', id: 't', role: 'user', text: 'First' }, { type: 'completed', status: 'failed' }]
    f.history.transitionOperation('thread', op.id, state)
    f.history.transitionOperation('thread', op.id, 'failed', 'Synthetic failure', f.snapshot.turns[0])
    f.history.write(f.snapshot)
    const restored = f.history.readWindow('thread', 1)
    expect(restored.deliveries?.t.state).toBe(state === 'sent' ? 'rejected' : 'delivered')
    expect(restored.turns?.[0].status).toBe('failed')
    expect(f.history.operations('thread').find(value => value.id === op.id)?.state).toBe('failed')
  })

  it('projects delivery state for sent turns and queued inputs', () => {
    const f = fixture()
    const sent = f.history.beginOperation({ threadId: 'thread', turnId: 'turn-1', generation: 1, kind: 'turn' })
    const lost = f.history.beginOperation({ threadId: 'thread', turnId: 'turn-2', generation: 1, kind: 'turn' })
    const queued = f.history.beginOperation({ threadId: 'thread', generation: 1, kind: 'queue' })
    f.snapshot.turns = [
      { id: 'turn-1', operationId: sent.id, sequence: 1, status: 'completed', configuration: {} },
      { id: 'turn-2', operationId: lost.id, sequence: 2, status: 'failed', configuration: {} }
    ]
    f.snapshot.events = [
      { type: 'message', id: 'turn-1', role: 'user', text: 'First' },
      { type: 'message', id: 'turn-2', role: 'user', text: 'Second' }
    ]
    f.snapshot.thread.queue = [{ id: 'queued-1', operationId: queued.id, text: 'Later', createdAt: 1, state: 'queued' }]
    f.history.write(f.snapshot)
    f.history.transitionOperation('thread', sent.id, 'acknowledged')
    f.history.transitionOperation('thread', lost.id, 'unknown', 'The app closed before the provider answered.')
    f.history.updateThreadMetadata(f.snapshot.thread)
    const window = f.history.readWindow('thread', 50)
    expect(window.deliveries).toMatchObject({
      'turn-1': { state: 'delivered' },
      'turn-2': { state: 'unconfirmed', error: 'The app closed before the provider answered.' },
      'queued-1': { state: 'sending' }
    })
  })
})

describe('thread history incremental reads', () => {
  const user = (id: string, text = id): ThreadSnapshot['events'][number] => ({ type: 'message', id, role: 'user', text })

  it('upgrades an existing v122 row, tracks edits after reopening and resets a same-length replacement', () => {
    const { db, snapshot, history } = fixture()
    const turn = { id: 'user', sequence: 1, status: 'completed' as const, configuration: {} }
    history.write({ ...snapshot, turns: [turn] })
    db.exec('DROP INDEX conversation_turns_revision; ALTER TABLE conversation_turns DROP COLUMN rev; PRAGMA user_version=122')
    runMigrations(db)
    runMigrations(db)
    const reopened = new ThreadHistory(db)
    const held = reopened.readWindow('thread')
    expect(held.turns).toEqual([turn])
    const cursor = { ...held.sync!, turnPatches: true as const }
    expect(reopened.readSince('thread', cursor)).toMatchObject({ ok: true, turns: [] })
    const edited = { ...turn, status: 'interrupted' as const }
    reopened.write({ ...snapshot, turns: [edited] })
    expect(reopened.readSince('thread', cursor)).toMatchObject({ ok: true, turns: [edited] })
    reopened.write({ ...snapshot, events: [user('other')], turns: [{ ...turn, id: 'other' }] })
    expect(reopened.readSince('thread', cursor)).toEqual({ ok: false, reset: 'epoch' })
    expect(reopened.readWindow('thread').turns?.map(t => t.id)).toEqual(['other'])
  })

  it('refuses partial turn patches beyond the response limit even when event slots are unchanged', () => {
    const { snapshot, history } = fixture()
    const turns = Array.from({ length: 501 }, (_, i) => ({ id: 'u' + i, sequence: i + 1, status: 'completed' as const, configuration: {} }))
    const events = turns.map(t => user(t.id))
    history.write({ ...snapshot, events, turns })
    const cursor = history.readWindow('thread').sync!
    history.write({ ...snapshot, events, turns: turns.map(t => ({ ...t, completedAt: 1 })) }, { eventsFrom: events.length, turnsFrom: 0 })
    expect(history.readSince('thread', { ...cursor, turnPatches: true })).toEqual({ ok: false, reset: 'limit' })
    const legacy = history.readSince('thread', cursor)
    expect(legacy.ok && legacy.turns).toHaveLength(501)
  })

  it('projects only active IDs and titles in catalog order for close decisions', () => {
    const { history, db, snapshot } = fixture()
    expect(history.runningForClose()).toEqual([])
    const insert = db.prepare(`INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json)
      VALUES (?, 'ws', 'project', ?, '[]')`)
    for (const [id, status, pinned, updatedAt] of [
      ['a', 'running', false, 4], ['b', 'approval', true, 2],
      ['c', 'interrupted', true, 8], ['d', 'approval', false, 4]
    ] as const) {
      insert.run(id, JSON.stringify({ ...snapshot.thread, id, title: id === 'a' ? 'New conversation' : id, status, pinned, updatedAt }))
    }
    expect(history.runningForClose()).toEqual([
      { id: 'b', title: 'b' }, { id: 'a', title: '' }, { id: 'd', title: 'd' }
    ])
    expect(history.runningForClose()).toEqual(history.listThreads()
      .filter(t => t.status === 'running' || t.status === 'approval').map(({ id, title }) => ({ id, title })))
    db.prepare("UPDATE conversation_threads SET data_json = json_set(data_json, '$.status', 'idle')").run()
    expect(history.runningForClose()).toEqual([])
  })

  it.runIf(process.env.OXE_QUIT_CATALOG_BENCH === '1')('compares full and projected close reads on 6000 conversations', () => {
    const { history, db, snapshot } = fixture()
    const insert = db.prepare(`INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json)
      VALUES (?, 'ws', 'project', ?, '[]')`)
    db.transaction(() => {
      for (let n = 1; n < 6000; n++) {
        const id = 't' + n
        insert.run(id, JSON.stringify({ ...snapshot.thread, id, updatedAt: n,
          status: n === 1 ? 'running' : n === 2 ? 'approval' : 'idle' }))
      }
    })()
    function measure(compact: boolean) {
      const start = performance.now()
      const rows = compact ? history.runningForClose() : history.listThreads()
      const ms = performance.now() - start
      const bytes = Buffer.byteLength(JSON.stringify(rows))
      return { ms, bytes }
    }
    for (let pair = 0; pair <= 12; pair++) {
      const a = measure(pair % 2 === 0)
      const b = measure(pair % 2 !== 0)
      const [full, compact] = pair % 2 === 0 ? [b, a] : [a, b]
      expect(history.runningForClose()).toEqual([{ id: 't2', title: 'Legacy' }, { id: 't1', title: 'Legacy' }])
      if (pair) console.log('[quit-catalog]', JSON.stringify({ pair, full, compact }))
    }
  }, 60000)

  it('filters the catalog by id without reading conversation windows', () => {
    const { history } = fixture()
    expect(history.listThreads(['missing', 'thread', 'thread'])).toEqual(history.listThreads())
    expect(history.listThreads([])).toEqual([])
    expect(history.listThreads(['missing'])).toEqual([])
  })

  it('negotiates only large windows and includes the journal owner and explicit tool references', () => {
    const { history, snapshot } = fixture()
    const turns = Array.from({ length: 510 }, (_, i) => ({
      id: 'u' + i, sequence: i * 3 + 1, status: 'completed' as const, configuration: {}, operationId: 'op' + i
    }))
    const events = turns.map(turn => user(turn.id))
    history.write({ ...snapshot, turns: turns.slice(0, 50), events: events.slice(0, 50) })
    expect(history.readWindow('thread', 10, 1)).toEqual(history.readWindow('thread', 10))
    events.push({ type: 'tool', id: 'tool', name: 'test', state: 'completed', detail: '', turnId: 'u1' })
    history.write({ ...snapshot, turns, events })
    const full = history.readWindow('thread', 1)
    const compact = history.readWindow('thread', 1, 1)
    expect(full.turns).toEqual(turns)
    expect(compact.turnWindow).toBe(1)
    expect(compact.turns).toEqual([turns[1], ...turns.slice(-250)])
    expect(compact.events).toEqual(full.events)
    expect(compact.deliveries).toEqual(full.deliveries)
    expect(compact.sync).toEqual(full.sync)
    expect(history.page('thread', 20, 5)).not.toHaveProperty('turns')
    expect(history.page('thread', 20, 5, 1)).toMatchObject({ turns: turns.slice(15, 20), epoch: compact.sync!.epoch })
    const first = history.readWindow('thread', 1, 1)
    const edited = turns.map((turn, i) => i === 1 ? { ...turn, editedInto: 'u500' } : turn)
    history.write({ ...snapshot, turns: edited, events }, { eventsFrom: events.length, turnsFrom: 1 })
    const delta = history.readSince('thread', { ...first.sync!, turnPatches: true })
    if (!delta.ok) throw Error(delta.reset)
    const updated = applyThreadDelta(first, delta)!
    expect(updated.turns).toEqual([edited[1], ...edited.slice(-250)])
    expect(updated.turns!.at(-1)).toBe(first.turns!.at(-1))
    for (const turn of [{ ...edited[1], sequence: 7777 }, { ...edited[1], id: 'renamed' }]) {
      expect(applyThreadDelta(first, { ...delta, turns: [turn] })).toBeNull()
    }
    expect(applyThreadDelta(first, { ...delta, turns: [edited[1], edited[1]] })).toBeNull()
    expect(applyThreadDelta(first, { ...delta, epoch: 'other' })).toBeNull()
    history.write({ ...snapshot, turns: turns.slice(0, 1), events: [user('u0')] })
    expect(history.readSince('thread', { ...updated.sync!, turnPatches: true })).toEqual({ ok: false, reset: 'epoch' })
  })

  it('retains the prompt of a page starting mid-turn even without explicit turn IDs', () => {
    const { history, snapshot } = fixture()
    const turns = Array.from({ length: 300 }, (_, i) => ({
      id: 'u' + i, sequence: i + 1, status: 'completed' as const, configuration: {}
    }))
    const events = turns.map(turn => user(turn.id))
    events.splice(2, 0, { type: 'message', role: 'assistant', id: 'a', text: 'hello' })
    history.write({ ...snapshot, turns, events })
    expect(history.page('thread', 3, 1, 1)).toMatchObject({ turns: [turns[1]], events: [events[2]] })
  })

  it('merges old edits and appends across revisions and reopens without replacing unchanged turns', () => {
    const { history, snapshot, db } = fixture()
    const turns = Array.from({ length: 300 }, (_, i) => ({
      id: 'u' + i, sequence: i + 1, status: 'completed' as const, configuration: {}, operationId: 'op' + i
    }))
    const events = turns.map(turn => user(turn.id))
    history.write({ ...snapshot, turns, events })
    const held = history.readWindow('thread')
    const cursor = { ...held.sync!, turnPatches: true as const }
    expect(history.readSince('thread', cursor)).toMatchObject({ ok: true, turns: [] })
    const edited = turns.map((turn, i) => i === 1 ? { ...turn, editedInto: 'u300' } : turn)
    history.write({ ...snapshot, turns: edited, events }, { eventsFrom: events.length, turnsFrom: 1 })
    edited.push({ ...turns[0], sequence: 301, id: 'u300', operationId: 'new' })
    history.write({ ...snapshot, turns: edited, events: [...events, user('u300')] }, { eventsFrom: events.length })
    const reopened = new ThreadHistory(db)
    const delta = reopened.readSince('thread', cursor)
    if (!delta.ok) throw Error(delta.reset)
    expect(delta.turns.map(turn => turn.sequence)).toEqual([2, 301])
    const next = applyThreadDelta(held, delta)!
    expect(next.turns?.[100]).toBe(held.turns?.[100])
    const full = reopened.readWindow('thread')
    expect(next.turns).toEqual(full.turns)
    expect(next.deliveries).toEqual(full.deliveries)
    expect(next.events.slice(-full.events.length)).toEqual(full.events)
    expect(reopened.readSince('thread', held.sync!)).toMatchObject({ ok: true, turns: full.turns })
    expect(applyThreadDelta(next, delta)).toBeNull()
    const sparse = { ...held, turns: [held.turns![2]] }
    expect(applyThreadDelta(sparse, { ...delta, turns: [delta.turns[0]] })).toBeNull()
    expect(applyThreadDelta(held, { ...delta, turns: [{ ...delta.turns[0], id: 'other' }] })).toBeNull()
    expect(applyThreadDelta(held, { ...delta, turns: [{ ...delta.turns[0], sequence: 399 }] })).toBeNull()
    history.write({ ...snapshot, events: [user('only')] })
    expect(history.readSince('thread', cursor)).toEqual({ ok: false, reset: 'epoch' })
  })

  it('returns only the rows written after the cursor, then resets after a truncation', () => {
    const f = fixture(), thread = f.snapshot.thread
    f.history.write({ thread, events: [user('a'), user('b')], turns: [] })
    const window = f.history.readWindow('thread')
    const cursor = window.sync!
    expect(cursor.revision).toBeGreaterThan(0)
    expect(window.page?.live).toBe(2)
    f.history.write({ thread, events: [user('a'), user('b'), user('c')], turns: [] }, { eventsFrom: 2 })
    expect(f.history.readSince('thread', cursor)).toMatchObject({ ok: true, live: 3, events: [{ seq: 2, event: { id: 'c' } }] })
    f.history.write({ thread, events: [user('a')], turns: [] })
    expect(f.history.readSince('thread', cursor)).toEqual({ ok: false, reset: 'epoch' })
  })

  it('reports an edited row, an unchanged cursor and a foreign epoch', () => {
    const f = fixture(), thread = f.snapshot.thread
    f.history.write({ thread, events: [user('a')], turns: [] })
    const cursor = f.history.readWindow('thread').sync!
    expect(f.history.readSince('thread', cursor)).toMatchObject({ ok: true, events: [] })
    f.history.write({ thread, events: [user('a', 'edited')], turns: [] }, { eventsFrom: 0 })
    expect(f.history.readSince('thread', cursor)).toMatchObject({ ok: true, events: [{ seq: 0, event: { text: 'edited' } }] })
    expect(f.history.readSince('thread', { epoch: 'other', revision: 0 })).toEqual({ ok: false, reset: 'epoch' })
  })
})

describe('Thread debug events', () => {
  it('preserves the same page and count with native candidates, bad responses or offline transport', async () => {
    const f = fixture()
    for (let i = 0; i < 300; i++) f.snapshot.events.push({ type: 'message', role: 'assistant', id: 'm' + i, text: i % 5 ? 'ordinary' : 'found' })
    f.history.write(f.snapshot)
    const options = { filter: 'found, !unused, before:2099', limit: 3, before: 290 }
    const expected = f.history.debugEvents('thread', options)
    expect(expected.hasMore).toBe(true)
    const enable = vi.spyOn(rust, 'rustChatEnabled').mockReturnValue(true)
    const transport = vi.spyOn(rust, 'rustChat').mockImplementation(async (_op, input) => {
      const { rows } = input as { rows: string[] }
      return { version: 1, candidates: rows.flatMap((row, i) => row.includes('found') ? [i] : []) }
    })
    try {
      expect(await f.history.searchDebugEvents('thread', options)).toEqual(expected)
      expect(transport).toHaveBeenCalledWith('history', expect.objectContaining({ include: ['found'], exclude: ['unused'] }))
      for (const result of [undefined, { version: 1, candidates: [5, 5] }, { version: 1, candidates: [999] }, { version: 2, candidates: [] }]) {
        transport.mockResolvedValueOnce(result)
        expect(await f.history.searchDebugEvents('thread', options)).toEqual(expected)
      }
      transport.mockClear()
      await f.history.searchDebugEvents('thread', { filter: 'before:2020' })
      await f.history.searchDebugEvents('thread', { filter: 'found', before: 20 })
      enable.mockReturnValue(false)
      expect(await f.history.searchDebugEvents('thread', options)).toEqual(expected)
      expect(transport).not.toHaveBeenCalled()
    } finally {
      enable.mockRestore()
      transport.mockRestore()
    }
  })

  function withTimeline() {
    const f = fixture()
    f.snapshot.events.push(
      { type: 'message', id: 'u1', role: 'user', text: 'Run the tests' },
      { type: 'tool', id: 't1', name: 'Bash', state: 'completed', detail: 'npm test', output: 'ok 12 passed', exitCode: 0, startedAt: 1000, completedAt: 1450 },
      { type: 'tool', id: 't2', name: 'Bash', state: 'failed', detail: 'npm run lint', output: 'error: unused variable', exitCode: 1, startedAt: 2000, completedAt: 2100 },
      { type: 'completed', status: 'completed' }
    )
    f.history.write(f.snapshot)
    return f
  }

  it('lists events with their envelopes, oldest first, with timing and exit codes', () => {
    const page = withTimeline().history.debugEvents('thread')
    expect(page.rows.map(row => row.type)).toEqual(expect.arrayContaining(['message', 'tool', 'completed']))
    expect(page.rows.map(row => row.seq)).toEqual([...page.rows.map(row => row.seq)].sort((a, b) => a - b))
    const tool = page.rows.find(row => row.label.startsWith('Bash npm test'))!
    expect(tool).toMatchObject({ type: 'tool', state: 'completed', durationMs: 450, exitCode: 0 })
    expect(tool.eventId).toBeTruthy()
    expect(JSON.parse(tool.payload)).toMatchObject({ output: 'ok 12 passed' })
    expect(page).toMatchObject({ hasMore: false, scanLimited: false })
  })

  it('filters by text across output, with exclusions', () => {
    const f = withTimeline()
    expect(f.history.debugEvents('thread', { filter: 'unused variable' }).rows.map(row => row.label)).toEqual(['Bash npm run lint'])
    expect(f.history.debugEvents('thread', { filter: 'tool, !lint' }).rows.map(row => row.label)).toEqual(['Bash npm test'])
    expect(f.history.debugEvents('thread', { filter: 'failed' }).rows).toHaveLength(1)
    expect(f.history.debugEvents('thread', { filter: 'nothing like this' }).rows).toEqual([])
  })

  it('pages older rows in with a sequence cursor', () => {
    const f = withTimeline()
    const newest = f.history.debugEvents('thread', { limit: 2 })
    expect(newest).toMatchObject({ hasMore: true })
    expect(newest.rows).toHaveLength(2)
    const older = f.history.debugEvents('thread', { before: newest.rows[0].seq, limit: 50 })
    expect(older.rows.every(row => row.seq < newest.rows[0].seq)).toBe(true)
    expect(older.rows.length + newest.rows.length).toBe(f.history.debugEvents('thread').rows.length)
  })

  it('clips a very large payload instead of sending it whole', () => {
    const f = fixture()
    f.snapshot.events.push({ type: 'tool', id: 'big', name: 'Bash', state: 'completed', detail: 'cat big.log', output: 'x'.repeat(60000) })
    f.history.write(f.snapshot)
    const row = f.history.debugEvents('thread').rows.find(item => item.label.startsWith('Bash cat'))!
    expect(row.payloadTruncated).toBe(true)
    expect(row.payload.length).toBeLessThanOrEqual(20000)
  })

  it('does not read another conversation', () => {
    const f = withTimeline()
    expect(f.history.debugEvents('someone-else').rows).toEqual([])
  })
})
