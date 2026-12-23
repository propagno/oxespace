import { randomUUID } from 'node:crypto'
import { mkdirSync, promises as fsp, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  DIAGNOSTICS_INCIDENT_CODES, DIAGNOSTICS_LIMITS, type DiagnosticsIncident, type DiagnosticsIncidentCode
} from '../../../../shared/types/diagnostics'
import type { IncidentRecorder } from './incident-sink'

/**
 * The incident journal (B8.3): one JSON file in userData. The same code, area and subject add to `count` and move
 * `lastAt`. Kept 30 days, 500 kinds and 256 KiB at most; written to a temporary file and renamed, so a failed write
 * leaves the previous journal whole. An unreadable file starts over and says so with `incident.app.journalReset`.
 */
export interface JournalIo {
  readFileSync(path: string, encoding: 'utf8'): string
  writeFileSync(path: string, data: string, options: { encoding: 'utf8'; mode: number; flag: string }): void
  renameSync(from: string, to: string): void
  rmSync(path: string, options: { force: true }): void
  mkdirSync(path: string, options: { recursive: true; mode: number }): unknown
}

export interface JournalOptions {
  now?: () => number
  io?: JournalIo
  /** Called after a change with the number of kinds; the IPC broadcasts it. */
  onChanged?: (count: number) => void
  /** Milliseconds a change waits before it is written, so a burst is one write. 0 writes at once. */
  writeDelayMs?: number
  maxIncidents?: number
  maxBytes?: number
  retentionMs?: number
  /** The journal's text, already read (IncidentJournal.open); null when there is none. Skips the synchronous read. */
  text?: string | null
  /**
   * OXE-548: the delayed write (a burst's one write) goes through fs.promises, off the main loop; `flush()` (quit,
   * writeDelayMs 0) still writes at once. A write started before a newer one never lands after it.
   */
  asyncWrites?: boolean
}

const SUBJECT = /^[0-9a-f]{8}$/
const nodeIo: JournalIo = { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync }

export class IncidentJournal implements IncidentRecorder {
  private incidents: DiagnosticsIncident[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private dirty = false
  private readonly now: () => number
  private readonly io: JournalIo
  private readonly limits: { max: number; bytes: number; retention: number }
  private writing = false
  private generation = 0

  /** The app's journal: read without blocking the main loop, written the same way after each burst. */
  static async open(file: string, options: Omit<JournalOptions, 'text' | 'asyncWrites'> = {}): Promise<IncidentJournal> {
    const text = await fsp.readFile(file, 'utf8').catch(() => null)
    return new IncidentJournal(file, { ...options, text, asyncWrites: true })
  }

  constructor(private readonly file: string, private readonly options: JournalOptions = {}) {
    this.now = options.now ?? Date.now
    this.io = options.io ?? nodeIo
    this.limits = {
      max: options.maxIncidents ?? DIAGNOSTICS_LIMITS.maxIncidents,
      bytes: options.maxBytes ?? DIAGNOSTICS_LIMITS.maxJournalBytes,
      retention: options.retentionMs ?? DIAGNOSTICS_LIMITS.incidentRetentionMs
    }
    this.load()
  }

  record(code: DiagnosticsIncidentCode, subject?: string): void {
    if (!Object.hasOwn(DIAGNOSTICS_INCIDENT_CODES, code)) return
    const safeSubject = subject !== undefined && SUBJECT.test(subject) ? subject : undefined
    const at = this.now()
    const existing = this.incidents.find(item => item.code === code && item.subject === safeSubject)
    if (existing) { existing.count = Math.min(existing.count + 1, Number.MAX_SAFE_INTEGER); existing.lastAt = Math.max(existing.lastAt, at) }
    else this.incidents.push({ id: randomUUID(), code, area: DIAGNOSTICS_INCIDENT_CODES[code], firstAt: at, lastAt: at, count: 1, ...(safeSubject ? { subject: safeSubject } : {}) })
    this.changed()
  }

  /** Newest first; `since` keeps kinds seen at or after it. */
  list(input: { since?: number; limit?: number } = {}): DiagnosticsIncident[] {
    this.prune(false)
    const since = input.since ?? 0
    const limit = Math.min(Math.max(1, input.limit ?? DIAGNOSTICS_LIMITS.maxIncidentsPage), DIAGNOSTICS_LIMITS.maxIncidentsPage)
    return this.incidents.filter(item => item.lastAt >= since).sort((a, b) => b.lastAt - a.lastAt).slice(0, limit).map(item => ({ ...item }))
  }

  clear(): void {
    this.incidents = []
    this.changed()
  }

  get count(): number { return this.incidents.length }

  /** Writes a pending change now (on quit, and in tests). */
  flush(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.dirty) return
    this.dirty = false
    this.prune(true)
    this.generation++ // a write still in flight is older than this one and must not land after it
    this.write()
  }

  private changed(): void {
    this.prune(false)
    this.dirty = true
    try { this.options.onChanged?.(this.incidents.length) } catch { /* a window that went away */ }
    const delay = this.options.writeDelayMs ?? 1000
    if (delay <= 0) { this.flush(); return }
    this.arm(delay)
  }

  private arm(delay: number): void {
    if (this.timer) return
    this.timer = setTimeout(() => { if (this.options.asyncWrites) void this.flushAsync(); else this.flush() }, delay)
    this.timer.unref?.()
  }

  /** The delayed write, off the main loop: one at a time, re-armed when more changed meanwhile. */
  private async flushAsync(): Promise<void> {
    this.timer = undefined
    if (!this.dirty) return
    if (this.writing) { this.arm(this.options.writeDelayMs ?? 1000); return }
    this.dirty = false
    this.prune(true)
    const text = serialize(this.incidents)
    const generation = ++this.generation
    const temporary = `${this.file}.${randomUUID().slice(0, 8)}.tmp`
    this.writing = true
    try {
      await fsp.mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
      await fsp.writeFile(temporary, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      if (generation !== this.generation) { await fsp.rm(temporary, { force: true }); return } // flush() wrote a newer one
      await fsp.rename(temporary, this.file)
    } catch {
      await fsp.rm(temporary, { force: true }).catch(() => undefined)
      this.dirty = true
    } finally {
      this.writing = false
      if (this.dirty) this.arm(this.options.writeDelayMs ?? 1000)
    }
  }

  private load(): void {
    let text: string
    if (this.options.text !== undefined) {
      if (this.options.text === null) return
      text = this.options.text
    } else {
      try { text = this.io.readFileSync(this.file, 'utf8') } catch { return } // no journal yet
    }
    const parsed = parseJournal(text)
    if (parsed) { this.incidents = parsed; this.prune(true); return }
    this.incidents = []
    this.record('incident.app.journalReset')
  }

  /**
   * Retention and count on every change; the byte cap (`bytes`) where it matters, before a write and on read. The cap
   * is one serialization and a subtraction per dropped kind, not a serialization per kind (OXE-548).
   */
  private prune(bytes = true): void {
    const oldest = this.now() - this.limits.retention
    let kept = this.incidents.filter(item => item.lastAt >= oldest)
    if (kept.length > this.limits.max) kept = kept.sort((a, b) => b.lastAt - a.lastAt).slice(0, this.limits.max)
    if (bytes && kept.length) {
      let size = Buffer.byteLength(serialize(kept))
      if (size > this.limits.bytes) {
        kept = kept.sort((a, b) => b.lastAt - a.lastAt)
        while (kept.length && size > this.limits.bytes) {
          const dropped = kept.pop()!
          // The kind's own JSON, and the comma between it and the one before (none when it was the only one).
          size -= Buffer.byteLength(JSON.stringify(dropped)) + (kept.length ? 1 : 0)
        }
      }
    }
    this.incidents = kept
  }

  private write(): void {
    const temporary = `${this.file}.${randomUUID().slice(0, 8)}.tmp`
    try {
      this.io.mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
      this.io.writeFileSync(temporary, serialize(this.incidents), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      this.io.renameSync(temporary, this.file)
    } catch {
      // Disk full or locked: the previous journal stays as it was, and the change waits for the next write.
      try { this.io.rmSync(temporary, { force: true }) } catch { /* nothing more to do */ }
      this.dirty = true
    }
  }
}

function serialize(incidents: DiagnosticsIncident[]): string {
  return JSON.stringify({ version: 1, incidents })
}

/** The stored journal, or null when anything in it is not what this code writes. */
export function parseJournal(text: string): DiagnosticsIncident[] | null {
  let value: unknown
  try { value = JSON.parse(text) } catch { return null }
  if (!value || typeof value !== 'object' || (value as { version?: unknown }).version !== 1) return null
  const list = (value as { incidents?: unknown }).incidents
  if (!Array.isArray(list)) return null
  const result: DiagnosticsIncident[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') return null
    const { id, code, area, firstAt, lastAt, count, subject } = item as Record<string, unknown>
    if (typeof id !== 'string' || !/^[0-9a-f-]{8,36}$/.test(id)) return null
    if (typeof code !== 'string' || !Object.hasOwn(DIAGNOSTICS_INCIDENT_CODES, code)) return null
    if (area !== DIAGNOSTICS_INCIDENT_CODES[code as DiagnosticsIncidentCode]) return null
    if (![firstAt, lastAt, count].every(number => typeof number === 'number' && Number.isSafeInteger(number) && number >= 0)) return null
    if (subject !== undefined && (typeof subject !== 'string' || !SUBJECT.test(subject))) return null
    result.push({ id, code: code as DiagnosticsIncidentCode, area: area as DiagnosticsIncident['area'], firstAt: firstAt as number, lastAt: lastAt as number, count: count as number, ...(subject ? { subject: subject as string } : {}) })
  }
  return result
}
