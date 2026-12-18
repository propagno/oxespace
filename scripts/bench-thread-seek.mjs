// Run under the project's Electron Node runtime or an ABI-compatible Node.
// File-backed synthetic data only. No access to installed profiles.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir, cpus } from 'node:os'
import { join } from 'node:path'
import { deepStrictEqual } from 'node:assert'
import Database from 'better-sqlite3'

const root = mkdtempSync(join(tmpdir(), 'oxe-seek-'))
const db = new Database(join(root, 'bench.db'))
try {
  const source = readFileSync(new URL('../electron/main/services/conversation/thread-history.ts', import.meta.url), 'utf8')
  const select = prefix => {
    const sql = source.split("'").find(s => s.startsWith(prefix))
    if (!sql) throw Error('Review the production delta query before benchmarking')
    return db.prepare(sql)
  }
  db.exec(`CREATE TABLE conversation_events(thread_id TEXT NOT NULL, seq INTEGER NOT NULL, turn_id TEXT,
    data_json TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(thread_id, seq));
    CREATE INDEX conversation_events_turn ON conversation_events(thread_id,turn_id,seq);
    CREATE INDEX conversation_events_type ON conversation_events(thread_id,json_extract(data_json,'$.type'),seq);
    CREATE INDEX conversation_events_rev ON conversation_events(thread_id,rev)`)
  db.pragma('cache_size = -4096')
  const total = 12500
  const put = db.prepare("INSERT INTO conversation_events(thread_id,seq,rev,data_json) VALUES ('t',?,?,?)")
  db.transaction(() => {
    for (let i = 0; i < total; i++) {
      const rev = (i * 31) % total
      put.run(i, rev, JSON.stringify({ id: i, text: 'ação '.repeat(245) }))
    }
  })()
  const old = db.prepare('SELECT seq, data_json FROM conversation_events WHERE thread_id = ? AND rev > ? ORDER BY seq LIMIT ?')
  const seek = select('SELECT seq, data_json FROM conversation_events WHERE thread_id = ? AND rev > ? ORDER BY rev')
  const overflow = select('SELECT 1 FROM conversation_events WHERE thread_id = ? AND rev > ? LIMIT 1 OFFSET')
  const plans = [old, seek, overflow].map(stmt => db.prepare('EXPLAIN QUERY PLAN ' + stmt.source)
    .all('t', total - 1, 501).map(row => row.detail))
  const warmup = 3, repetitions = 40
  console.log(JSON.stringify({ node: process.version, electron: process.versions.electron, os: process.platform,
    cpu: cpus()[0].model, plans, total, warmup, repetitions, cacheKiB: 4096 }))
  for (const count of [0, 1, 177, 499, 500, 501, total]) {
    const cursor = total - count - 1
    const samples = [[], []]
    for (let n = 0; n < warmup + repetitions; n++) {
      const results = []
      for (const mode of [n % 2, 1 - n % 2]) {
        const start = performance.now()
        const rows = mode && overflow.get('t', cursor, 500) ? null : (mode ? seek : old).all('t', cursor, 501)
        if (mode && rows) rows.sort((a, b) => a.seq - b.seq)
        results[mode] = rows && rows.length <= 500 ? rows : null
        if (n >= warmup) samples[mode].push(performance.now() - start)
      }
      deepStrictEqual(results[0], results[1])
    }
    const summary = samples.map(values => {
      const sorted = values.slice().sort((a, b) => a - b)
      const p = q => +sorted[Math.ceil(q * sorted.length) - 1].toFixed(3)
      return { p50: p(0.50), p95: p(0.95), max: p(1) }
    })
    console.log(JSON.stringify({ count, before: summary[0], after: summary[1], samples }))
  }
} finally {
  db.close()
  rmSync(root, { recursive: true, force: true })
}
