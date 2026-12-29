import { spawnSync } from 'node:child_process'
import { NODE_EXECUTABLE } from '../helpers/node-child'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openDatabase, type AppDatabase } from '../../electron/main/db'
import { ThreadHistory } from '../../electron/main/services/conversation/thread-history'
import { enqueueThreadInput, runStartupRecovery } from '../../electron/main/services/conversation/thread-orchestrator-helpers'
import { settleVolatileThreadSnapshot } from '../../electron/main/services/conversation/thread-recovery.service'
import { INTERRUPTED_TOOL_NOTE, pendingInterruptedTools, runCrashRecoveryCommand } from '../../electron/main/services/conversation/thread-crash-recovery'
import type { AgentConversationAdapter, ThreadSnapshot } from '../../shared/types/thread'
import { removeTempDir } from '../helpers/removeTempDir'

const dirs: string[] = []
const open: AppDatabase[] = []
afterEach(() => { for (const db of open.splice(0)) try { db.close() } catch { /* already closed */ } for (const dir of dirs.splice(0)) removeTempDir(dir) })

function seed(db: AppDatabase): ThreadSnapshot {
  db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('ws', 'Repo', '/repo', '1x1', 'builtin-claude')").run()
  db.prepare("INSERT INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at) VALUES ('project', '/repo', '/repo', 'Repo', 1, 1)").run()
  const snapshot: ThreadSnapshot = {
    thread: { id: 'thread', workspaceId: 'ws', projectId: 'project', rootPath: '/repo', provider: 'claude', nativeSessionId: 'native', title: 'Crash', pinned: false, status: 'running', createdAt: 1, updatedAt: 1 },
    events: [
      { type: 'message', id: 'u1', role: 'user', text: 'Deploy it' },
      { type: 'tool', id: 'done', name: 'Read', state: 'completed', detail: 'a.ts', output: 'ok' },
      { type: 'tool', id: 'rm', name: 'Bash', state: 'running', detail: 'rm -rf build', startedAt: 5 }
    ]
  }
  db.prepare('INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json) VALUES (?, ?, ?, ?, ?)').run('thread', 'ws', 'project', JSON.stringify(snapshot.thread), JSON.stringify(snapshot.events))
  return snapshot
}

describe('restart with an idle conversation and unfinished work', () => {
  function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-restart-'))
    dirs.push(dir)
    const db = openDatabase(join(dir, 'x.db'))
    open.push(db)
    seed(db)
    const history = new ThreadHistory(db)
    const snapshot = history.read('thread')
    snapshot.thread.status = 'idle'
    const recover = (fail = false) => runStartupRecovery({
      db, history, sessions: { close() { throw Error('unexpected connection') } },
      checkpoints: { failAllOpen() {}, delete() {} }, clearCached() {},
      save(value, options) {
        history.write(value, options)
        if (fail) throw Error('injected failure')
      }
    })
    return { snapshot, history, recover, path: join(dir, 'x.db') }
  }

  function nativeQueue(enqueue: () => Promise<string>, isConnected?: () => boolean) {
    const f = fixture()
    f.snapshot.thread.provider = 'antigravity'
    f.snapshot.events.pop()
    f.history.write(f.snapshot)
    const submit = () => enqueueThreadInput({
      id: 'thread', text: 'next', attachmentIds: [], attachments: [], isBusy: true,
      snapshot: f.snapshot, isConnected, adapter: { enqueue } as unknown as AgentConversationAdapter,
      history: f.history, save: (value, options) => f.history.write(value, options)
    })
    return { ...f, submit }
  }

  it('does not route a late native queue id through a replacement adapter', async () => {
    let connected = true
    const f = nativeQueue(async () => { connected = false; return 'detached' }, () => connected)
    await f.submit()
    expect(f.history.read('thread').thread.queue).toMatchObject([{ state: 'unknown', text: 'next' }])
    expect(f.snapshot.thread.queue?.[0].nativeId).toBeUndefined()
    expect(f.history.operations('thread')).toMatchObject([{ state: 'unknown' }])
  })

  it('rolls back the queued operation before calling the adapter when reservation fails', async () => {
    let attempts = 0
    const f = nativeQueue(async () => { attempts++; return 'provider-1' })
    const db = openDatabase(f.path)
    open.push(db)
    db.exec("CREATE TRIGGER fail_reservation BEFORE UPDATE ON conversation_threads BEGIN SELECT RAISE(ABORT, 'reservation interrupted'); END")
    await expect(f.submit()).rejects.toThrow('reservation interrupted')
    expect(attempts).toBe(0)
    expect(f.history.operations('thread')).toEqual([])
    expect(f.snapshot.thread.queue ?? []).toEqual([])
    db.exec('DROP TRIGGER fail_reservation')
    await f.submit()
    expect(attempts).toBe(1)
    expect(f.history.read('thread').thread.queue).toMatchObject([{ state: 'queued', nativeId: 'provider-1' }])
    expect(f.history.operations('thread')).toMatchObject([{ state: 'acknowledged' }])
  })

  it('preserves the input on disk before a provider call and rejects a stale reply after recovery', async () => {
    let release!: (value: string) => void
    const f = nativeQueue(() => new Promise(resolve => { release = resolve }))
    const sending = f.submit()
    const db = openDatabase(f.path)
    open.push(db)
    const persisted = new ThreadHistory(db)
    expect(persisted.read('thread').thread.queue).toMatchObject([{ state: 'sending', text: 'next' }])
    f.recover()
    release('late')
    await sending
    const result = persisted.read('thread')
    expect(result.thread.queue).toMatchObject([{ state: 'unknown', text: 'next' }])
    expect(result.thread.queue?.[0].nativeId).toBeUndefined()
    expect(persisted.operations('thread')).toMatchObject([{ state: 'unknown' }])
    f.recover(true)
  })

  it('keeps the original input uncertain across ten restarts if the adapter receipt cannot be committed', async () => {
    let attempts = 0
    const f = nativeQueue(async () => {
      attempts++
      const db = openDatabase(f.path)
      open.push(db)
      db.exec("CREATE TRIGGER fail_receipt BEFORE UPDATE ON conversation_threads BEGIN SELECT RAISE(ABORT, 'receipt interrupted'); END")
      return 'provider-1'
    })
    await expect(f.submit()).rejects.toThrow('receipt interrupted')
    const db = openDatabase(f.path)
    open.push(db)
    db.exec('DROP TRIGGER fail_receipt')
    for (let i = 0; i < 10; i++) {
      const conn = openDatabase(f.path)
      try {
        const history = new ThreadHistory(conn)
        runStartupRecovery({ db: conn, history, sessions: { close() { throw Error('unexpected connection') } },
          checkpoints: { failAllOpen() {}, delete() {} }, clearCached() {},
          save: (value, options) => history.write(value, options) })
        expect(history.read('thread').thread.queue).toMatchObject([{ state: 'unknown', text: 'next' }])
        expect(history.operations('thread')).toMatchObject([{ state: 'unknown' }])
        expect(conn.pragma('quick_check', { simple: true })).toBe('ok')
      } finally { conn.close() }
    }
    expect(attempts).toBe(1)
  })

  it('repairs a stale background summary atomically without replaying a confirmed turn', () => {
    const { snapshot, history, recover } = fixture()
    snapshot.events = [{ type: 'completed', status: 'completed' }]
    snapshot.thread.background = { running: 1, since: Date.now() }
    history.write(snapshot)
    expect(() => recover(true)).toThrow('injected failure')
    expect(history.read('thread').thread.background).toEqual(snapshot.thread.background)
    recover()
    // A second boot must no longer select this row for a recovery write.
    recover(true)
    const after = history.read('thread')
    expect(after.thread.background).toBeUndefined()
    expect(after.thread.status).toBe('idle')
    expect(after.events).toEqual(snapshot.events)
  })

  it('expires orphan approvals on an idle parent exactly once across SQLite recovery', () => {
    const { snapshot, history, recover, path } = fixture()
    snapshot.events = [{ type: 'request', id: 'r', request: {
      id: 'r', nativeId: 'native', nativeMethod: 'approve', kind: 'approval',
      title: 'Approve', generation: 7, createdAt: 2, state: 'pending'
    } }]
    history.write(snapshot)
    recover()
    recover()
    const db = openDatabase(path)
    open.push(db)
    const restored = new ThreadHistory(db).read('thread')
    expect(restored.events.filter(event => event.type === 'request-resolved')).toMatchObject([
      { id: 'r', state: 'cancelled', resolution: 'connection-lost' }
    ])
    expect(restored.events[0]).toMatchObject({ request: { state: 'cancelled' } })
    expect(restored.thread.status).toBe('idle')
  })

  it('keeps a rejected continuation pending on disk until the person retries', async () => {
    const { snapshot, history, recover, path } = fixture()
    history.write(snapshot)
    recover()
    const host = {
      read: () => history.read('thread'),
      save: (value: ThreadSnapshot) => history.write(value),
      send: async () => { throw Error('Configuration is already being updated') }
    }
    await expect(runCrashRecoveryCommand(host, 'thread', '/continue-interrupted rm')).rejects.toThrow('Configuration')
    const db = openDatabase(path)
    open.push(db)
    const reopened = new ThreadHistory(db)
    expect(pendingInterruptedTools(reopened.read('thread')).map(event => event.id)).toEqual(['rm'])
    await runCrashRecoveryCommand({ ...host, send: async () => {} }, 'thread', '/continue-interrupted rm')
    expect(pendingInterruptedTools(reopened.read('thread'))).toEqual([])
  })

  it('commits the continuation and the original tool decision together, preserving operation identity', async () => {
    const { snapshot, history, recover, path } = fixture()
    history.write(snapshot, { operationId: 'previous' })
    recover()
    const db = openDatabase(path)
    open.push(db)
    const reopened = new ThreadHistory(db)
    const before = db.prepare('SELECT event_id, operation_id FROM conversation_event_envelopes WHERE seq = 2').get()
    const next = history.read('thread')
    const eventsFrom = next.events.length
    next.events.push({ type: 'message', id: 'u2', role: 'user', text: 'Continuation' })
    const options = { eventsFrom, operationId: 'continuation', continuedToolIds: new Set(['rm']) }
    db.exec("CREATE TRIGGER fail_continuation BEFORE UPDATE ON conversation_threads BEGIN SELECT RAISE(ABORT, 'write interrupted'); END")
    expect(() => history.write(next, options)).toThrow('write interrupted')
    expect(pendingInterruptedTools(next)).toHaveLength(1)
    expect(pendingInterruptedTools(reopened.read('thread'))).toHaveLength(1)
    expect(reopened.read('thread').events).toHaveLength(eventsFrom)
    db.exec('DROP TRIGGER fail_continuation')
    history.write(next, options)
    // A second connection sees the choice even before the provider acknowledges the turn.
    expect(pendingInterruptedTools(reopened.read('thread'))).toEqual([])
    expect(reopened.read('thread').events.at(-1)).toMatchObject({ id: 'u2' })
    expect(db.prepare('SELECT event_id, operation_id FROM conversation_event_envelopes WHERE seq = 2').get()).toEqual(before)
    expect(db.prepare('SELECT operation_id FROM conversation_event_envelopes WHERE seq = ?').get(eventsFrom)).toEqual({ operation_id: 'continuation' })
    await runCrashRecoveryCommand({
      read: () => reopened.read('thread'),
      save() { throw Error('unexpected write') },
      async send() { throw Error('unexpected duplicate send') }
    }, 'thread', '/continue-interrupted rm')
  })

  it('rolls back both journal and snapshot on a second interruption and retries once', () => {
    const { snapshot, history, recover } = fixture()
    history.write(snapshot)
    history.beginOperation({ threadId: 'thread', generation: 1, kind: 'turn', state: 'running' })
    expect(() => recover(true)).toThrow('injected failure')
    expect(history.operations('thread')[0].state).toBe('running')
    expect(history.read('thread').events.at(-1)).toMatchObject({ state: 'running' })
    recover()
    expect(history.operations('thread')[0].state).toBe('unknown')
    const saved = history.read('thread')
    expect(pendingInterruptedTools(saved)).toHaveLength(1)
    expect(saved.thread.status).toBe('idle')
    recover(true)
    expect(history.read('thread')).toEqual(saved)
  })

  it('recovers the committed send after a writer exits mid-transaction without closing SQLite', () => {
    const { snapshot, history, recover, path } = fixture()
    snapshot.events.pop()
    history.write(snapshot)
    const writer = spawnSync(NODE_EXECUTABLE, ['-e', `
      const db = new (require('node:sqlite').DatabaseSync)(process.argv[1])
      const write = db.prepare("UPDATE conversation_threads SET data_json = json_set(data_json, '$.queue', json(?)) WHERE id = 'thread'")
      write.run(JSON.stringify([{ id: 'q1', text: 'check', createdAt: 2, state: 'sending' }]))
      db.exec('BEGIN IMMEDIATE')
      write.run('[]')
      process.exit(73)
    `, path], { timeout: 5000, windowsHide: true })
    expect(writer.status, writer.stderr?.toString()).toBe(73)
    expect(history.read('thread').thread.queue?.[0].state).toBe('sending')
    recover()
    expect(history.read('thread').thread.queue).toMatchObject([{ id: 'q1', state: 'unknown' }])
    recover(true)
  })

  it('settles a sending entry without replaying it or changing the last confirmed result', () => {
    const { snapshot, history, recover } = fixture()
    snapshot.events.pop()
    snapshot.thread.queue = [{ id: 'q', operationId: 'op', text: 'next', createdAt: 2, state: 'sending' }]
    history.write(snapshot)
    recover()
    expect(history.read('thread').thread).toMatchObject({ status: 'idle', queue: [{ id: 'q', state: 'unknown', text: 'next' }] })
    recover(true)
  })

  it.each(['idle', 'running'] as const)('preserves only an undispatched local queue claim on %s restart', status => {
    const { snapshot, history, recover, path } = fixture()
    snapshot.thread.status = status
    snapshot.thread.generation = 3
    snapshot.events.pop()
    const entry = (id: string) => ({ id, operationId: id, text: id, createdAt: 2, state: 'queued' as const })
    snapshot.thread.queue = [
      entry('local'), entry('stale'), entry('dispatched'), entry('missing'), { ...entry('native'), nativeId: 'provider' },
      { ...entry('sending'), state: 'sending' }, { id: 'legacy', text: 'legacy', createdAt: 2, state: 'queued' }
    ]
    history.write(snapshot)
    for (const id of ['local', 'stale', 'dispatched', 'native', 'sending', 'orphan']) {
      history.beginOperation({ id, threadId: 'thread', generation: id === 'stale' ? 2 : 3, kind: 'queue',
        state: id === 'dispatched' ? 'sent' : 'created' })
    }
    recover()
    recover(true)
    const db = openDatabase(path)
    open.push(db)
    const reopened = new ThreadHistory(db)
    expect(Object.fromEntries(reopened.operations('thread').map(op => [op.id, op.state]))).toEqual({
      local: 'created', stale: 'unknown', dispatched: 'unknown', native: 'unknown', sending: 'unknown', orphan: 'unknown'
    })
    const queue = reopened.read('thread').thread.queue!
    expect(queue.filter(item => item.state === 'queued').map(item => item.id)).toEqual(['local', 'legacy'])
    expect(queue.filter(item => item.state === 'unknown').map(item => item.id)).toEqual(['stale', 'dispatched', 'missing', 'native', 'sending'])
    expect(queue[0]).toEqual(entry('local'))
    expect(reopened.transitionOperation('thread', 'local', 'sent')?.state).toBe('sent')
    expect(reopened.transitionOperation('thread', 'local', 'completed')?.state).toBe('completed')
  })

  it('settles an orphan operation without rewriting the conversation', () => {
    const { snapshot, history, recover } = fixture()
    snapshot.events.pop()
    history.write(snapshot)
    history.beginOperation({ threadId: 'thread', generation: 1, kind: 'turn', state: 'running' })
    recover(true)
    expect(history.operations('thread')[0].state).toBe('unknown')
    expect(history.read('thread').thread.status).toBe('idle')
  })

  it('closes an unfinished turn exactly once even if the summary is idle', () => {
    const { snapshot, history, recover } = fixture()
    snapshot.events.pop()
    snapshot.turns = [{ id: 'u1', sequence: 1, status: 'running', configuration: {} }]
    history.write(snapshot)
    recover()
    recover(true)
    const saved = history.read('thread')
    expect(saved.turns?.[0].status).toBe('interrupted')
    expect(saved.events.filter(event => event.type === 'completed')).toHaveLength(1)
  })
})

describe('crash between a tool start and its finish', () => {
  it('marks the running tool interrupted on the next launch, never completed, and never re-runs it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-a8-')); dirs.push(dir)
    const path = join(dir, 'oxespace.db')
    const first = openDatabase(path); open.push(first)
    const snapshot = seed(first)
    const history = new ThreadHistory(first)
    history.read('thread')
    const operation = history.beginOperation({ threadId: 'thread', generation: 1, kind: 'turn', state: 'running' })
    history.write(snapshot, { operationId: operation.id } as never)
    first.close() // the process is killed here: the tool started, nothing finished

    const second = openDatabase(path); open.push(second)
    const reopened = new ThreadHistory(second)
    const loaded = reopened.read('thread')
    expect(loaded.events.find(event => event.type === 'tool' && event.id === 'rm')).toMatchObject({ state: 'running' })
    settleVolatileThreadSnapshot(loaded, 'restart')
    expect(reopened.settleOpenOperations('thread', 'unknown', 'OXESpace restarted before the provider result was confirmed.')).toBe(1)
    reopened.write(loaded)

    const after = new ThreadHistory(second).read('thread')
    const tool = after.events.find(event => event.type === 'tool' && event.id === 'rm')
    expect(tool).toMatchObject({ state: 'unknown', interrupted: true })
    expect(tool && tool.type === 'tool' && tool.output).toContain(INTERRUPTED_TOOL_NOTE)
    expect(after.events.find(event => event.type === 'tool' && event.id === 'done')).toMatchObject({ state: 'completed' })
    expect(reopened.operations('thread')[0].state).toBe('unknown')
    expect(pendingInterruptedTools(after).map(event => event.id)).toEqual(['rm'])

    // Continue sends one explicit note and persists the choice; nothing else is executed.
    const sent: string[] = []
    const host = { read: () => new ThreadHistory(second).read('thread'), save: (value: ThreadSnapshot) => new ThreadHistory(second).write(value), send: async (_id: string, text: string) => { sent.push(text) } }
    await runCrashRecoveryCommand(host, 'thread', '/continue-interrupted rm')
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatch(/may or may not have taken effect/)
    expect(sent[0]).toMatch(/check the current state/)
    expect(sent[0]).toContain('rm -rf build')
    await runCrashRecoveryCommand(host, 'thread', '/continue-interrupted rm')
    expect(sent).toHaveLength(1)
    expect(new ThreadHistory(second).read('thread').events.find(event => event.type === 'tool' && event.id === 'rm')).toMatchObject({ interruptedHandled: 'continued' })
  })

  it('dismiss keeps the interrupted record without sending anything', async () => {
    const db = openDatabase(join(mkdtempSync(join(tmpdir(), 'oxe-a8-')), 'x.db')); open.push(db)
    const snapshot = seed(db)
    const history = new ThreadHistory(db); history.read('thread')
    settleVolatileThreadSnapshot(snapshot, 'restart'); history.write(snapshot)
    const sent: string[] = []
    const host = { read: () => history.read('thread'), save: (value: ThreadSnapshot) => history.write(value), send: async (_id: string, text: string) => { sent.push(text) } }
    await runCrashRecoveryCommand(host, 'thread', '/dismiss-interrupted')
    expect(sent).toEqual([])
    expect(history.read('thread').events.find(event => event.type === 'tool' && event.id === 'rm')).toMatchObject({ state: 'unknown', interrupted: true, interruptedHandled: 'dismissed' })
  })
})
