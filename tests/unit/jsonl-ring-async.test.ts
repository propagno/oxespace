// @vitest-environment node
/**
 * OXE-548 · The runtime log and the performance journal no longer write on the main loop: in the app their lines queue
 * and one writer appends them in order through fs.promises, rotating within three files, and the prune runs in the
 * same queue and reads a file whole only when its first line is past the retention.
 */
import * as fs from 'node:fs'
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JsonlRing } from '../../electron/main/services/diagnostics/jsonl-ring'
import { RuntimeDiagnostics } from '../../electron/main/services/runtime-diagnostics'
import { PerfJournal } from '../../electron/main/services/perf/perf-journal'
import { removeTempDir } from '../helpers/removeTempDir'

const DAY = 86_400_000
const roots: string[] = []
const fixture = (): string => { const root = mkdtempSync(join(tmpdir(), 'oxe-ring-')); roots.push(root); return root }
afterEach(() => { for (const root of roots.splice(0)) removeTempDir(root) })

/** The real fs, with every synchronous call counted, so a test can say the queue never used one. */
function countingFs() {
  const sync: string[] = []
  const wrapped: Record<string, unknown> = { ...fs, promises: fs.promises }
  for (const name of ['appendFileSync', 'writeFileSync', 'readFileSync', 'statSync', 'existsSync', 'renameSync', 'rmSync', 'mkdirSync'] as const) {
    const real = fs[name] as (...args: unknown[]) => unknown
    wrapped[name] = (...args: unknown[]) => { sync.push(name); return real(...args) }
  }
  return { fs: wrapped as unknown as typeof fs, sync }
}

const line = (at: number, n: number): string => JSON.stringify({ at, n }) + '\n'

describe('the queued JSON-lines ring', () => {
  it('appends in order off the main loop: no synchronous call, and nothing on disk until the queue runs', async () => {
    const dir = fixture(), { fs: counted, sync } = countingFs()
    const ring = new JsonlRing({ directory: dir, prefix: 'runtime', fileBytes: 512 * 1024, retentionMs: 7 * DAY, now: Date.now, fs: counted, mode: 'async' })
    const now = Date.now()
    for (let n = 0; n < 500; n++) ring.append(line(now, n))
    expect(fs.existsSync(join(dir, 'runtime.0.jsonl'))).toBe(false)
    expect(ring.read()).toContain('"n":499') // queued lines are part of an export
    await ring.idle()
    const rows = readFileSync(join(dir, 'runtime.0.jsonl'), 'utf8').trim().split('\n').map(text => JSON.parse(text).n)
    expect(rows).toEqual(Array.from({ length: 500 }, (_, n) => n))
    expect(sync.filter(name => name !== 'existsSync' && name !== 'readFileSync')).toEqual([])
  })

  it('rotates within three files of the cap, oldest dropped, and keeps the order across them', async () => {
    const dir = fixture()
    const ring = new JsonlRing({ directory: dir, prefix: 'runtime', fileBytes: 1024, retentionMs: 7 * DAY, now: Date.now, fs, mode: 'async' })
    const now = Date.now()
    for (let n = 0; n < 300; n++) ring.append(line(now, n))
    await ring.idle()
    const files = readdirSync(dir).sort()
    expect(files).toEqual(['runtime.0.jsonl', 'runtime.1.jsonl', 'runtime.2.jsonl'])
    for (const file of files) expect(statSync(join(dir, file)).size).toBeLessThanOrEqual(1024)
    const rows = [2, 1, 0].flatMap(index => readFileSync(join(dir, `runtime.${index}.jsonl`), 'utf8').trim().split('\n')).map(text => JSON.parse(text).n)
    expect(rows.at(-1)).toBe(299)
    expect(rows).toEqual([...rows].sort((a, b) => a - b))
  })

  it('prunes in the queue: a file whose first line is recent is not read whole; one past the retention is filtered', async () => {
    const dir = fixture(), now = Date.now()
    writeFileSync(join(dir, 'runtime.1.jsonl'), line(now - 8 * DAY, 1) + line(now - DAY, 2))
    writeFileSync(join(dir, 'runtime.0.jsonl'), line(now - DAY, 3) + line(now, 4))
    const readFile = vi.spyOn(fs.promises, 'readFile')
    const ring = new JsonlRing({ directory: dir, prefix: 'runtime', fileBytes: 512 * 1024, retentionMs: 7 * DAY, now: () => now, fs, mode: 'async' })
    await ring.idle()
    expect(readFile.mock.calls.map(call => String(call[0]))).toEqual([join(dir, 'runtime.1.jsonl')])
    readFile.mockRestore()
    expect(readFileSync(join(dir, 'runtime.1.jsonl'), 'utf8')).toBe(line(now - DAY, 2))
    expect(readFileSync(join(dir, 'runtime.0.jsonl'), 'utf8')).toBe(line(now - DAY, 3) + line(now, 4))
  })

  it('on quit writes what is queued at once and in order, and every later line at once', async () => {
    const dir = fixture(), now = Date.now()
    const ring = new JsonlRing({ directory: dir, prefix: 'performance', fileBytes: 512 * 1024, retentionMs: 7 * DAY, now: () => now, fs, mode: 'async' })
    ring.append(line(now, 1)); ring.append(line(now, 2))
    ring.close()
    ring.append(line(now, 3))
    expect(readFileSync(join(dir, 'performance.0.jsonl'), 'utf8')).toBe(line(now, 1) + line(now, 2) + line(now, 3))
    await ring.idle()
  })

  it('on quit writes the queued lines at once even while the writer is busy, each line once', async () => {
    const dir = fixture(), now = Date.now()
    const ring = new JsonlRing({ directory: dir, prefix: 'runtime', fileBytes: 512 * 1024, retentionMs: 7 * DAY, now: () => now, fs, mode: 'async' })
    ring.append(line(now, 1))
    await new Promise(resolve => setImmediate(resolve)) // the writer has started
    ring.append(line(now, 2))
    ring.close() // app-stop and the last window's lines must not wait for a callback the process may never run
    expect(readFileSync(join(dir, 'runtime.0.jsonl'), 'utf8')).toContain('"n":2')
    await ring.idle()
    const rows = readFileSync(join(dir, 'runtime.0.jsonl'), 'utf8').trim().split('\n').map(text => JSON.parse(text).n)
    expect([...rows].sort()).toEqual([1, 2])
  })

  it('fails closed when the folder becomes a file: no throw, no retry, the file left alone', async () => {
    const dir = fixture()
    const ring = new JsonlRing({ directory: dir, prefix: 'runtime', fileBytes: 512 * 1024, retentionMs: 7 * DAY, now: Date.now, fs, mode: 'async' })
    await ring.idle()
    rmdirSync(dir); writeFileSync(dir, 'not a directory')
    expect(() => ring.append(line(Date.now(), 1))).not.toThrow()
    await ring.idle()
    expect(ring.disabled).toBe(true)
    expect(readFileSync(dir, 'utf8')).toBe('not a directory')
    rmSync(dir); fs.mkdirSync(dir)
  })
})

describe('the app-mode runtime log and performance journal', () => {
  it('records without a file write in the call, and the export and the disk agree once the queue ran', async () => {
    const dir = fixture()
    const recorder = new RuntimeDiagnostics(dir, Date.now, 512 * 1024, 'async')
    recorder.record('process-start', { pid: 7 })
    recorder.record('first-answer', { durationMs: 900, kind: 'thread' })
    expect(fs.existsSync(join(dir, 'runtime.0.jsonl'))).toBe(false)
    const exported = recorder.export()
    expect(exported).toContain('"pid":7')
    await recorder.idle()
    expect(readFileSync(join(dir, 'runtime.0.jsonl'), 'utf8')).toBe(exported)
  })

  it("writes the performance window's line through the queue and on quit", async () => {
    const dir = fixture()
    let now = Date.now()
    const journal = new PerfJournal(dir, () => now, 512 * 1024, () => null, 'async')
    journal.ipc('terminal:create', 450)
    now += 5 * 60_000
    journal.ipc('terminal:create', 30) // the first sample after five minutes writes the window
    expect(fs.existsSync(join(dir, 'performance.0.jsonl'))).toBe(false)
    await journal.idle()
    expect(readFileSync(join(dir, 'performance.0.jsonl'), 'utf8')).toContain('ipc:terminal:create')
    journal.ipc('terminal:create', 80)
    journal.close()
    expect(readFileSync(join(dir, 'performance.0.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2)
  })
})
