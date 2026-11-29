/**
 * OXE-548 · The bounded JSON-lines files behind the runtime log (runtime.N.jsonl) and the performance journal
 * (performance.N.jsonl): three files of `fileBytes`, newest in `.0`, lines older than `retentionMs` dropped.
 *
 * Before, every line was an existsSync + statSync + appendFileSync on the main process, and every minute (runtime) or
 * five (performance) a prune read all three files (up to 1.5 MB) and parsed each line, also synchronously. On Windows
 * with a slow or scanned disk that is the main loop held for as long as the disk takes. In `async` mode the lines
 * queue and one writer appends them in order, a batch at a time, with the rotation decided from a size it keeps; the
 * prune runs in the same queue, so nothing overtakes anything, and it reads a file whole only when its first line is
 * past the retention (lines are appended in time order). Quit writes what is left synchronously, at once. `sync` mode is the earlier behaviour, kept for the classes' own tests and short-lived tools.
 *
 * The file system calls are the caller's (`fs`), so this module holds no `node:fs` import of its own.
 */
import { join } from 'node:path'

type Fs = typeof import('node:fs')

export interface JsonlRingOptions {
  directory: string
  /** `runtime` gives runtime.0.jsonl, runtime.1.jsonl, runtime.2.jsonl. */
  prefix: string
  fileBytes: number
  retentionMs: number
  now: () => number
  fs: Fs
  /** Queue the writes off the main loop (the app), or write each line at once (tests, the classes' sync contract). */
  mode: 'async' | 'sync'
}

const FILES = 3
const HEAD_BYTES = 4096
const AT = /"at":(-?\d+(?:\.\d+)?)/

/** The `at` of a written line, or null when it has none. */
function atOf(line: string): number | null {
  const match = AT.exec(line)
  return match ? Number(match[1]) : null
}

export class JsonlRing {
  private disabledFlag = false
  private pending: string[] = []
  /** The batch the writer took and has not finished: export adds it when it has not reached the disk yet. */
  private inflight = ''
  private busy = false
  private scheduled = false
  private pruneWanted = false
  private size0: number | null = null
  private made = false
  private closed = false
  private idleWaiters: Array<() => void> = []

  constructor(private readonly options: JsonlRingOptions) {
    if (options.mode === 'sync') {
      try { options.fs.mkdirSync(options.directory, { recursive: true, mode: 0o700 }); this.pruneSync() } catch { this.disabledFlag = true }
      return
    }
    // The first prune runs with the first line: nothing is scheduled until there is something to write.
    this.pruneWanted = true
  }

  get disabled(): boolean { return this.disabledFlag }

  path(index: number): string { return join(this.options.directory, `${this.options.prefix}.${index}.jsonl`) }

  /** Adds one line (with its newline). Never throws. */
  append(line: string): void {
    if (this.disabledFlag) return
    if (this.options.mode === 'sync' || this.closed) { this.writeLinesSync([line]); return }
    this.pending.push(line)
    this.schedule()
  }

  /** Drops expired lines and files over the cap; queued behind the lines already appended. */
  maintain(): void {
    if (this.disabledFlag) return
    if (this.options.mode === 'sync') { try { this.pruneSync() } catch { this.disabledFlag = true } return }
    if (this.closed) return
    this.pruneWanted = true
    this.schedule()
  }

  /** Every line, oldest first, including those still queued; null when the files cannot be read. Synchronous: an export the person asked for. */
  read(): string | null {
    const { fs } = this.options
    let text: string
    try { text = [2, 1, 0].filter(index => fs.existsSync(this.path(index))).map(index => fs.readFileSync(this.path(index), 'utf8')).join('') } catch { return null }
    if (this.inflight && !text.endsWith(this.inflight)) text += this.inflight
    return text + this.pending.join('')
  }

  /** On quit: from now on lines are written at once, and what is queued is written now. */
  close(): void {
    this.closed = true
    // Even with a batch in flight: the process may end before that batch's callback, and the last lines (app-stop, a
    // window's repeats) must reach the disk. Both appends land whole; only their order can swap, at quit.
    if (this.options.mode === 'sync' || !this.pending.length) return
    const lines = this.pending
    this.pending = []
    this.writeLinesSync(lines)
  }

  /** Resolves once the queue is empty (tests, and an export that wants the disk current). */
  idle(): Promise<void> {
    const working = this.busy || this.scheduled || this.pending.length > 0 || (this.pruneWanted && !this.closed)
    if (this.disabledFlag || !working) return Promise.resolve()
    const waiting = new Promise<void>(resolve => this.idleWaiters.push(resolve))
    if (this.pruneWanted && !this.closed) this.schedule() // the first prune, still waiting for a line
    return waiting
  }

  private schedule(): void {
    if (this.scheduled || this.busy) return
    this.scheduled = true
    // A macrotask: every line of this turn, and of the microtasks after it, goes in one batch.
    setImmediate(() => { this.scheduled = false; void this.drain() })
  }

  private async drain(): Promise<void> {
    if (this.busy) return
    this.busy = true
    const { fs } = this.options
    try {
      if (!this.made) { await fs.promises.mkdir(this.options.directory, { recursive: true, mode: 0o700 }); this.made = true }
      while (!this.disabledFlag) {
        if (this.pruneWanted) { this.pruneWanted = false; await this.pruneAsync(); continue }
        if (!this.pending.length) break
        const lines = this.pending
        this.pending = []
        this.inflight = lines.join('')
        await this.writeLinesAsync(lines)
        this.inflight = ''
      }
    } catch {
      this.disabledFlag = true // a full or missing disk never loops or fails the work being logged
      this.pending = []
    } finally {
      this.inflight = ''
      this.busy = false
      if (this.closed && this.pending.length && !this.disabledFlag) { const lines = this.pending; this.pending = []; this.writeLinesSync(lines) }
      if (this.disabledFlag) { this.pending = []; this.pruneWanted = false }
      if (!this.pending.length && !this.pruneWanted) for (const resolve of this.idleWaiters.splice(0)) resolve()
      else this.schedule()
    }
  }

  private async writeLinesAsync(lines: readonly string[]): Promise<void> {
    const { fs, fileBytes } = this.options
    if (this.size0 === null) this.size0 = await fs.promises.stat(this.path(0)).then(stat => stat.size, () => 0)
    let chunk = '', chunkBytes = 0
    for (const line of lines) {
      const bytes = Buffer.byteLength(line)
      if (this.size0 + chunkBytes + bytes > fileBytes) {
        if (chunk) { await fs.promises.appendFile(this.path(0), chunk, { mode: 0o600 }); chunk = ''; chunkBytes = 0 }
        await this.rotateAsync()
        this.size0 = 0
      }
      chunk += line; chunkBytes += bytes
    }
    if (chunk) { await fs.promises.appendFile(this.path(0), chunk, { mode: 0o600 }); this.size0 += chunkBytes }
  }

  private async rotateAsync(): Promise<void> {
    const { promises } = this.options.fs
    await promises.rm(this.path(2), { force: true })
    await promises.rename(this.path(1), this.path(2)).catch((error: NodeJS.ErrnoException) => { if (error?.code !== 'ENOENT') throw error })
    await promises.rename(this.path(0), this.path(1)).catch((error: NodeJS.ErrnoException) => { if (error?.code !== 'ENOENT') throw error })
  }

  private async pruneAsync(): Promise<void> {
    const { fs, fileBytes, retentionMs, now } = this.options
    for (let index = 0; index < FILES; index++) {
      const path = this.path(index)
      const stat = await fs.promises.stat(path).catch(() => null)
      if (!stat) continue
      const oldest = now() - retentionMs
      if (stat.size > fileBytes || now() - stat.mtimeMs > retentionMs) { await fs.promises.rm(path, { force: true }); continue }
      // Lines are appended in time order: a recent first line means a recent file, read no further.
      const head = await readHead(fs, path)
      const firstAt = atOf(head.slice(0, head.indexOf('\n') >= 0 ? head.indexOf('\n') : head.length))
      if (firstAt !== null && firstAt >= oldest) continue
      const original = await fs.promises.readFile(path, 'utf8')
      const retained = keepRecent(original, oldest)
      if (!retained) await fs.promises.rm(path, { force: true })
      else if (retained + '\n' !== original) await fs.promises.writeFile(path, retained + '\n', { mode: 0o600 })
    }
    this.size0 = null
  }

  private pruneSync(): void {
    const { fs, fileBytes, retentionMs, now } = this.options
    for (let index = 0; index < FILES; index++) if (fs.existsSync(this.path(index))) {
      const stat = fs.statSync(this.path(index))
      if (stat.size > fileBytes || now() - stat.mtimeMs > retentionMs) { fs.rmSync(this.path(index)); continue }
      // Active files can span more than seven days even when their mtime is recent.
      const original = fs.readFileSync(this.path(index), 'utf8')
      const retained = keepRecent(original, now() - retentionMs)
      if (!retained) fs.rmSync(this.path(index))
      else if (retained + '\n' !== original) fs.writeFileSync(this.path(index), retained + '\n', { mode: 0o600 })
    }
    this.size0 = null
  }

  private writeLinesSync(lines: readonly string[]): void {
    const { fs, fileBytes } = this.options
    try {
      for (const line of lines) {
        if ((fs.existsSync(this.path(0)) ? fs.statSync(this.path(0)).size : 0) + Buffer.byteLength(line) > fileBytes) {
          fs.rmSync(this.path(2), { force: true })
          if (fs.existsSync(this.path(1))) fs.renameSync(this.path(1), this.path(2))
          if (fs.existsSync(this.path(0))) fs.renameSync(this.path(0), this.path(1))
        }
        fs.appendFileSync(this.path(0), line, { mode: 0o600 })
      }
      this.size0 = null
    } catch { this.disabledFlag = true } // ENOSPC must never cause a logging loop or fail agent work.
  }
}

/** The lines whose `at` is at or after `oldest`, joined; a line without one is dropped. */
function keepRecent(text: string, oldest: number): string {
  return text.split('\n').filter(line => {
    try { return Number(JSON.parse(line).at) >= oldest } catch { return false }
  }).join('\n')
}

async function readHead(fs: Fs, path: string): Promise<string> {
  const handle = await fs.promises.open(path, 'r')
  try {
    const buffer = Buffer.alloc(HEAD_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}
