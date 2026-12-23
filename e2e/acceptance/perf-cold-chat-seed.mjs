// Seeds a migrated OXESpace database with a heavy OxeChat profile, for e2e/acceptance/PERF-cold-chat.spec.ts (OXE-551).
//
//   ELECTRON_RUN_AS_NODE=1 electron e2e/acceptance/perf-cold-chat-seed.mjs <db> <workspaceId> <rootPath> [threads] [long] [turns]
//
// Runs on Electron's Node (better-sqlite3 is built for Electron's ABI) and writes the rows ThreadHistory writes: indexed
// events with a revision, turns and thread metadata (scripts/memory-footprint-seed.mjs's schema). Unlike that seed, the
// answers are Markdown as agents write it (headings, lists, tables, code) and the long conversations carry large tool
// outputs. The `long` most recent conversations have `turns` turns; the others 4-20. Deterministic content.
import Database from 'better-sqlite3'

const [dbPath, workspaceId, rootPath, threadsArg = '50', longArg = '5', turnsArg = '300'] = process.argv.slice(2)
if (!dbPath || !workspaceId || !rootPath) throw new Error('usage: <db> <workspaceId> <rootPath> [threads] [long] [turns]')
const THREADS = Number(threadsArg), LONG = Number(longArg), TURNS = Number(turnsArg)

let state = 0x51c0ffe
const random = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 0x100000000 }
const pick = (list) => list[Math.floor(random() * list.length)]
const WORDS = ['function', 'const', 'return', 'import', 'export', 'thread', 'event', 'await', 'promise', 'render', 'state', 'async', 'handler', 'config', 'memory', 'buffer', 'stream', 'window', 'process', 'error', 'the', 'and', 'is', 'of', 'to']
const words = (n) => Array.from({ length: n }, () => pick(WORDS)).join(' ')
const plain = (bytes) => { let out = ''; while (out.length < bytes) out += pick(WORDS) + (random() < 0.12 ? '\n' : ' '); return out.slice(0, bytes) }

/** One answer as an agent writes it: paragraphs, a heading, a list, often a table and a code block. */
function markdown(bytes) {
  const parts = []
  let size = 0
  const push = (part) => { parts.push(part); size += part.length }
  while (size < bytes) {
    push(`${words(40 + Math.floor(random() * 60))}.`)
    if (random() < 0.5) push(`## ${words(4)}`)
    if (random() < 0.6) push(Array.from({ length: 3 + Math.floor(random() * 5) }, () => `- **${pick(WORDS)}**: ${words(12)} \`${pick(WORDS)}()\``).join('\n'))
    if (random() < 0.35) {
      const cols = 3 + Math.floor(random() * 3)
      const row = () => `| ${Array.from({ length: cols }, () => words(2)).join(' | ')} |`
      push([row(), `|${' --- |'.repeat(cols)}`, ...Array.from({ length: 4 + Math.floor(random() * 8) }, row)].join('\n'))
    }
    if (random() < 0.45) {
      const lines = Array.from({ length: 8 + Math.floor(random() * 25) }, (_, i) => `  const ${pick(WORDS)}${i} = await ${pick(WORDS)}(${pick(WORDS)}, ${i}) // ${words(4)}`)
      push(['```ts', `export async function ${pick(WORDS)}Handler() {`, ...lines, '}', '```'].join('\n'))
    }
  }
  return parts.join('\n\n')
}
/** Most answers 1-6 KB; one in ten 12-30 KB. */
const answerSize = () => random() < 0.1 ? 12_000 + Math.floor(random() * 18_000) : 1_000 + Math.floor(random() * 5_000)
/** Long tool outputs in the long conversations: most 2-10 KB, one in six 20-60 KB (test runs, builds, diffs). */
const toolSize = (long) => long && random() < 0.17 ? 20_000 + Math.floor(random() * 40_000) : 2_000 + Math.floor(random() * 8_000)

const db = new Database(dbPath)
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')
const now = Date.now()
const projectId = 'perf-cold-chat-project'
db.prepare('INSERT OR IGNORE INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(projectId, rootPath, rootPath, 'repo', now, now)
db.prepare('INSERT OR IGNORE INTO thread_project_contexts (project_id, root_path) VALUES (?, ?)').run(projectId, rootPath)

const insertThread = db.prepare('INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json, history_version, epoch, revision) VALUES (?, ?, ?, ?, ?, 1, ?, 1)')
const insertEvent = db.prepare('INSERT INTO conversation_events (thread_id, seq, turn_id, data_json, rev) VALUES (?, ?, ?, ?, 1)')
const insertTurn = db.prepare('INSERT INTO conversation_turns (thread_id, id, data_json) VALUES (?, ?, ?)')

let bytes = 0, events = 0
for (let t = 0; t < THREADS; t++) {
  const long = t < LONG
  const id = `perf-cold-chat-thread-${t}`
  const turns = long ? TURNS : 4 + Math.floor(random() * 17)
  const thread = { id, workspaceId, projectId, rootPath, provider: t % 3 === 2 ? 'codex' : 'claude', nativeSessionId: null,
    title: long ? `Long conversation ${t + 1}` : `Conversation ${t + 1}: ${words(4)}`, pinned: false, status: 'idle', lastTurnStatus: 'completed',
    createdAt: now - 86_400_000 * (t + 2), updatedAt: now - 600_000 * (t + 1), generation: 1, queue: [], connection: { state: 'closed', attempt: 0, changedAt: now } }
  db.transaction(() => {
    insertThread.run(id, workspaceId, projectId, JSON.stringify(thread), '[]', `epoch-${t}`)
    let seq = 0
    for (let turn = 0; turn < turns; turn++) {
      const turnId = `${id}-turn-${turn}`
      const at = now - 60_000 * (turns - turn)
      insertTurn.run(id, turnId, JSON.stringify({ id: turnId, sequence: turn + 1, status: 'completed', startedAt: at, completedAt: at + 30_000, configuration: {} }))
      const write = (event) => { const json = JSON.stringify(event); bytes += json.length; events++; insertEvent.run(id, seq++, turnId, json) }
      write({ type: 'message', id: turnId, role: 'user', text: plain(80 + Math.floor(random() * 600)) })
      const tools = long ? 1 + Math.floor(random() * 3) : Math.floor(random() * 2)
      for (let k = 0; k < tools; k++) write({ type: 'tool', id: `${id}-tool-${seq}`, name: pick(['commandExecution', 'fileRead', 'fileChange']), state: 'completed', detail: plain(100), output: plain(toolSize(long)), exitCode: 0, startedAt: at + 1000, completedAt: at + 4000, turnId })
      write({ type: 'message', id: `${id}-answer-${seq}`, role: 'assistant', text: markdown(answerSize()) })
      write({ type: 'completed', status: 'completed' })
    }
  })()
}
db.pragma('wal_checkpoint(TRUNCATE)')
db.close()
console.log(`seeded ${THREADS} threads (${LONG} of ${TURNS} turns), ${events} events, ${(bytes / 1048576).toFixed(1)} MiB of event JSON`)
