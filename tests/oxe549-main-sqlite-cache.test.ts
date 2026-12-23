// OXE-549 · The start-up reads that filled the main process's SQLite page cache give it back. Behavioural tests over an
// in-memory database with the real schema.
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openInMemoryDatabase, type AppDatabase } from '../electron/main/db'
import type { SessionHost } from '../electron/main/services/conversation/thread-sessions'
import { warmSessionChanges } from '../electron/main/services/conversation/thread-sessions-warm'
import { INTEGRITY_CACHE_KIB, quickCheckWithSmallCache } from '../electron/main/workers/integrity-worker'

vi.mock('electron', () => ({ app: { getVersion: () => '0.0.0', getPath: () => tmpdir() } }))

const opened: AppDatabase[] = []
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); for (const db of opened.splice(0)) db.close() })

const now = 1_700_000_000_000
let seq = 0

function database(threads: number): AppDatabase {
  const db = openInMemoryDatabase()
  opened.push(db)
  db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('A', 'A', '/p', '1x1', 'builtin-claude')").run()
  db.prepare('INSERT INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('P', '/p', '/p', 'p', now, now)
  for (let t = 0; t < threads; t++) {
    const id = `s${t}`
    const data = { id, workspaceId: 'A', projectId: 'P', rootPath: '/p', provider: 'claude', nativeSessionId: null, title: id, pinned: false, status: 'idle', createdAt: now, updatedAt: now, generation: 1, queue: [] }
    db.prepare("INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json, history_version, epoch, revision) VALUES (?, 'A', 'P', ?, '[]', 1, 'e1', 1)").run(id, JSON.stringify(data))
    const event = { type: 'tool', id: `t${seq}`, name: 'Edit', state: 'completed', output: 'x'.repeat(2000), files: [{ path: `f${seq}.ts`, kind: 'update', source: 'native-patch', state: 'completed', additions: 1, deletions: 1 }] }
    db.prepare('INSERT INTO conversation_events (thread_id, seq, turn_id, data_json, rev) VALUES (?, ?, NULL, ?, 1)').run(id, seq++, JSON.stringify(event))
  }
  return db
}

const host = (db: AppDatabase): SessionHost => ({ db, cached: () => undefined, read: () => { throw new Error('unused') }, save: () => undefined, create: () => { throw new Error('unused') } })

describe('OXE-549 · main-process SQLite page cache after the start-up warm-ups', () => {
  it('the sessions warm-up gives the page cache back once, after every conversation is summed', () => {
    vi.useFakeTimers()
    const db = database(3)
    const pragma = vi.spyOn(db, 'pragma')
    const prepare = vi.spyOn(db, 'prepare')
    const shrinks = (): number => pragma.mock.calls.filter(([source]) => source === 'shrink_memory').length
    const sums = (): number => prepare.mock.calls.filter(([sql]) => String(sql).includes('json_each')).length
    warmSessionChanges(host(db), { delayMs: 100, stepMs: 5 })
    vi.advanceTimersByTime(100)
    // One conversation summed, two to go: the cache is still in use.
    expect(sums()).toBe(1)
    expect(shrinks()).toBe(0)
    vi.advanceTimersByTime(10)
    expect(sums()).toBe(3)
    expect(shrinks()).toBe(0)
    vi.advanceTimersByTime(5)
    expect(shrinks()).toBe(1)
    vi.advanceTimersByTime(1_000)
    expect(shrinks()).toBe(1)
  })

  it('a stopped warm-up does not touch the cache', () => {
    vi.useFakeTimers()
    const db = database(2)
    const pragma = vi.spyOn(db, 'pragma')
    const stop = warmSessionChanges(host(db), { delayMs: 100, stepMs: 5 })
    stop()
    vi.advanceTimersByTime(1_000)
    expect(pragma.mock.calls.filter(([source]) => source === 'shrink_memory')).toHaveLength(0)
  })

  it('the integrity check reads with a 1 MB page cache and still answers ok', () => {
    const db = database(2)
    expect(quickCheckWithSmallCache(db)).toBe('ok')
    expect(db.pragma('cache_size', { simple: true })).toBe(-INTEGRITY_CACHE_KIB)
  })
})
