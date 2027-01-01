// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { RuntimeDiagnostics, diagnosticId, firstAnswerDetail } from '../electron/main/services/runtime-diagnostics'
import { removeTempDir } from './helpers/removeTempDir'

const roots: string[] = []
function fixture() { const root = mkdtempSync(join(tmpdir(), 'oxe-diagnostics-')); roots.push(root); return root }
afterEach(() => { for (const root of roots.splice(0)) {
  if (dirname(resolve(root)) !== resolve(tmpdir())) throw Error('Unsafe cleanup')
  removeTempDir(root)
} })

it('reports only valid stop and pipe timings on process exit', () => {
  const recorder = new RuntimeDiagnostics(fixture())
  const timings = { stopToExitMs: 21.8, exitToCloseMs: 15001.1 }
  recorder.record('process-stop', timings)
  recorder.record('process-exit', timings)
  recorder.record('process-exit', { stopToExitMs: -1, exitToCloseMs: Infinity })
  const [stop, exit, invalid] = recorder.export().trim().split('\n').map(line => JSON.parse(line))
  expect(exit).toMatchObject({ stopToExitMs: 22, exitToCloseMs: 15001 })
  for (const row of [stop, invalid]) {
    expect(row).not.toHaveProperty('stopToExitMs')
    expect(row).not.toHaveProperty('exitToCloseMs')
  }
})

it('retains only valid admission counters scoped to the build event', () => {
  const recorder = new RuntimeDiagnostics(fixture())
  const counters = { queueMs: 10, peakBatchMiB: 151, privateFrames: 4, frames: 5, peakPrivateMiB: -1, minFreeMiB: NaN }
  recorder.record('build-admission', { ...counters, task: 'private-command-id' })
  recorder.record('process-start', counters)
  const text = recorder.export()
  expect(text).not.toMatch(/private-command-id|peakPrivateMiB|minFreeMiB/)
  const lines = text.trim().split('\n').map(line => JSON.parse(line))
  expect(lines[0]).toMatchObject({ queueMs: 10, peakBatchMiB: 151, privateFrames: 4, frames: 5 })
  expect(lines[1]).not.toHaveProperty('peakBatchMiB')
})

it('does not retain arbitrary content, paths, arguments or credentials', () => {
  const recorder = new RuntimeDiagnostics(fixture())
  const unsafe = { thread: 'private-project', executable: '/home/person/claude', state: 'secret-state', kind: 'secret-kind', prompt: 'private prompt', token: 'secret-token', args: '--password=secret', output: 'private file' }
  recorder.record('process-start', unsafe)
  const output = recorder.export()
  for (const value of ['private-project', '/home/person', 'secret-state', 'secret-kind', 'private prompt', 'secret-token', '--password', 'private file']) expect(output).not.toContain(value)
  expect(output).toContain(diagnosticId('private-project'))
  expect(output).toContain('"executable":"claude"')
})

it('summarizes a flood and bounds distinct events without losing the suppression count', () => {
  const recorder = new RuntimeDiagnostics(fixture())
  for (let i = 0; i < 10000; i++) recorder.record('child-gone', { kind: 'GPU', state: 'launch-failed' })
  for (let i = 0; i < 1000; i++) recorder.record('tool', { task: String(i), state: 'running' })
  const rows = recorder.export().trim().split('\n').map(line => JSON.parse(line))
  expect(rows.length).toBeLessThanOrEqual(122)
  expect(rows).toContainEqual(expect.objectContaining({ event: 'child-gone', repeats: 9999 }))
  expect(rows).toContainEqual(expect.objectContaining({ event: 'rate-limited', count: 881 }))
})

it('rotates within the three-file budget and keeps recent records across restart', () => {
  const root = fixture(); let now = Date.now()
  const recorder = new RuntimeDiagnostics(root, () => now, 1024)
  for (let i = 0; i < 200; i++) { now += 60001; recorder.record('process-start', { pid: i }) }
  recorder.flush()
  const files = readdirSync(root)
  expect(files).toHaveLength(3)
  expect(files.reduce((sum, file) => sum + statSync(join(root, file)).size, 0)).toBeLessThanOrEqual(3072)
  const next = new RuntimeDiagnostics(root, () => now, 1024)
  expect(next.export()).toContain('"pid":199')
  expect(next.export()).not.toContain('"pid":0,')
}, 20000)

it('expires old records even when their file has a recent modification time', () => {
  const root = fixture(), now = Date.now()
  writeFileSync(join(root, 'runtime.0.jsonl'), JSON.stringify({ at: now - 8 * 86400_000, event: 'old' }) + '\n' + JSON.stringify({ at: now, event: 'recent' }) + '\n')
  const recorder = new RuntimeDiagnostics(root, () => now)
  expect(recorder.export()).not.toContain('old')
  expect(readFileSync(join(root, 'runtime.0.jsonl'), 'utf8')).toContain('recent')
})

it('fails closed when storage becomes unavailable instead of breaking execution or retrying logs', () => {
  const root = fixture(), recorder = new RuntimeDiagnostics(root)
  // Make the current log destination unusable without changing filesystem permissions.
  writeFileSync(join(root, 'runtime.0.jsonl'), '')
  rmSync(join(root, 'runtime.0.jsonl'))
  rmdirSync(root) // empty, verified fixture directory; not recursive
  writeFileSync(root, 'not a directory')
  expect(() => recorder.record('process-start', { pid: 1 })).not.toThrow()
  expect(recorder.available).toBe(false)
  expect(() => recorder.flush()).not.toThrow()
  expect(readFileSync(root, 'utf8')).toBe('not a directory')
})

it('keeps startup phases with their duration and drops unknown phase names', () => {
  const recorder = new RuntimeDiagnostics(fixture())
  for (const phase of ['interactive', 'thread-runtime-import', 'thread-manager-create']) {
    recorder.record('startup-phase', { phase, durationMs: 812.7 })
  }
  recorder.record('startup-phase', { phase: 'C:/Users/person/secret', durationMs: 3 })
  const rows = recorder.export().trim().split('\n').map(line => JSON.parse(line))
  for (const phase of ['interactive', 'thread-runtime-import', 'thread-manager-create']) {
    expect(rows).toContainEqual(expect.objectContaining({ event: 'startup-phase', phase, durationMs: 812 }))
  }
  expect(JSON.stringify(rows)).not.toContain('secret')
})

it('persists bounded workspace loop idle time without retaining workspace identifiers', () => {
  const recorder = new RuntimeDiagnostics(fixture())
  recorder.record('startup-phase', { phase: 'workspace-thread-register', durationMs: 200.5, loopIdleMs: 71.8 })
  recorder.record('startup-phase', { phase: 'workspace-C:/private/project', durationMs: 900, loopIdleMs: 140 })
  for (const [index, idle] of [Infinity, NaN, -2, 999].entries()) {
    recorder.record('startup-phase', { phase: 'workspace-panes', durationMs: index, loopIdleMs: idle })
  }
  const rows = recorder.export().trim().split('\n').map(line => JSON.parse(line))
  expect(rows.filter(row => 'loopIdleMs' in row)).toEqual([
    expect.objectContaining({ phase: 'workspace-thread-register', durationMs: 200, loopIdleMs: 71 })
  ])
  expect(JSON.stringify(rows)).not.toContain('private/project')
})

it('keeps only a bounded duration and the answer kind for the local time to first answer', () => {
  expect(firstAnswerDetail({ durationMs: 93_456.7, kind: 'thread', prompt: 'private prompt', rootPath: '/home/person/repo' })).toEqual({ durationMs: 93_456, kind: 'thread' })
  expect(firstAnswerDetail({ durationMs: 1200, kind: 'code' })).toEqual({ durationMs: 1200, kind: 'code' })
  for (const input of [null, 'x', { durationMs: -1, kind: 'thread' }, { durationMs: Infinity, kind: 'code' }, { durationMs: 31 * 86400_000, kind: 'code' }, { durationMs: 10, kind: 'browser' }, { durationMs: '10', kind: 'thread' }]) {
    expect(firstAnswerDetail(input)).toBeNull()
  }
  const recorder = new RuntimeDiagnostics(fixture())
  recorder.record('first-answer', firstAnswerDetail({ durationMs: 5000, kind: 'thread' })!)
  expect(JSON.parse(recorder.export().trim())).toMatchObject({ event: 'first-answer', durationMs: 5000, kind: 'thread' })
})
