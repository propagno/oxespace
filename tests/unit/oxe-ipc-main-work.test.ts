// OXE-502: thread.sessions and diagnostics.getSnapshot without heavy main-process work repeated on every call (heavy
// probe, OXE-495). Behavioural tests over an in-memory database with the real schema.
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { listSessions, readSession, type SessionHost } from '../../electron/main/services/conversation/thread-sessions'
import { warmSessionChanges } from '../../electron/main/services/conversation/thread-sessions-warm'
import { DiagnosticsService, INTEGRITY_FRESH_MS } from '../../electron/main/services/diagnostics.service'

vi.mock('electron', () => ({ app: { getVersion: () => '0.0.0', getPath: () => tmpdir() } }))

const opened: AppDatabase[] = []
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); for (const db of opened.splice(0)) db.close() })

const now = 1_700_000_000_000
function database(): AppDatabase {
  const db = openInMemoryDatabase()
  opened.push(db)
  db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('A', 'A', '/p', '1x1', 'builtin-claude')").run()
  db.prepare('INSERT INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('P', '/p', '/p', 'p', now, now)
  return db
}

function thread(db: AppDatabase, id: string, extra: Record<string, unknown> = {}): void {
  const data = { id, workspaceId: 'A', projectId: 'P', rootPath: '/p', provider: 'claude', nativeSessionId: null, title: id, pinned: false, status: 'idle', createdAt: now, updatedAt: now, generation: 1, queue: [], ...extra }
  db.prepare("INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json, history_version, epoch, revision) VALUES (?, 'A', 'P', ?, '[]', 1, 'e1', 1)").run(id, JSON.stringify(data))
}

let seq = 0
/** A completed tool event that changed one file, written the way ThreadHistory writes: the row's revision moves. */
function toolEvent(db: AppDatabase, threadId: string, additions: number, deletions: number, bump = false): void {
  const event = { type: 'tool', id: `t${seq}`, name: 'Edit', state: 'completed', output: 'x'.repeat(2000), files: [{ path: `f${seq}.ts`, kind: 'update', source: 'native-patch', state: 'completed', additions, deletions }] }
  db.prepare('INSERT INTO conversation_events (thread_id, seq, turn_id, data_json, rev) VALUES (?, ?, NULL, ?, 1)').run(threadId, seq++, JSON.stringify(event))
  if (bump) db.prepare('UPDATE conversation_threads SET revision = revision + 1 WHERE id = ?').run(threadId)
}

const host = (db: AppDatabase): SessionHost => ({ db, cached: () => undefined, read: () => { throw new Error('unused') }, save: () => undefined, create: () => { throw new Error('unused') } })

/** How many times the per-conversation sum over the events' JSON was prepared. */
function countSums(db: AppDatabase): () => number {
  const prepare = vi.spyOn(db, 'prepare')
  return () => prepare.mock.calls.filter(([sql]) => String(sql).includes('json_each')).length
}

function sessions(db: AppDatabase): void {
  thread(db, 's1')
  thread(db, 's2')
  thread(db, 'c1', { parentThreadId: 's1', childOrder: 2 })
  thread(db, 'c0', { parentThreadId: 's1', childOrder: 1 })
  toolEvent(db, 's1', 3, 1)
  toolEvent(db, 'c1', 5, 0)
  toolEvent(db, 'c0', 1, 1)
  toolEvent(db, 's2', 2, 2)
}

describe('OXE-502 thread.sessions keeps its sums', () => {
  it('sessions keep their change totals until the conversation is written', () => {
    const db = database()
    sessions(db)
    const sums = countSums(db)
    const first = listSessions(host(db))
    expect(first.map(view => [view.id, view.chats.map(chat => chat.id), view.changes])).toEqual([
      ['s1', ['s1', 'c0', 'c1'], { additions: 9, deletions: 2 }],
      ['s2', ['s2'], { additions: 2, deletions: 2 }]
    ])
    // The grouped list is the same view each session reads on its own.
    expect(first).toEqual(first.map(view => readSession(host(db), view.id)))
    const afterFirst = sums()
    expect(listSessions(host(db))).toEqual(first)
    expect(sums()).toBe(afterFirst)
  })

  it('a written conversation is summed again', () => {
    const db = database()
    sessions(db)
    listSessions(host(db))
    const sums = countSums(db)
    toolEvent(db, 'c0', 10, 4, true)
    const next = listSessions(host(db))
    expect(next.find(view => view.id === 's1')?.changes).toEqual({ additions: 19, deletions: 6 })
    expect(next.find(view => view.id === 's1')?.chats.find(chat => chat.id === 'c0')?.changes).toEqual({ additions: 11, deletions: 5 })
    expect(sums()).toBe(1)
  })
})

describe('OXE-502 diagnostics snapshot', () => {
  const mcp = () => ({ running: true, port: 1, bridgePath: null, serverRowId: null, lastError: null, uptimeMs: 1, toolCount: 1, tools: [] })
  const checks = (db: AppDatabase): (() => number) => {
    const pragma = vi.spyOn(db, 'pragma')
    return () => pragma.mock.calls.filter(([name]) => name === 'quick_check').length
  }

  it('the snapshot reuses a recent integrity check', () => {
    vi.useFakeTimers()
    const db = database()
    let clock = now
    const service = new DiagnosticsService(db, mcp, () => clock)
    const quickChecks = checks(db)
    expect(service.getSnapshot().checks.find(check => check.id === 'database')).toMatchObject({ tone: 'ok', detail: 'ok' })
    service.getSnapshot()
    expect(quickChecks()).toBe(1)
    clock += INTEGRITY_FRESH_MS + 1
    // A stale check answers this snapshot and is redone after it, never inside it.
    expect(service.getSnapshot().checks.find(check => check.id === 'database')).toMatchObject({ tone: 'ok' })
    expect(quickChecks()).toBe(1)
    vi.advanceTimersByTime(5_000)
    expect(quickChecks()).toBe(2)
    service.getSnapshot()
    expect(quickChecks()).toBe(2)
  })

  it('with a worker, no integrity check runs on the main thread', async () => {
    vi.useFakeTimers()
    const db = database()
    let clock = now
    const service = new DiagnosticsService(db, mcp, () => clock)
    const quickChecks = checks(db)
    const worker = vi.fn(async () => 'ok')
    service.useOffThreadCheck(worker)
    // The window's first snapshot waits for the worker, not for a pragma on this thread.
    expect((await service.getSnapshotAsync()).checks.find(check => check.id === 'database')).toMatchObject({ tone: 'ok', detail: 'ok' })
    expect(worker).toHaveBeenCalledTimes(1)
    await service.getSnapshotAsync()
    expect(worker).toHaveBeenCalledTimes(1)
    // Stale: answered from the kept result, redone in the worker after the reply.
    clock += INTEGRITY_FRESH_MS + 1
    service.getSnapshot()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(worker).toHaveBeenCalledTimes(2)
    // The warm-up uses the worker too, whatever the database size.
    const fresh = new DiagnosticsService(db, mcp)
    const warm = vi.fn(async () => 'ok')
    fresh.useOffThreadCheck(warm)
    fresh.warmIntegrityCheck(50)
    await vi.advanceTimersByTimeAsync(50)
    expect(warm).toHaveBeenCalledTimes(1)
    // A failing worker leaves no result: the next snapshot checks on its own, as before.
    const failing = new DiagnosticsService(db, mcp)
    failing.useOffThreadCheck(async () => { throw new Error('no worker') })
    expect((await failing.getSnapshotAsync()).checks.find(check => check.id === 'database')).toMatchObject({ tone: 'ok' })
    expect(quickChecks()).toBe(1)
  })

  it('the warm-up fills the caches in small slices', () => {
    vi.useFakeTimers()
    const db = database()
    sessions(db)
    const sums = countSums(db)
    const stop = warmSessionChanges(host(db), { delayMs: 100, stepMs: 5 })
    expect(sums()).toBe(0)
    vi.advanceTimersByTime(100)
    expect(sums()).toBe(1)
    vi.advanceTimersByTime(100)
    expect(sums()).toBe(4)
    listSessions(host(db))
    expect(sums()).toBe(4)
    stop()
    const service = new DiagnosticsService(db, mcp)
    const quickChecks = checks(db)
    service.warmIntegrityCheck(50)
    expect(quickChecks()).toBe(0)
    vi.advanceTimersByTime(50)
    expect(quickChecks()).toBe(1)
    service.getSnapshot()
    expect(quickChecks()).toBe(1)
  })
})
