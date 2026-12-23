/**
 * Full-text index over the native Claude Code and Codex transcripts.
 *
 * It is a cache, not a source of truth: it lives in its own SQLite file, is
 * rebuilt from the transcripts whenever its schema version changes or the file
 * is unreadable, and never modifies a transcript. Indexing is incremental (a
 * file is re-read from its saved byte offset) and time-boxed per call so the
 * first scan of a large history cannot stall the main process.
 */
import Database from 'better-sqlite3'
import type { Database as DatabaseHandle } from 'better-sqlite3'
import { closeSync, fstatSync, openSync, readSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type {
  SessionSearchAgent,
  SessionSearchHit,
  SessionSearchInput,
  SessionSearchResult
} from '../../../../shared/types/session-search'
import { buildMatchLadder, parseSessionQuery } from './query'
import { LargeRecord } from './large-record'
import { parseTranscriptLine } from './transcript'

const SCHEMA_VERSION = 2
const CHUNK_BYTES = 64 * 1024
// Bound memory even for an unbroken JSONL record (e.g. an embedded binary).
const MAX_RECORD_BYTES = 8 * 1024 * 1024
const DEFAULT_BUDGET_MS = 4_000
const SESSION_ID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i

export interface TranscriptSource {
  agent: SessionSearchAgent
  path: string
  mtimeMs?: number
  size?: number
}

/** Claude: <root>/<project>/<session>.jsonl (one level; deeper dirs are subagents). Codex: <root>/YYYY/MM/DD/*.jsonl. */
export function discoverTranscripts(
  claudeProjectsRoot: string = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects'),
  codexSessionsRoot: string = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions')
): TranscriptSource[] {
  const found: TranscriptSource[] = []
  const list = (dir: string): string[] => {
    try {
      return readdirSync(dir)
    } catch {
      return []
    }
  }
  for (const project of list(claudeProjectsRoot)) {
    const dir = join(claudeProjectsRoot, project)
    for (const file of list(dir)) {
      if (file.endsWith('.jsonl')) found.push({ agent: 'claude', path: join(dir, file) })
    }
  }
  for (const year of list(codexSessionsRoot)) {
    for (const month of list(join(codexSessionsRoot, year))) {
      for (const day of list(join(codexSessionsRoot, year, month))) {
        const dir = join(codexSessionsRoot, year, month, day)
        for (const file of list(dir)) {
          if (file.endsWith('.jsonl')) found.push({ agent: 'codex', path: join(dir, file) })
        }
      }
    }
  }
  return found
}

// Only advance the durable offset at a newline. If the first record spans
// several blocks, join its bytes before decoding (UTF-8 can split anywhere).
function readBlock(fd: number, offset: number, end: number, large?: LargeRecord): { text: string; usable: number; large?: LargeRecord } {
  let position = large?.position ?? offset
  const chunks: Buffer[] = []
  while (position < end) {
    const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, end - position))
    const read = readSync(fd, chunk, 0, chunk.length, position)
    if (!read) break
    const data = chunk.subarray(0, read)
    const newline = !large && position === offset ? data.lastIndexOf(10) : data.indexOf(10)
    if (newline >= 0) {
      const usable = position + newline + 1 - offset
      if (large) {
        large.consume(data.subarray(0, newline))
        return { text: large.finish(), usable }
      }
      chunks.push(data.subarray(0, newline))
      return { text: (chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)).toString('utf8'), usable }
    }
    position += read
    if (large || position - offset >= MAX_RECORD_BYTES) {
      // Replay only this exceptional record in bounded slices. The first
      // pass's buffers can be released before any projection work begins.
      large?.consume(data)
      return { text: '', usable: 0, large: position < end ? large ?? new LargeRecord(offset) : undefined }
    }
    chunks.push(data)
  }
  return { text: '', usable: 0 }
}

interface FileRow {
  path: string
  size: number
  mtime_ms: number
  byte_offset: number
}

export class SessionSearchIndex {
  private db: DatabaseHandle
  private indexing = false
  readonly usesDefaultSources: boolean
  private readonly sources: () => TranscriptSource[]

  /**
   * @param filePath SQLite file, or `:memory:` in tests.
   * @param sources  Transcript discovery, injectable for tests.
   */
  constructor(
    private readonly filePath: string,
    sources?: () => TranscriptSource[]
  ) {
    this.usesDefaultSources = sources === undefined
    this.sources = sources ?? (() => discoverTranscripts())
    this.db = this.open()
    // Discovery is asynchronous. Do not serve cached hits from a different
    // provider home on the first query, even if its files still exist.
    if (this.usesDefaultSources) {
      try { this.pruneOtherRoots() }
      catch (error) { this.db.close(); throw error }
    }
  }

  private pruneOtherRoots(): void {
    const claude = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects')
    const codex = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions')
    const rows = this.db.prepare('SELECT path, agent FROM files').all() as TranscriptSource[]
    const obsolete = rows.filter(({ path, agent }) => {
      const parent = dirname(dirname(path))
      return agent === 'claude' ? parent !== claude : dirname(dirname(parent)) !== codex
    })
    if (!obsolete.length) return
    const paths = JSON.stringify(obsolete.map(row => row.path))
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM fts WHERE path IN (SELECT value FROM json_each(?))').run(paths)
      this.db.prepare('DELETE FROM files WHERE path IN (SELECT value FROM json_each(?))').run(paths)
    })()
  }

  private open(): DatabaseHandle {
    const attempt = (): DatabaseHandle => {
      const db = new Database(this.filePath)
      const version = db.pragma('user_version', { simple: true }) as number
      if (version === 1) {
        // Prior builds advanced past oversized records. Revisit only files
        // that could contain one, without touching the source transcripts.
        db.transaction(() => {
          db.prepare('DELETE FROM fts WHERE path IN (SELECT path FROM files WHERE size >= ?)').run(MAX_RECORD_BYTES)
          db.prepare('DELETE FROM files WHERE size >= ?').run(MAX_RECORD_BYTES)
          db.pragma('user_version = ' + SCHEMA_VERSION)
        })()
      } else if (version !== SCHEMA_VERSION) {
        if (version !== 0) {
          // Older/other schema: it is only a cache, so start clean.
          db.close()
          throw new SchemaMismatch()
        }
        db.exec(`
          CREATE TABLE files (
            path TEXT PRIMARY KEY, agent TEXT NOT NULL, session_id TEXT NOT NULL, cwd TEXT, title TEXT,
            started_at INTEGER, updated_at INTEGER NOT NULL, size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL,
            byte_offset INTEGER NOT NULL DEFAULT 0, messages INTEGER NOT NULL DEFAULT 0
          );
          CREATE VIRTUAL TABLE fts USING fts5(
            user_text, assistant_text, path UNINDEXED, ts UNINDEXED,
            tokenize = "unicode61 tokenchars '_.-/+'"
          );
          PRAGMA user_version = ${SCHEMA_VERSION};
        `)
      }
      return db
    }
    try {
      return attempt()
    } catch {
      if (this.filePath !== ':memory:') {
        for (const suffix of ['', '-wal', '-shm']) {
          try { unlinkSync(this.filePath + suffix) } catch { /* absent */ }
        }
      }
      return attempt()
    }
  }

  close(): void {
    this.pause()
    this.db.close()
  }

  get indexedSessions(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM files').get() as { n: number }).n
  }

  private pass?: Generator<void>

  pause(): void {
    // Committed byte offsets survive. Resume from a fresh inventory after idle.
    this.pass = undefined
  }

  /** Resume the same inventory between slices. A partial last line waits for a later scan. */
  refresh(budgetMs: number = DEFAULT_BUDGET_MS, prediscoveredSources?: TranscriptSource[]): boolean {
    if (this.indexing) return false
    this.indexing = true
    const deadline = performance.now() + budgetMs
    try {
      const pass = this.pass ??= this.scan(prediscoveredSources ?? this.sources())
      // One durable commit per slice instead of a disk sync for each tiny file.
      // On rollback discard the generator too, so a retry reloads committed offsets.
      return this.db.transaction(() => {
        do {
          if (pass.next().done) {
            this.pass = undefined
            return true
          }
        } while (performance.now() < deadline)
        return false
      })()
    } catch (error) {
      this.pass = undefined
      throw error
    } finally {
      this.indexing = false
    }
  }

  private *scan(sources: TranscriptSource[]): Generator<void> {
    const known = new Map<string, FileRow>()
    for (const row of this.db.prepare('SELECT path, size, mtime_ms, byte_offset FROM files').all() as FileRow[]) known.set(row.path, row)
    const pending: Array<{ source: TranscriptSource; size: number; mtimeMs: number; row?: FileRow }> = []
    // An inventory may repeat a path. Only schedule its first occurrence,
    // even when the file had no durable cursor before this pass.
    const scheduled = new Set<string>()
    for (const source of sources) {
      if (scheduled.has(source.path)) continue
      scheduled.add(source.path)
      const row = known.get(source.path)
      known.delete(source.path)
      try {
        const { size, mtimeMs } = source.size !== undefined && source.mtimeMs !== undefined
          ? { size: source.size, mtimeMs: source.mtimeMs } : statSync(source.path)
        if (!row || row.size !== size || Math.floor(row.mtime_ms) !== Math.floor(mtimeMs) || row.byte_offset < size) {
          pending.push({ source, size, mtimeMs, row })
        }
      } catch { /* A temporarily unavailable source retains its last good index. */ }
    }
    // Discovery may have returned only a partial listing. Confirm absence before pruning.
    for (const path of known.keys()) {
      try { statSync(path); continue }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') continue }
      this.db.transaction(() => {
        this.db.prepare('DELETE FROM fts WHERE path = ?').run(path)
        this.db.prepare('DELETE FROM files WHERE path = ?').run(path)
      })()
      yield
    }
    let round = pending.sort((a, b) => b.mtimeMs - a.mtimeMs)
    while (round.length) {
      const next: typeof round = []
      for (const job of round) {
        const { source, size, mtimeMs, row } = job
        let result = this.indexFile(source, size, mtimeMs, row)
        // Only one projection buffer can be alive across time slices, even
        // if thousands of transcripts contain large attachments.
        while (result?.large) {
          yield
          result = this.indexFile(source, size, mtimeMs, row, result.large)
        }
        if (result) {
          if (result.offset !== undefined) job.row = { path: source.path, size, mtime_ms: mtimeMs, byte_offset: result.offset }
          next.push(job)
        }
        yield
      }
      round = next
    }
  }

  private indexFile(source: TranscriptSource, size: number, mtimeMs: number, row?: FileRow, large?: LargeRecord):
    { offset?: number; large?: LargeRecord } | undefined {
    const restart = !row || size < row.size || (size === row.size && Math.floor(row.mtime_ms) !== Math.floor(mtimeMs))
    let offset = !row || restart ? 0 : row.byte_offset

    let fd: number
    try { fd = openSync(source.path, 'r') } catch { return }
    try {
      // A moving file is reconciled against fresh metadata on the next discovery.
      const end = Math.min(size, fstatSync(fd).size)
      if (end < size) return
      const block = readBlock(fd, offset, end, large)
      if (block.large) return { large: block.large }
      const { text, usable } = block
      if (!usable && !restart) return
      // FTS rows and their file cursor commit atomically. A new path has
      // nothing to clear, and filtering the UNINDEXED path scans all FTS rows.
      const replace = restart && !!row
      if (restart) row = undefined

      const insert = this.db.prepare('INSERT INTO fts (user_text, assistant_text, path, ts) VALUES (?, ?, ?, ?)')
      let sessionId = row ? (this.db.prepare('SELECT session_id FROM files WHERE path = ?').get(source.path) as { session_id: string }).session_id : null
      let cwd: string | null = null
      let title: string | null = null
      let startedAt: number | null = null
      let added = 0
      if (row) {
        const prev = this.db.prepare('SELECT cwd, title, started_at FROM files WHERE path = ?').get(source.path) as {
          cwd: string | null; title: string | null; started_at: number | null
        }
        cwd = prev.cwd
        title = prev.title
        startedAt = prev.started_at
      }

      this.db.transaction(() => {
        if (replace) this.db.prepare('DELETE FROM fts WHERE path = ?').run(source.path)
        for (const line of text.split('\n')) {
          const parsed = parseTranscriptLine(source.agent, line)
          if (!parsed) continue
          sessionId ??= parsed.sessionId
          cwd ??= parsed.cwd
          const message = parsed.message
          if (!message) continue
          if (message.role === 'user') title ??= message.text.replace(/\s+/g, ' ').slice(0, 120)
          startedAt ??= message.at
          insert.run(message.role === 'user' ? message.text : null, message.role === 'assistant' ? message.text : null, source.path, message.at ?? mtimeMs)
          added += 1
        }
        offset += usable
        const idFromName = basename(source.path).match(SESSION_ID)?.[1] ?? basename(source.path, '.jsonl')
        this.db
          .prepare(
            `INSERT INTO files (path, agent, session_id, cwd, title, started_at, updated_at, size, mtime_ms, byte_offset, messages)
             VALUES (@path, @agent, @sessionId, @cwd, @title, @startedAt, @updatedAt, @size, @mtimeMs, @offset, @added)
             ON CONFLICT(path) DO UPDATE SET session_id = excluded.session_id, cwd = excluded.cwd, title = excluded.title,
               started_at = excluded.started_at, updated_at = excluded.updated_at, size = excluded.size,
               mtime_ms = excluded.mtime_ms, byte_offset = excluded.byte_offset,
               messages = ${restart ? 'excluded.messages' : 'files.messages + excluded.messages'}`
          )
          .run({
            path: source.path,
            agent: source.agent,
            sessionId: sessionId ?? idFromName,
            cwd,
            title,
            startedAt,
            updatedAt: Math.floor(mtimeMs),
            size,
            mtimeMs,
            offset,
            added
          })
      })()
      if (usable > 0 && offset < end) return { offset }
    } finally {
      closeSync(fd)
    }
  }

  search(input: SessionSearchInput): SessionSearchResult {
    const parsed = parseSessionQuery(input.query)
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 100)
    const empty: SessionSearchResult = { hits: [], mode: 'none', indexedSessions: this.indexedSessions, indexing: this.indexing }
    if (parsed.terms.length === 0) return empty

    const cwdPrefix = input.cwd ? input.cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : null
    const select = this.db.prepare(
      `SELECT f.agent AS agent, f.session_id AS sessionId, f.title AS title, f.cwd AS cwd,
              f.updated_at AS updatedAt, f.messages AS messages,
              snippet(fts, -1, '[', ']', '…', 14) AS snippet,
              CASE WHEN fts.user_text IS NOT NULL THEN 'user' ELSE 'assistant' END AS role,
              bm25(fts, 3.0, 2.0) AS rank
         FROM fts JOIN files f ON f.path = fts.path
        WHERE fts MATCH ? ${input.agent ? 'AND f.agent = @agent' : ''}
        ORDER BY rank LIMIT 300`
    )

    for (const { mode, match } of buildMatchLadder(parsed.terms)) {
      let rows: Array<Omit<SessionSearchHit, 'resumeCommand' | 'messageCount'> & { messages: number; rank: number }>
      try {
        rows = (input.agent ? select.all(match, { agent: input.agent }) : select.all(match)) as typeof rows
      } catch {
        continue
      }
      const seen = new Set<string>()
      const hits: SessionSearchHit[] = []
      for (const row of rows) {
        const key = `${row.agent}:${row.sessionId}`
        if (seen.has(key)) continue
        const cwd = row.cwd ? row.cwd.replace(/\\/g, '/').toLowerCase() : ''
        if (cwdPrefix && !(cwd === cwdPrefix || cwd.startsWith(cwdPrefix + '/'))) continue
        if (parsed.scopes.some((s) => !cwd.includes(s.replace(/\\/g, '/').toLowerCase()))) continue
        seen.add(key)
        hits.push({
          agent: row.agent,
          sessionId: row.sessionId,
          title: row.title,
          cwd: row.cwd,
          updatedAt: row.updatedAt,
          messageCount: row.messages,
          snippet: row.snippet,
          role: row.role,
          resumeCommand: row.agent === 'claude' ? `claude --resume ${row.sessionId}` : `codex resume ${row.sessionId}`
        })
        if (hits.length >= limit) break
      }
      if (hits.length > 0) return { hits, mode, indexedSessions: this.indexedSessions, indexing: this.indexing }
    }
    return empty
  }
}

class SchemaMismatch extends Error {}

/**
 * Keeps an index current without ever blocking the main process for long: work
 * is done in short slices separated by timer turns, and a completed scan is
 * not repeated more often than `minIntervalMs`.
 */
export class SessionSearchService {
  private running = false
  private lastCompleteAt = 0
  private timer?: NodeJS.Timeout
  private continuation?: NodeJS.Immediate
  private closed = false
  private activeUntil = 0

  constructor(
    private readonly index: SessionSearchIndex,
    private readonly options: { dedicatedWorker?: boolean; sliceMs?: number; minIntervalMs?: number; discover?: () => Promise<TranscriptSource[] | undefined> } = {}
  ) {}

  search(input: SessionSearchInput): SessionSearchResult {
    this.kick(input.progressive)
    const result = this.index.search(input)
    return { ...result, indexing: this.running }
  }

  /** Schedule at most one shared pass, even while discovery is outstanding. */
  kick(progressive = false): void {
    // Only progressive clients renew interest. Legacy one-shot searches still complete.
    const now = Date.now()
    const deadline = progressive ? now + 4_000 : Infinity
    this.activeUntil = this.running ? Math.max(this.activeUntil, deadline) : deadline
    const minInterval = this.options.minIntervalMs ?? 15_000
    if (this.closed || this.running || Date.now() - this.lastCompleteAt < minInterval) return
    this.running = true
    const runSlices = (prediscovered?: TranscriptSource[]): void => {
      if (this.closed) return
      const cached = prediscovered
      const step = (): void => {
        if (Date.now() > this.activeUntil) {
          this.index.pause()
          this.running = false
          return
        }
        let done: boolean
        try {
          done = this.index.refresh(this.options.sliceMs ?? 12, cached)
        } catch {
          this.running = false
          return
        }
        if (done) {
          this.running = false
          this.lastCompleteAt = Date.now()
        } else if (this.options.dedicatedWorker) {
          // Give queued queries and shutdown a turn between bounded slices.
          // A fixed timer here leaves the dedicated worker idle on every slice.
          this.continuation = setImmediate(step)
        } else {
          this.timer = setTimeout(step, 10).unref()
        }
      }
      this.timer = setTimeout(step, 0).unref()
    }
    if (this.index.usesDefaultSources && this.options.discover) {
      void this.options.discover()
        .then(sources => runSlices(sources))
        .catch(() => runSlices(undefined))
    } else {
      runSlices(undefined)
    }
  }

  close(): void {
    this.closed = true
    clearTimeout(this.timer)
    clearImmediate(this.continuation)
    this.index.close()
  }
}
