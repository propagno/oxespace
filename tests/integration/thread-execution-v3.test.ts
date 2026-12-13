import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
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

describe('execution journal v3', () => {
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
