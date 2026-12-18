import Database from 'better-sqlite3'
import { channel } from 'node:diagnostics_channel'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { ThreadHistory } from '../../electron/main/services/conversation/thread-history'
import { ExecutionJournal } from '../../electron/main/services/conversation/execution-journal'
import { enableJournalLane, installProjection } from '../../electron/main/services/conversation/journal-compaction'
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

describe('execution journal v3', () => {
  it.runIf(process.env.OXE_JOURNAL_SMOKE === '1')('reopens a file compacted by the built read-only worker', async () => {
    const { db, history, snapshot } = fixture()
    const root = mkdtempSync(join(tmpdir(), 'oxe-worker-'))
    const path = join(root, 'fixture.db')
    const events = snapshot.events
    for (let i = 1; i < 4096; ++i) events.push({ type: 'message', role: 'assistant', id: String(i), text: 'ação 🚀'.repeat(96) })
    history.write(snapshot)
    await db.backup(path)
    const file = new Database(path)
    const close = enableJournalLane(file, join(process.cwd(), 'out/main/journal-worker.js'))
    const diagnostics = channel('oxespace.chat.compaction')
    let resolve!: (value: unknown) => void
    const done = new Promise<unknown>(r => { resolve = r })
    diagnostics.subscribe(resolve)
    try {
      const writer = new ThreadHistory(file)
      const from = events.length
      for (let i = 0; i < 512; i++) events.push({ type: 'message', role: 'assistant', id: 'tail' + i, text: 'tail' })
      const start = performance.now()
      writer.write(snapshot, { eventsFrom: from })
      const committed = performance.now()
      expect(file.prepare('SELECT MAX(seq) FROM thread_execution_snapshots').pluck().get()).toBe(4096)
      expect(await done).toBe('installed')
      console.info('journal-worker-ms', { write: committed - start, total: performance.now() - start })
      expect(file.prepare('SELECT MAX(seq) FROM thread_execution_snapshots').pluck().get()).toBe(4608)
      file.close()
      const recovered = new Database(path)
      try { expect(new ThreadHistory(recovered).replayExecution('thread').events).toEqual(events) }
      finally { recovered.close() }
    } finally {
      diagnostics.unsubscribe(resolve)
      close()
      if (file.open) file.close()
      rmSync(root, { recursive: true, force: true })
    }
  }, 30000)

  it('installs only verified worker projections and preserves intervening edits on crash or retry', () => {
    const { db, history, snapshot } = fixture()
    const append = (n: number) => {
      const from = snapshot.events.length
      for (let i = from; i < from + n; i++) snapshot.events.push({ type: 'message', role: 'assistant', id: 'm' + i, text: 'ação' })
      history.write(snapshot, { eventsFrom: from })
    }
    append(511)
    append(1)
    const result = new ExecutionJournal(db).packProjection('thread')
    append(1)
    expect(installProjection(db, 'thread', 512, { ...result, digest: 'bad' })).toBe(false)
    expect(installProjection(db, 'thread', 512, { ...result, head: 'bad' })).toBe(false)
    db.exec("CREATE TRIGGER fail_prune BEFORE DELETE ON thread_execution_v3 BEGIN SELECT RAISE(ABORT, 'disk full'); END")
    expect(() => installProjection(db, 'thread', 512, result)).toThrow('disk full')
    expect(new ThreadHistory(db).replayExecution('thread').events).toEqual(snapshot.events)
    db.exec('DROP TRIGGER fail_prune')
    expect(installProjection(db, 'thread', 512, result)).toBe(true)
    expect(installProjection(db, 'thread', 512, result)).toBe(false)
    expect(history.replayExecution('thread').events).toEqual(snapshot.events)
    const stale = new ExecutionJournal(db).packProjection('thread')
    snapshot.events.length = 2
    history.write(snapshot, { eventsFrom: 2 })
    expect(installProjection(db, 'thread', 513, stale)).toBe(false)
    expect(history.replayExecution('thread').events).toEqual(snapshot.events)
  })

  it('repairs a missing slot without duplicating a replay or changing the surviving message', () => {
    const { db, snapshot, history } = fixture()
    history.read('thread')
    snapshot.events.push({ type: 'message', role: 'assistant', id: 'answer', text: 'answer' })
    history.write(snapshot, { eventsFrom: 1 })
    history.write(snapshot)
    expect(history.replayExecution('thread')).toEqual({ events: snapshot.events, sequence: 2 })
    db.exec('DELETE FROM conversation_events WHERE seq=1')
    expect(new ThreadHistory(db).readWindow('thread').events).toEqual(snapshot.events)
    expect(history.replayExecution('thread').sequence).toBe(2)
    snapshot.events.pop()
    history.write(snapshot)
    expect(history.replayExecution('thread')).toEqual({ events: snapshot.events, sequence: 3 })
    db.exec('DELETE FROM conversation_threads')
    expect(history.replayExecution('thread')).toEqual({ events: [], sequence: 0 })
  })

  it('reopens a disk backup with the v3 cursor, redacted evidence and no revived grant', async () => {
    const { db, history, snapshot } = fixture()
    const dir = mkdtempSync(join(tmpdir(), 'oxe-v3-'))
    const path = join(dir, 'snapshot.db')
    try {
      snapshot.events.push({ type: 'request', id: 'r', request: { id: 'r', nativeId: 'n', nativeMethod: 'approve',
        generation: 1, createdAt: 10, kind: 'approval', state: 'pending', title: 'Allow?', detail: 'Authorization: test-sentinel' } })
      history.write(snapshot)
      expect(history.debugEvents('thread').rows.at(-1)?.execution?.sequence).toBe(2)
      db.exec('DELETE FROM conversation_events WHERE seq=1')
      await db.backup(path)
      const reopened = new Database(path)
      try {
        const next = new ThreadHistory(reopened)
        expect(JSON.stringify(next.replayExecution('thread'))).not.toContain('test-sentinel')
        expect(next.read('thread').events[1]).toMatchObject({ type: 'request', request: { state: 'expired' } })
        expect(next.replayExecution('thread').events[1]).toMatchObject({ request: { state: 'expired' } })
        expect(next.readWindow('thread').pendingRequests ?? []).toHaveLength(0)
      } finally { reopened.close() }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('rolls both projections back together on storage failure', () => {
    const { db, history, snapshot } = fixture()
    history.read('thread')
    db.exec("CREATE TRIGGER simulate_failure BEFORE INSERT ON thread_execution_v3 BEGIN SELECT RAISE(ABORT,'unavailable'); END")
    snapshot.events.push({ type: 'completed', status: 'failed' })
    expect(() => history.write(snapshot)).toThrow('unavailable')
    expect(history.read('thread').events).toHaveLength(1)
    expect(history.replayExecution('thread').sequence).toBe(1)
  })

  it('bootstraps the full legacy base once, then falls back from a damaged checkpoint', () => {
    const { db, history, snapshot } = fixture()
    history.read('thread')
    db.exec('DELETE FROM thread_execution_v3')
    history.read('thread')
    history.read('thread')
    expect(history.replayExecution('thread')).toEqual({ events: snapshot.events, sequence: 1 })
    for (let i = 0; i < 1024; ++i) {
      snapshot.events.push({ type: 'message', role: 'assistant', id: String(i), text: 'chunk' })
      if (i % 512 === 511) history.write(snapshot, { eventsFrom: i - 510 })
    }
    db.exec("UPDATE thread_execution_snapshots SET digest='' WHERE seq=1025")
    expect(history.replayExecution('thread')).toEqual({ events: snapshot.events, sequence: 1025 })
    db.exec("DELETE FROM thread_execution_v3 WHERE seq=900")
    expect(() => history.replayExecution('thread')).toThrow('Timeline gap')
  })

  it('never checkpoints speculative cached edits outside the committed tail', () => {
    const { history, snapshot } = fixture()
    for (let i = 1; i < 512; i++) snapshot.events.push({ type: 'message', role: 'assistant', text: 'accepted', id: String(i) })
    history.write(snapshot)
    snapshot.events[0] = { type: 'message', id: 'user', role: 'user', text: 'speculative' }
    for (let i = 512; i < 1024; i++) snapshot.events.push({ type: 'message', role: 'assistant', text: 'accepted', id: String(i) })
    history.write(snapshot, { eventsFrom: 512 })
    expect(history.replayExecution('thread').events).toEqual(history.read('thread').events)
  })

  it('does not resurrect appended slots discarded by a rewind', () => {
    const { history, snapshot } = fixture()
    for (let i = 1; i < 512; i++) snapshot.events.push({ type: 'message', role: 'assistant', text: 'stored', id: String(i) })
    history.write(snapshot)
    for (let i = 512; i < 515; i++) snapshot.events.push({ type: 'message', role: 'assistant', text: 'discard', id: String(i) })
    history.write(snapshot, { eventsFrom: 512 })
    snapshot.events.length = 511
    history.write(snapshot, { eventsFrom: 511 })
    expect(history.replayExecution('thread')).toEqual({ events: snapshot.events, sequence: 516 })
  })

  it('aborts the checkpoint transaction if the retained sequence is missing a fact', () => {
    const { db, history, snapshot } = fixture()
    for (let i = 1; i < 511; i++) snapshot.events.push({ type: 'message', role: 'assistant', text: 'stored', id: String(i) })
    history.write(snapshot)
    db.exec('DELETE FROM thread_execution_v3 WHERE seq=5')
    snapshot.events.push({ type: 'message', role: 'assistant', text: 'pending', id: 'next' })
    expect(() => history.write(snapshot, { eventsFrom: 511 })).toThrow()
    expect(db.prepare('SELECT seq FROM thread_execution_heads').get()).toEqual({ seq: 511 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM conversation_events').get()).toEqual({ n: 511 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM thread_execution_snapshots').get()).toEqual({ n: 0 })
  })

  it('replays the persisted 12k item timeline with a bounded window', () => {
    const { history, snapshot } = fixture()
    for (let i = 1; i < 12000; ++i) snapshot.events.push({ type: 'tool', name: 'Read', id: String(i), state: 'completed', detail: 'example.ts' })
    const start = performance.now()
    history.write(snapshot)
    const saved = performance.now()
    const result = history.replayExecution('thread')
    const end = performance.now()
    console.info('12k SQLite memory, write/replay ms', Math.round(saved-start), Math.round(end-saved))
    expect(result.events).toEqual(snapshot.events)
    expect(history.readWindow('thread').events).toHaveLength(250)
  }, 60000)
})

it.runIf(process.env.OXE_JOURNAL_BENCH === '1')('measures transaction, verified replay and window reads at checkpoint boundaries', () => {
  const { history, snapshot } = fixture()
  const at = 12000
  for (let i = 1; i < at; ++i) snapshot.events.push({ type: 'tool', name: 'Read', id: String(i), state: 'completed', detail: 'example.ts' })
  history.write(snapshot)
  const metrics: Record<string, number[]> = { append: [], checkpoint: [], replay: [], window: [] }
  for (let run = 0; run < 23; run++) {
    const offset = snapshot.events.length
    snapshot.events.push({ type: 'message', id: String(offset), role: 'assistant', text: 'warm' })
    const normal = performance.now()
    history.write(snapshot, { eventsFrom: offset })
    const done = performance.now()
    for (let i = 1; i < 511; i++) snapshot.events.push({ type: 'message', id: String(offset + i), role: 'assistant', text: 'São Cristóvão' })
    history.write(snapshot, { eventsFrom: offset + 1 })
    const slot = snapshot.events.length - 1
    snapshot.events[slot] = { type: 'message', id: String(slot), role: 'assistant', text: 'Aracaju 🚀' }
    const start = performance.now()
    history.write(snapshot, { eventsFrom: slot })
    const stored = performance.now()
    const events = history.replayExecution('thread').events
    const replayed = performance.now()
    const window = history.readWindow('thread')
    const loaded = performance.now()
    expect(events).toHaveLength(snapshot.events.length)
    expect(events.at(-1)).toEqual(snapshot.events[slot])
    expect(window.events).toHaveLength(250)
    expect(window.events.at(-1)).toEqual(snapshot.events[slot])
    if (run >= 3) {
      metrics.checkpoint.push(stored - start)
      metrics.replay.push(replayed - stored)
      metrics.window.push(loaded - replayed)
      metrics.append.push(done - normal)
    }
  }
  for (const [name, times] of Object.entries(metrics)) {
    const sorted = [...times].sort((a, b) => a - b)
    console.info('journal-v3-ms', name, 'p50', sorted[9].toFixed(3), 'p95', sorted[18].toFixed(3), 'max', sorted[19].toFixed(3), JSON.stringify(times))
  }
}, 90000)

it.runIf(process.env.OXE_JOURNAL_BENCH === '1')('measures a checkpoint after 512 revisions of one streaming slot', () => {
  const { history, snapshot } = fixture()
  const content = 'stream line 🚀\n'.repeat(2048)
  history.write(snapshot)
  const times: number[] = []
  for (let i = 2; i <= 2048; ++i) {
    snapshot.events[1] = { type: 'message', id: 'stream', role: 'assistant', text: content + i }
    const start = performance.now()
    history.write(snapshot, { eventsFrom: 1 })
    if (i % 512 === 0) {
      times.push(performance.now() - start)
      expect(history.replayExecution('thread').events).toEqual(snapshot.events)
    }
  }
  console.info('stream-checkpoint-ms', times)
}, 90000)
