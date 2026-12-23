import { cpus, totalmem } from 'node:os'
import { writeFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { ThreadHistory } from '../../electron/main/services/conversation/thread-history'
import { applyThreadDelta } from '../../src/store/threadDelta'
import type { ThreadSnapshot } from '../../shared/types/thread'

// npm run test:electron -- --maxWorkers=1 tests/integration/thread-turn-performance.test.ts
// Set OXE_TURN_BENCH=1 and create dist/ to collect raw timings. Normal CI checks equivalence only.
const measure = process.env.OXE_TURN_BENCH === '1'

it('replays the same windows over legacy and patch reads for multiple simultaneous chats', { timeout: 120_000 }, () => {
  const db = openInMemoryDatabase()
  try {
    db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('ws', 'Bench', '/repo', '1x1', 'builtin-codex')").run()
    db.prepare("INSERT INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at) VALUES ('project', '/repo', '/repo', 'Bench', 1, 1)").run()
    const history = new ThreadHistory(db)
    const scenarios = []
    for (const count of measure ? [100, 1000, 5000] : [12]) {
      const windows: ThreadSnapshot[] = []
      for (let i = 0; i < (count === 5000 ? 1 : 10); i++) {
        const id = 't-' + count + '-' + i
        const thread: ThreadSnapshot['thread'] = { id, workspaceId: 'ws', projectId: 'project', rootPath: '/repo', provider: i % 2 ? 'codex' : 'claude', nativeSessionId: null, title: 'Bench', pinned: false, status: 'running', createdAt: 1, updatedAt: 1 }
        db.prepare("INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json) VALUES (?, 'ws', 'project', ?, '[]')").run(id, JSON.stringify(thread))
        const turns = Array.from({ length: count }, (_, sequence) => ({
          id: 'turn-' + sequence, sequence: sequence + 1, operationId: 'op-' + sequence,
          status: 'completed' as const, configuration: { model: 'test' }, startedAt: 100 + sequence, completedAt: 101 + sequence
        }))
        // Populate historical rows directly so the measurement excludes journal creation and provider latency.
        const insert = db.prepare('INSERT INTO conversation_turns(thread_id, id, data_json) VALUES (?, ?, ?)')
        db.transaction(() => { for (const turn of turns) insert.run(id, turn.id, JSON.stringify(turn)) })()
        db.prepare('UPDATE conversation_threads SET history_version=1, epoch=?, revision=1 WHERE id=?').run(id, id)
        const base = history.readWindow(id)
        windows.push(base)
        const last = turns.at(-1)!
        last.completedAt++
        history.write({ thread, turns, events: [{ type: 'message', id: last.id, role: 'user', text: 'sample' }] }, { eventsFrom: 0, turnsFrom: count - 1 })
      }
      function run(base: ThreadSnapshot, patch: boolean) {
        const delta = structuredClone(history.readSince(base.thread.id, { ...base.sync!, ...(patch ? { turnPatches: true } : {}) }))
        if (!delta.ok) throw Error(delta.reset)
        const merged = applyThreadDelta(base, delta)
        if (!merged) throw Error('Unexpected reset')
        return { delta, merged }
      }
      for (const base of windows) {
        const old = run(base, false), next = run(base, true)
        expect(next.delta.turns).toHaveLength(1)
        expect(old.delta.turns).toHaveLength(count)
        expect(next.merged.turns).toEqual(old.merged.turns)
        expect(next.merged.events).toEqual(old.merged.events)
        expect(next.merged.deliveries).toEqual(old.merged.deliveries)
      }
      if (!measure) continue
      for (const chats of [1, 3, 5, 10].filter(n => n <= windows.length)) {
        const times: number[][] = [[], []]
        const bytes = [false, true].map(patch => Buffer.byteLength(JSON.stringify(run(windows[0], patch).delta)))
        for (let rep = -5; rep < 40; rep++) for (const mode of rep % 2 ? [0, 1] : [1, 0]) {
          const start = performance.now()
          for (let i = 0; i < chats; i++) run(windows[i], Boolean(mode))
          if (rep >= 0) times[mode].push(performance.now() - start)
        }
        const ms = times.map(values => {
          const sorted = [...values].sort((a, b) => a - b)
          return [0.5, 0.95, 0.99].map(q => Number(sorted[Math.ceil(values.length * q) - 1].toFixed(3)))
        })
        scenarios.push({ count, chats, bytes, ms, times })
      }
    }
    if (measure) writeFileSync('dist/turn-deltas.json', JSON.stringify({ cpu: cpus()[0].model, ram: totalmem(), platform: process.platform, arch: process.arch, versions: process.versions, scenarios }))
  } finally { db.close() }
})
