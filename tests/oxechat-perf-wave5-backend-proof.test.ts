import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { openDatabaseWithMetadata } from '../electron/main/db'
import { AgentsReadModel } from '../electron/main/services/agents/agents-read-model'
import { discoverCustomAgents } from '../electron/main/services/conversation/custom-agents.service'
import { attachThreadHttpAudit } from '../electron/main/services/conversation/thread-http-audit'
import { threadToolRoles } from '../electron/main/services/conversation/thread-mcp'
import { operationInProgress } from '../electron/main/services/conversation/thread-place-drift'
import type { ConversationThread, ThreadEvent } from '../shared/types/thread'

describe('OxeChat Waves 5-7 Backend Performance Proofs', () => {
  it('Proof 9: AgentsReadModel batches thread_place_writes, caches statements, and caps journals LRU at 32 threads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-wave5-agents-'))
    const { db } = openDatabaseWithMetadata(join(dir, 'test.sqlite'))
    try {
      db.prepare('INSERT INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('p1', 'id:p1', '/repo', 'repo', 1, 1)
      const insertThread = db.prepare("INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json, history_version, epoch, revision) VALUES (?, 'ws', 'p1', ?, '[]', 1, 'ep-1', 1)")
      const insertEvent = db.prepare('INSERT INTO conversation_events (thread_id, seq, turn_id, data_json, rev) VALUES (?, ?, ?, ?, 1)')
      const insertWrite = db.prepare('INSERT INTO thread_place_writes (thread_id, place_id, path, kind, at) VALUES (?, ?, ?, ?, ?)')
      const insertPlace = db.prepare("INSERT INTO thread_places (thread_id, id, kind, path, first_seen_at) VALUES (?, 'root', 'root', '/repo', 1)")

      db.transaction(() => {
        for (let i = 0; i < 60; i++) {
          const id = `t-${i}`
          const thread: ConversationThread = {
            id, workspaceId: 'ws', projectId: 'p1', rootPath: '/repo', provider: 'claude',
            title: `Thread ${i}`, pinned: false, status: 'idle', nativeSessionId: null, createdAt: i + 1, updatedAt: i + 1
          }
          insertThread.run(id, JSON.stringify(thread))
          insertEvent.run(id, 0, `u-${i}`, JSON.stringify({ type: 'message', id: `u-${i}`, role: 'user', text: 'hello' }))
          insertPlace.run(id)
          insertWrite.run(id, 'root', `file-${i}.ts`, 'update', 1)
        }
      })()

      const model = new AgentsReadModel({ db, panes: () => [], threadRequests: () => [] })
      const t0 = performance.now()
      for (let i = 0; i < 10; i++) {
        const res = model.overview()
        expect(res.agents.length).toBe(60)
      }
      const elapsedMs = performance.now() - t0
      expect(elapsedMs).toBeLessThan(1_000)
      // LRU cap prevents 200-thread heap retention
      const journalCount = (model as unknown as { journals: Map<string, unknown> }).journals.size
      expect(journalCount).toBeLessThanOrEqual(32)
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('Proof 10: attachThreadHttpAudit skips O(N) scans during text streaming and still ingests newly completed HTTP tools', () => {
    const listeners: Array<(threadId: string) => void> = []
    const thread: ConversationThread = {
      id: 't-audit', workspaceId: 'ws', projectId: 'p1', rootPath: '/repo', provider: 'claude',
      title: 'Audit', pinned: false, status: 'running', nativeSessionId: null, createdAt: 1, updatedAt: 1
    }
    const events: ThreadEvent[] = [
      ...Array.from({ length: 400 }, (_, i): ThreadEvent => ({ type: 'tool', id: `r-${i}`, name: 'Read', state: 'completed', detail: `f${i}.ts` })),
      { type: 'message', id: 'm-live', role: 'assistant', text: 'Start' }
    ]
    const ingest = vi.fn(() => 1)
    const unsubscribe = attachThreadHttpAudit(
      {
        subscribe: (_id, cb) => { listeners.push(cb); return () => {} },
        readBackgroundSource: () => ({ thread, events })
      },
      { ingest }
    )

    // Initial scan
    listeners[0]('t-audit')
    const t0 = performance.now()
    for (let i = 0; i < 100; i++) {
      const last = events[events.length - 1]
      if (last.type === 'message') last.text += ` token-${i}`
      listeners[0]('t-audit')
    }
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(20)

    // Now a new WebFetch tool completes — must be ingested immediately
    events.push({ type: 'tool', id: 'http-1', name: 'WebFetch', state: 'completed', detail: 'https://example.com/api' })
    listeners[0]('t-audit')
    expect(ingest).toHaveBeenCalledWith(expect.objectContaining({
      record: expect.objectContaining({ tool_use_id: 'http-1', tool_name: 'WebFetch' })
    }))
    unsubscribe()
  })

  it('Proof 11: discoverCustomAgents caches repeated scans and invalidates immediately when tier directory mtime changes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-wave5-custom-'))
    try {
      const agentsDir = join(dir, '.oxe', 'agents')
      mkdirSync(agentsDir, { recursive: true })
      writeFileSync(join(agentsDir, 'alpha.md'), '---\nname: Alpha\n---\nInstructions A\n')

      const first = discoverCustomAgents(dir, { includeUser: false, includePersonal: false })
      expect(first.map(a => a.name)).toEqual(['Alpha'])

      const t0 = performance.now()
      for (let i = 0; i < 100; i++) {
        const hit = discoverCustomAgents(dir, { includeUser: false, includePersonal: false })
        expect(hit).toBe(first)
      }
      const elapsedMs = performance.now() - t0
      expect(elapsedMs).toBeLessThan(100)

      // Adding a new file updates directory mtime -> immediate cache invalidation
      writeFileSync(join(agentsDir, 'beta.md'), '---\nname: Beta\n---\nInstructions B\n')
      const nextTime = new Date(Date.now() + 2_000)
      utimesSync(agentsDir, nextTime, nextTime)
      const updated = discoverCustomAgents(dir, { includeUser: false, includePersonal: false })
      expect(updated.map(a => a.name).sort()).toEqual(['Alpha', 'Beta'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('Proof 12: operationInProgress uses zero-git-spawn fast path and threadToolRoles caches DB lookups', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-wave5-git-'))
    try {
      const gitDir = join(dir, '.git')
      mkdirSync(gitDir, { recursive: true })
      writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/main\n')

      const t0 = performance.now()
      expect(await operationInProgress(dir)).toBe(false)
      writeFileSync(join(gitDir, 'MERGE_HEAD'), '0'.repeat(40))
      expect(await operationInProgress(dir)).toBe(true)
      expect(performance.now() - t0).toBeLessThan(25)

      const prepare = vi.fn(() => ({ get: () => undefined }))
      const fakeDb = { prepare }
      for (let i = 0; i < 50; i++) {
        threadToolRoles(fakeDb, 't-role-cache')
      }
      // 5 queries on first call (team + worker×3 + channel), 0 on the next 49 calls
      expect(prepare).toHaveBeenCalledTimes(5)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('Proof 13: conversation_operations uses covering index idx_conversation_operations_thread_kind_created', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oxe-wave5-idx-'))
    const { db } = openDatabaseWithMetadata(join(dir, 'test.sqlite'))
    try {
      const plan = db.prepare(`EXPLAIN QUERY PLAN
        SELECT id, state, error, updated_at FROM conversation_operations
        WHERE thread_id = 't1' AND kind IN ('turn', 'queue')
        ORDER BY created_at DESC LIMIT 500`).all() as Array<{ detail: string }>
      expect(plan.some(row => /idx_conversation_operations_thread_kind_created/i.test(row.detail))).toBe(true)
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
