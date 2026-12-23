import { afterEach, describe, expect, it } from 'vitest'
import { openInMemoryDatabase, runMigrations, type AppDatabase } from '../../electron/main/db'
import { ThreadHistory } from '../../electron/main/services/conversation/thread-history'
import type { ThreadSnapshot } from '../../shared/types/thread'

let db: AppDatabase
afterEach(() => { db.close() })

function fixture() {
  db = openInMemoryDatabase()
  db.exec(`INSERT INTO workspaces (id,name,root_path,layout,default_shell_profile_id) VALUES ('ws','Repo','/repo','1x1','builtin-claude');
    INSERT INTO thread_projects (id,identity,root_path,display_name,created_at,updated_at) VALUES ('project','/repo','/repo','Repo',1,1)`)
  const snapshot: ThreadSnapshot = {
    thread: { id: 't', workspaceId: 'ws', projectId: 'project', rootPath: '/repo', provider: 'codex', nativeSessionId: null,
      title: 'Journal', pinned: false, status: 'idle', createdAt: 1, updatedAt: 1 },
    events: [{ type: 'message', id: 'u', role: 'user', text: 'Test' }]
  }
  db.prepare("INSERT INTO conversation_threads(id,workspace_id,thread_project_id,data_json,events_json) VALUES ('t','ws','project',?,'[]')")
    .run(JSON.stringify(snapshot.thread))
  const history = new ThreadHistory(db)
  const tool = { type: 'tool', name: 'Read', id: 'tool', state: 'running', detail: 'example' } as const
  snapshot.events.push(tool)
  history.write(snapshot, { operationId: 'op' })
  snapshot.events[1] = { ...tool, state: 'completed' }
  history.write(snapshot, { eventsFrom: 1 })
  return { history, snapshot }
}

const regress = "UPDATE conversation_events SET data_json=json_set(data_json,'$.state','running') WHERE seq=1"

describe('execution journal integrity', () => {
  it('rejects loss of the last update before replay, repair or reuse of its sequence', () => {
    const { history, snapshot } = fixture()
    db.exec('DELETE FROM thread_execution_v3 WHERE seq=3; DELETE FROM conversation_events WHERE seq=1')
    expect(() => history.replayExecution('t')).toThrow('head mismatch')
    expect(() => new ThreadHistory(db).read('t')).toThrow('head mismatch')
    expect(() => history.write(snapshot)).toThrow('head mismatch')
    expect(db.prepare('SELECT seq FROM conversation_events WHERE seq=1').get()).toBeUndefined()
  })

  it('rejects an altered tail even if its local checksum is replaced', () => {
    const { history } = fixture()
    db.exec('UPDATE thread_execution_v3 SET (digest,data)=(SELECT digest,data FROM thread_execution_v3 WHERE seq=2) WHERE seq=3')
    expect(() => history.readWindow('t')).toThrow('head mismatch')
  })

  it.each(['read', 'readWindow'] as const)('%s repairs same-size drift without rewriting a live grant', method => {
    const { history, snapshot } = fixture()
    snapshot.thread.status = 'approval'
    snapshot.events.push({ type: 'request', id: 'r', request: { id: 'r', nativeId: 'n', nativeMethod: 'approve',
      generation: 1, createdAt: 10, kind: 'approval', state: 'pending', title: 'Allow?', schema: { private: true },
      requestedPermissions: { network: true } } })
    history.write(snapshot)
    const cursor = history.readWindow('t').sync!
    db.exec(regress)
    expect(new ThreadHistory(db)[method]('t').events).toEqual(snapshot.events)
    expect(history.readSince('t', cursor)).toEqual({ ok: false, reset: 'epoch' })
    expect(history.replayExecution('t').sequence).toBe(4)
    expect(history.readWindow('t').pendingRequests).toHaveLength(1)
  })

  it('keeps the prior head when SQLite aborts the cursor update', () => {
    const { history, snapshot } = fixture()
    db.exec(`CREATE TRIGGER reject_head BEFORE UPDATE OF seq ON thread_execution_heads
      BEGIN SELECT RAISE(ABORT,'cursor unavailable'); END`)
    snapshot.events.push({ type: 'completed', status: 'failed' })
    expect(() => history.write(snapshot)).toThrow('cursor unavailable')
    expect(history.replayExecution('t')).toEqual({ sequence: 3, events: snapshot.events.slice(0, 2) })
    expect(history.read('t').events).toEqual(snapshot.events.slice(0, 2))
  })

  it('restores the original inspector envelope after the source facts have been compacted', () => {
    const { history, snapshot } = fixture()
    const before = history.debugEvents('t').rows[1]
    expect(before.createdAt).toBeGreaterThan(0)
    expect(before.operationId).toBe('op')
    expect(before.eventId).toBeTruthy()
    for (let i = 0; i < 1024; i++) {
      snapshot.events.push({ type: 'message', role: 'assistant', id: String(i), text: 'chunk' })
      if (i % 512 === 511) history.write(snapshot, { eventsFrom: snapshot.events.length - 512 })
    }
    expect(db.prepare('SELECT seq FROM thread_execution_v3 WHERE slot=1').get()).toBeUndefined()
    db.exec('DELETE FROM conversation_events WHERE seq=1')
    history.readWindow('t')
    expect(history.debugEvents('t', { before: 2 }).rows[1]).toMatchObject({
      eventId: before.eventId, operationId: 'op', createdAt: before.createdAt, turnId: 'u'
    })
    db.exec('DELETE FROM conversation_threads')
    expect(db.pragma('foreign_key_check')).toEqual([])
  })

  it('upgrades v121 heads once and reconciles pre-existing projection drift', () => {
    const { history, snapshot } = fixture()
    db.exec(`DROP TRIGGER execution_projection_insert;
      DROP TRIGGER execution_projection_update;
      DROP TRIGGER execution_projection_delete;
      DROP TABLE thread_execution_heads;
      DROP TABLE thread_execution_deleted_envelopes;
      PRAGMA user_version=121;
      ${regress}`)
    runMigrations(db)
    runMigrations(db)
    expect(db.pragma('user_version', { simple: true })).toBe(123)
    expect(history.readWindow('t').events).toEqual(snapshot.events)
    db.exec('DELETE FROM thread_execution_v3 WHERE seq=3')
    expect(() => history.replayExecution('t')).toThrow('head mismatch')
  })
})
