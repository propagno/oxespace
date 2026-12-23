import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { arch, cpus, freemem, platform, release, totalmem } from 'node:os'
import { join } from 'node:path'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { ThreadHistory } from '../../electron/main/services/conversation/thread-history'
import { createStreamingMarkdownSplitter } from '../../src/components/Threads/streamingMarkdownBlocks'
import { parseMarkdownHast, type ThreadHastChild } from '../../src/components/Threads/threadMarkdownParse'
import type { ThreadSnapshot } from '../../shared/types/thread'

const total = 13_512
const limit = 250
export const header = '| Arquivo | Linhas | Estado | Tempo |\n| --- | ---: | --- | ---: |\n'
export const rows = Array.from({ length: 500 }, (_, i) => '| src/component-' + i + '.tsx | ' + i + ' | ok | 12 ms |\n')

function count(nodes: ThreadHastChild[], tag: string): number {
  return nodes.reduce((sum, node) => node.type === 'text' ? sum :
    sum + (node.tagName === tag ? 1 : 0) + count(node.children, tag), 0)
}

export function measureTable(split: ReturnType<typeof createStreamingMarkdownSplitter>, text: string, n: number) {
  const start = performance.now()
  const { activeTail } = split(text)
  const parsed = performance.now()
  const tree = parseMarkdownHast(activeTail)
  const end = performance.now()
  assert.equal(count(tree.children, 'tr'), n + 1)
  assert.equal(count(tree.children, 'td'), 4 * n)
  return { splitMs: parsed - start, parseMs: end - parsed, bytes: Buffer.byteLength(text) }
}

function seed(db: AppDatabase, turns: number) {
  const id = 'history-' + turns
  const thread: ThreadSnapshot['thread'] = {
    id, workspaceId: 'ws', projectId: 'project', rootPath: '/repo', provider: 'codex', title: 'Scale',
    pinned: false, status: 'idle', createdAt: 1, updatedAt: 1, nativeSessionId: null
  }
  db.prepare('INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json, history_version) VALUES (?, ?, ?, ?, ?, 1)')
    .run(id, 'ws', 'project', JSON.stringify(thread), '[]')
  const insertEvent = db.prepare('INSERT INTO conversation_events (thread_id, seq, data_json) VALUES (?, ?, ?)')
  const insertTurn = db.prepare('INSERT INTO conversation_turns (thread_id, id, data_json, rev) VALUES (?, ?, ?, 1)')
  // Keep exactly the same event payload in both populations. Only the turn cardinality changes.
  db.transaction(() => {
    for (let i = 0; i < total; i++) {
      insertEvent.run(id, i, JSON.stringify({ type: 'message', id: 'm' + i, role: i % 2 ? 'assistant' : 'user', text: 'Synthetic message ' + i }))
    }
    for (let i = 0; i < turns; i++) {
      insertTurn.run(id, 't' + i, JSON.stringify({
        id: 't' + i, operationId: 'op' + i, sequence: i + 1, status: 'completed',
        startedAt: 1700000000000 + i * 100, completedAt: 1700000000095 + i * 100,
        configuration: { model: 'demo', reasoningEffort: 'medium' }
      }))
    }
  })()
  return id
}

export function verifyIds(events: ThreadSnapshot['events'], first: number, length: number) {
  assert.equal(events.length, length, 'missing or extra event')
  for (let i = 0; i < length; i++) {
    const event = events[i]
    assert.ok(event.type === 'message')
    assert.equal(event.id, 'm' + (first + i), 'event sequence mismatch')
    assert.equal(event.text, 'Synthetic message ' + (first + i))
  }
}

function verifyPages(history: ThreadHistory, id: string) {
  let end = total
  while (end > 0) {
    const page = history.page(id, end, 50)
    assert.equal(page.total, total)
    const start = Math.max(0, end - 50)
    verifyIds(page.events, start, end - start)
    assert.equal(page.hasMore, start > 0)
    assert.equal(page.before, start || undefined)
    end = start
  }
}

function measureWindow(history: ThreadHistory, id: string, turns: number) {
  const start = performance.now()
  const window = history.readWindow(id, limit)
  const read = performance.now()
  const copy = structuredClone(window)
  const end = performance.now()
  verifyIds(copy.events, total - limit, limit)
  assert.equal(copy.page?.total, total)
  assert.equal(copy.turns?.length, turns)
  assert.equal(copy.turns?.at(-1)?.id, 't' + (turns - 1))
  return { readMs: read - start, cloneMs: end - read, bytes: Buffer.byteLength(JSON.stringify(copy)) }
}

async function requireHeadroom() {
  // Allow short-lived pressure to subside, without starting another batch.
  const floor = 2 * 1024 ** 3
  for (let retry = 0; freemem() < floor && retry < 10; retry++) {
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  assert.ok(freemem() >= floor, 'Low available memory, stopped before next batch')
}

// Same code in both lanes. Alternate the first lane to reveal order effects before comparing builds.
export async function runScale(run: string, full: boolean) {
  assert.ok(run && /^oxechat-scale-[a-z0-9_-]+$/.test(run))
  const dir = join('dist', run)
  console.log('Synthetic scale data:', dir)
  const warmups = full ? 30 : 3
  const pairs = full ? 300 : 12
  const info = {
    sha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    system: [platform(), release(), arch()], cpu: cpus()[0]?.model, ram: totalmem(), available: freemem(),
    node: process.version, electron: process.versions.electron, warmups, pairs, total, limit, started: new Date().toISOString()
  }
  const save = (key: string, data: unknown) => writeFileSync(join(dir, key + '.json'), JSON.stringify(data, null, 2) + '\n')
  save('environment', info)
  assert.ok(info.electron, 'Run via the Electron benchmark runner')
  const order = (i: number) => i % 2 ? ['B', 'A'] : ['A', 'B']
  await requireHeadroom()
  const db = openInMemoryDatabase()
  try {
    db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('ws', 'Bench', '/repo', '1x1', 'builtin-codex')").run()
    db.prepare("INSERT INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at) VALUES ('project', '/repo', '/repo', 'Bench', 1, 1)").run()
    const history = new ThreadHistory(db)
    for (const turns of [50, 5000]) {
      await requireHeadroom()
      const id = seed(db, turns)
      verifyPages(history, id)
      // Negative control on a disposable copy. Never edit the source database.
      const incomplete = history.readWindow(id, limit).events.slice()
      incomplete.splice(5, 1)
      assert.throws(() => verifyIds(incomplete, total - limit, limit), /missing/)
      const samples = []
      for (let i = -warmups; i < pairs; i++) {
        if (i > 0 && i % 50 === 0) {
          save('history-' + turns, samples)
          await requireHeadroom()
        }
        for (const lane of order(i)) {
          const metrics = measureWindow(history, id, turns)
          if (i >= 0) samples.push({ i, lane, ...metrics })
        }
      }
      save('history-' + turns, samples)
    }
  } finally { db.close() }
  const sizes = [50, 100, 250, 500]
  const samples = []
  for (let i = -warmups; i < pairs; i++) {
    if (i === -warmups || i % 10 === 0) {
      if (i > 0) save('tables', samples)
      await requireHeadroom()
    }
    const lanes = order(i).map(lane => ({ lane, split: createStreamingMarkdownSplitter() }))
    for (const n of sizes) {
      const source = header + rows.slice(0, n).join('')
      for (const { lane, split } of lanes) {
        const metrics = measureTable(split, source, n)
        if (i >= 0) samples.push({ i, lane, n, ...metrics })
      }
    }
  }
  save('tables', samples)
  save('components', { lossesDetected: 2, pagesChecked: 2 * Math.ceil(total / 50), finished: new Date().toISOString() })
}
