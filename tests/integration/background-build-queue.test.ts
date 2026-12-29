import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db/index'
import { BackgroundManager } from '../../electron/main/services/background.service'
import { BackgroundBuildQueue, isBatchBuild } from '../../electron/main/services/background-build-queue'
import * as diagnostics from '../../electron/main/services/runtime-diagnostics'
import { startJob } from '../../electron/main/services/job-commands'
import { WorkspaceService } from '../../electron/main/services/workspace.service'

afterEach(() => { vi.useRealTimers() })

test('only exact finite build commands qualify, independently of authorization', () => {
  for (const cmd of ['npm run build', 'pnpm run typecheck', 'cargo build --release']) expect(isBatchBuild(cmd)).toBe(true)
  for (const cmd of ['npm run dev', 'npm run build -- --watch', 'npm run build && echo ok', 'echo cargo build', 'npm test']) {
    expect(isBatchBuild(cmd)).toBe(false)
  }
  const manager = { start: vi.fn() }
  const request = { workspaceId: 'w', workspaceRootPath: '.', command: 'npm run build', confirmed: true }
  startJob(manager, { ...request, allowQueue: 'true' })
  startJob(manager, { ...request, allowQueue: true }, { root: '.', cwd: '.' })
  for (const [job] of manager.start.mock.calls) expect(job.allowQueue).toBeUndefined()
})

test('waits for stable headroom, reserves through close and rotates projects in arrival order', () => {
  vi.useFakeTimers()
  let pressure = false
  const queue = new BackgroundBuildQueue(() => pressure)
  const seen: string[] = []
  for (const id of ['a1', 'a2', 'b1', 'c1', 'b2']) {
    queue.enqueue({ id, workspaceId: id[0], launch: () => seen.push(id), expire: vi.fn() })
  }
  vi.advanceTimersByTime(250)
  pressure = true
  vi.advanceTimersByTime(750)
  pressure = false
  vi.advanceTimersByTime(250)
  expect(seen).toEqual([])
  vi.advanceTimersByTime(1000)
  expect(seen).toEqual(['a1'])
  queue.release('wrong-job')
  vi.advanceTimersByTime(1500)
  expect(seen).toEqual(['a1'])
  for (const id of ['a1', 'b1', 'c1', 'a2', 'b2']) {
    queue.release(id)
    vi.advanceTimersByTime(1500)
  }
  expect(seen).toEqual(['a1', 'b1', 'c1', 'a2', 'b2'])
  expect(vi.getTimerCount()).toBe(0)
})

test('overlaps two calibrated workspaces only, with fresh checks after pressure or close', () => {
  vi.useFakeTimers()
  let pressure = false
  const queue = new BackgroundBuildQueue(() => pressure)
  const seen: string[] = []
  let fits = false
  for (const id of ['a1', 'a2', 'b1', 'c1', 'd1']) {
    queue.enqueue({ id, workspaceId: id[0], parallelRoot: join(tmpdir(), id[0]),
      fits: id === 'c1' ? undefined : () => id !== 'b1' || fits,
      launch: () => seen.push(id), expire: vi.fn() })
  }
  queue.cancel('d1')
  for (const [id, dir] of [['alias', 'a'], ['child', join('a', 'sub')]]) {
    queue.enqueue({ id, workspaceId: id, parallelRoot: join(tmpdir(), dir), fits: () => true,
      launch: () => seen.push(id), expire: vi.fn() })
  }
  vi.advanceTimersByTime(1000)
  expect(seen).toEqual(['a1'])
  fits = true
  vi.advanceTimersByTime(250)
  pressure = true
  vi.advanceTimersByTime(250)
  pressure = false
  vi.advanceTimersByTime(250)
  expect(seen).toEqual(['a1'])
  vi.advanceTimersByTime(250)
  expect(seen).toEqual(['a1', 'b1'])
  queue.enqueue({ id: 'e1', workspaceId: 'e', parallelRoot: join(tmpdir(), 'e'), fits: () => true,
    launch: () => seen.push('e1'), expire: vi.fn() })
  vi.advanceTimersByTime(2000)
  expect(seen).toHaveLength(2)
  queue.release('b1')
  vi.advanceTimersByTime(500)
  expect(seen).toEqual(['a1', 'b1', 'e1'])
  queue.cancel('alias')
  queue.cancel('child')
  queue.release('e1')
  vi.advanceTimersByTime(1000)
  expect(seen).toHaveLength(3)
  queue.release('a1')
  vi.advanceTimersByTime(1000)
  expect(seen).toHaveLength(4)
  queue.release(seen[3])
  vi.advanceTimersByTime(500)
  expect(seen.slice(3).sort()).toEqual(['a2', 'c1'])
  queue.release(seen[4])
  expect(vi.getTimerCount()).toBe(0)
})

test('limits the backlog and expires waiting builds without launching them', () => {
  vi.useFakeTimers()
  const queue = new BackgroundBuildQueue(() => true)
  const expire = vi.fn(), launch = vi.fn()
  for (let i = 0; i < 32; i++) queue.enqueue({ id: String(i), workspaceId: 'w', launch, expire })
  expect(() => queue.enqueue({ id: 'over', workspaceId: 'w', launch, expire })).toThrow('full')
  vi.advanceTimersByTime(600_000)
  expect(expire).toHaveBeenCalledTimes(32)
  expect(launch).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

test('denial, stop, a changed ceiling, shutdown and orphan reconciliation never launch a delayed job', () => {
  vi.useFakeTimers()
  const db = openInMemoryDatabase()
  const manager = new BackgroundManager(db, { buildQueue: new BackgroundBuildQueue(() => false) })
  try {
    const rootPath = mkdtempSync(join(tmpdir(), 'oxe-queue-denial-'))
    const ws = new WorkspaceService(db).create({ rootPath, layoutPreset: 1 })
    const request = { workspaceId: ws.id, workspaceRootPath: rootPath, command: 'npm run typecheck', allowQueue: true }
    expect(() => startJob(manager, request)).toThrow('confirmation')
    const start = () => startJob(manager, { ...request, confirmed: true })
    expect(() => startJob(manager, { ...request, confirmed: true, paneRootPath: join(rootPath, 'gone') })).toThrow('changed')
    const cancelled = start()
    expect(cancelled.status).toBe('pending')
    manager.init()
    expect(manager.list(ws.id)[0].status).toBe('pending')
    expect(() => manager.remove(cancelled.id)).toThrow('Stop')
    manager.stop(cancelled.id)
    const denied = start()
    db.prepare("UPDATE workspaces SET access_ceiling = 'read-only' WHERE id = ?").run(ws.id)
    vi.advanceTimersByTime(1000)
    expect(manager.list(ws.id).find(j => j.id === denied.id)?.status).toBe('failed')
    db.prepare('UPDATE workspaces SET access_ceiling = NULL WHERE id = ?').run(ws.id)
    const pending = start()
    manager.shutdown()
    vi.advanceTimersByTime(2000)
    const jobs = manager.list(ws.id)
    for (const id of [pending.id, cancelled.id]) expect(jobs.find(j => j.id === id)?.status).toBe('killed')
    db.prepare("UPDATE background_jobs SET status = 'pending' WHERE id = ?").run(pending.id)
    const restored = new BackgroundManager(db)
    restored.init()
    expect(restored.list(ws.id).find(j => j.id === pending.id)?.status).toBe('failed')
  } finally {
    manager.shutdown()
    db.close()
  }
})

test('a failing real build drains its output before the next build starts', { timeout: 20_000 }, async () => {
  const rootPath = mkdtempSync(join(tmpdir(), 'oxe-builds-'))
  writeFileSync(join(rootPath, 'package.json'), JSON.stringify({
    name: 'queue-fixture', version: '1.0.0', scripts: { build: 'node bad.cjs', typecheck: 'node good.cjs' }
  }))
  writeFileSync(join(rootPath, 'bad.cjs'), "process.stderr.write('tail');process.exitCode=1")
  writeFileSync(join(rootPath, 'good.cjs'), "process.stdout.write('done')")
  const db = openInMemoryDatabase()
  const events: string[] = []
  const manager = new BackgroundManager(db, {
    buildQueue: new BackgroundBuildQueue(() => false),
    emitOutput: ({ data }) => { if (data === 'tail' || data === 'done') events.push(data) },
    emitUpdate: ({ job }) => events.push(job.label + '/' + job.status)
  })
  try {
    const ws = new WorkspaceService(db).create({ rootPath, layoutPreset: 1 })
    for (const label of ['build', 'typecheck']) {
      const job = startJob(manager, {
        workspaceId: ws.id, workspaceRootPath: rootPath, label, command: 'npm run ' + label, confirmed: true, allowQueue: true
      })
      expect(job.status).toBe('pending')
    }
    await vi.waitFor(() => expect(events).toContain('typecheck/exited'), { timeout: 15_000 })
    expect(events).toEqual([
      'build/pending', 'typecheck/pending', 'build/running', 'tail', 'build/failed',
      'typecheck/running', 'done', 'typecheck/exited'
    ])
  } finally {
    manager.shutdown()
    db.close()
  }
})

test('checks each head twice and does not block a smaller job in another workspace', () => {
  vi.useFakeTimers()
  const queue = new BackgroundBuildQueue(() => false)
  const seen: string[] = []
  let fits = false
  for (const id of ['a1', 'a2', 'b1']) {
    queue.enqueue({ id, workspaceId: id[0], fits: () => id !== 'a1' || fits, launch: () => seen.push(id), expire: vi.fn() })
  }
  vi.advanceTimersByTime(500)
  expect(seen).toEqual(['b1'])
  queue.release('b1')
  fits = true
  vi.advanceTimersByTime(250)
  queue.cancel('a1')
  vi.advanceTimersByTime(250)
  expect(seen).toEqual(['b1'])
  vi.advanceTimersByTime(250)
  expect(seen).toEqual(['b1', 'a2'])
  queue.release('a2')
  expect(vi.getTimerCount()).toBe(0)
})

test('the calibrated pilot explains memory waits on reload and honors cancellation before spawn', () => {
  vi.useFakeTimers()
  vi.stubEnv('OXESPACE_BUILD_ADMISSION', 'pilot')
  vi.stubEnv('OXESPACE_TYPECHECK_BUDGET_MIB', '999999')
  const db = openInMemoryDatabase()
  const updates: string[] = []
  const manager = new BackgroundManager(db, { buildQueue: new BackgroundBuildQueue(() => false),
    emitUpdate: ({ job }) => updates.push(job.queueReason ?? job.status) })
  try {
    const rootPath = mkdtempSync(join(tmpdir(), 'oxe-pilot-'))
    const ws = new WorkspaceService(db).create({ rootPath, layoutPreset: 1 })
    const job = startJob(manager, { workspaceId: ws.id, workspaceRootPath: rootPath, command: 'tsc --noEmit',
      confirmed: true, allowQueue: true })
    vi.advanceTimersByTime(1500)
    expect(manager.list(ws.id)[0].queueReason).toBe('memory')
    manager.stop(job.id)
    vi.advanceTimersByTime(5000)
    expect(updates).toEqual(['pending', 'memory', 'killed'])
    expect(manager.list(ws.id)[0].queueReason).toBeUndefined()
  } finally {
    manager.shutdown()
    db.close()
    vi.unstubAllEnvs()
  }
})

test('a shadow wait never delays, duplicates or logs a real command', { timeout: 20_000 }, async () => {
  vi.stubEnv('OXESPACE_SERIAL_BUILDS', '0')
  vi.stubEnv('OXESPACE_BUILD_ADMISSION', 'observe')
  vi.stubEnv('OXESPACE_BUILD_BUDGET_MIB', '999999')
  const record = vi.spyOn(diagnostics, 'recordRuntime')
  const db = openInMemoryDatabase()
  const manager = new BackgroundManager(db)
  try {
    const rootPath = mkdtempSync(join(tmpdir(), 'oxe-observe-'))
    writeFileSync(join(rootPath, 'package.json'), JSON.stringify({ name: 'observe', scripts: { build: 'node once.cjs' } }))
    writeFileSync(join(rootPath, 'once.cjs'), "require('node:fs').appendFileSync('runs.txt', '1')")
    const ws = new WorkspaceService(db).create({ rootPath, layoutPreset: 1 })
    const job = startJob(manager, { workspaceId: ws.id, workspaceRootPath: rootPath, command: 'npm run build',
      confirmed: true, allowQueue: true })
    expect(job.status).toBe('running')
    expect(record.mock.calls.filter(([event]) => event === 'build-admission')).toEqual([
      ['build-admission', { kind: 'build', state: 'wait', task: job.id }]
    ])
    await vi.waitFor(() => expect(manager.list(ws.id)[0].status).toBe('exited'), { timeout: 15_000 })
    expect(readFileSync(join(rootPath, 'runs.txt'), 'utf8')).toBe('1')
  } finally {
    manager.shutdown()
    db.close()
    record.mockRestore()
    vi.unstubAllEnvs()
  }
})
