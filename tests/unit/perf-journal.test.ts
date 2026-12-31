// @vitest-environment node
/**
 * The performance journal (1.5.1): buckets and their quantiles, which names it keeps from the window, what a window of
 * five minutes writes, the bounded files, the summary's order, and the IPC sender guard's timing hook.
 */
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: {}, app: { on: vi.fn(), once: vi.fn() } }))
vi.mock('../../electron/main/services/diagnostics/incident-sink', () => ({ recordIncident: vi.fn() }))

const { PerfJournal, addSample, emptyStat, loopStat, quantile, summarize, startPerfJournal, stopPerfJournal, PERF_BUCKETS_MS } = await import('../../electron/main/services/perf/perf-journal')
const { installIpcSenderGuard, measureIpcWith, trustAppWindow } = await import('../../electron/main/ipc/ipc-sender-guard')

const stat = (...samples: number[]) => { const value = emptyStat(); for (const ms of samples) addSample(value, ms); return value }

let directory: string
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'oxe-perf-journal-')) })
afterEach(() => { rmSync(directory, { recursive: true, force: true }) })

describe('buckets', () => {
  it('counts each sample under the first bound it is below, and the slowest in the open bucket', () => {
    const value = stat(0, 15.9, 16, 49, 120, 2500)
    expect(value.n).toBe(6)
    expect(value.max).toBe(2500)
    expect(value.b).toEqual([2, 1, 1, 0, 1, 0, 0, 0, 1])
    expect(value.b).toHaveLength(PERF_BUCKETS_MS.length + 1)
  })

  it('reads p50 and p95 as bucket bounds, never above the slowest sample', () => {
    const value = stat(...Array(19).fill(10), 140)
    expect(quantile(value, 0.5)).toBe(16)
    expect(quantile(value, 0.95)).toBe(16)
    expect(quantile(value, 1)).toBe(140)
    expect(quantile(stat(3), 0.95)).toBe(3)
    expect(quantile(emptyStat(), 0.95)).toBe(0)
  })

  it('ignores times that are not durations', () => {
    const value = stat(Number.NaN, -1, Number.POSITIVE_INFINITY)
    expect(value.n).toBe(0)
  })
})

describe('journal', () => {
  it('writes one line per window: slow channels by name, fast ones only in the total', () => {
    let now = 1_000_000
    const journal = new PerfJournal(directory, () => now)
    journal.ipc('terminal:create', 420)
    journal.ipc('settings:get', 2)
    journal.ipc('not a channel/with path', 900)
    journal.add('main:loop', 0)
    now += 5 * 60_000
    journal.ipc('git:status', 5) // starts the next window, after writing the first
    const [line] = readFileSync(join(directory, 'performance.0.jsonl'), 'utf8').trim().split('\n').map(text => JSON.parse(text))
    expect(Object.keys(line.stats).sort()).toEqual(['ipc:all', 'ipc:terminal:create', 'main:loop'])
    expect(line.stats['ipc:all'].n).toBe(2)
    expect(line.stats['ipc:terminal:create']).toMatchObject({ n: 1, max: 420 })
    expect(line.from).toBe(1_000_000)
    expect(JSON.stringify(line)).not.toContain('path')
  })

  it('accepts only named Markdown durations without renderer-provided suffixes', () => {
    const journal = new PerfJournal(directory)
    const keys = ['split', 'parse', 'queue', 'worker', 'tree', 'tree:secret', 'other']
    expect(journal.addBatch({ stats: Object.fromEntries(keys.map(key => ['stream:' + key, stat(1)])) })).toBe(5)
    expect(journal.export()).not.toContain('secret')
  })

  it('separates slow synchronous handler prefixes and accepts bounded frame detail', () => {
    const journal = new PerfJournal(directory)
    journal.ipc('thread:commands', 200, 25)
    journal.ipc('thread:commands', 180, 1)
    expect(journal.addBatch({ stats: {
      'slow-script:thread': stat(75), 'forced-layout:thread': stat(33), 'style-tail:thread': stat(20),
      'slow-script:private': stat(50), 'main:sync:thread': stat(100)
    } })).toBe(3)
    const { stats } = JSON.parse(journal.export().trim())
    expect(stats['main:sync:thread:commands']).toMatchObject({ n: 1, max: 25 })
    expect(stats['ipc:all']).toMatchObject({ n: 2, max: 200 })
  })

  it('keeps from the window only known names with counts that add up', () => {
    const journal = new PerfJournal(directory)
    const good = stat(60, 80)
    expect(journal.addBatch({ stats: {
      'frame:code': good,
      'stream:commit': good,
      'stream:private': good,
      'block:thread:dialog': stat(20),
      'input:click:settings': stat(40),
      'frame:/home/user/secret': good,
      'input:click:code:extra': good,
      'frame:data': { ...good, n: 3 },
      'frame:thread': { ...good, b: [1, 1] },
      'input:keydown:code': { ...good, max: Number.NaN }
    } })).toBe(4)
    expect(journal.addBatch(null)).toBe(0)
    expect(journal.addBatch({ stats: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`frame:code${i}`, good])) })).toBe(0)
    const lines = journal.export()
    expect(Object.keys(JSON.parse(lines.trim()).stats).sort()).toEqual(['renderer:block:thread:dialog', 'renderer:frame:code', 'renderer:input:click:settings', 'renderer:stream:commit'])
  })

  it('rotates past the file cap and drops lines older than seven days', () => {
    let now = Date.now()
    const journal = new PerfJournal(directory, () => now, 400)
    for (let i = 0; i < 6; i++) { journal.ipc('terminal:create', 100 + i); journal.flush() }
    expect(existsSync(join(directory, 'performance.1.jsonl'))).toBe(true)
    expect(statSync(join(directory, 'performance.0.jsonl')).size).toBeLessThanOrEqual(400)
    writeFileSync(join(directory, 'performance.2.jsonl'), JSON.stringify({ at: now - 8 * 86400_000, run: 'x', from: 0, stats: { 'ipc:all': stat(1) } }) + '\n')
    now += 1
    new PerfJournal(directory, () => now, 400)
    expect(existsSync(join(directory, 'performance.2.jsonl'))).toBe(false)
  })

  it('summarizes the slowest first, with p50, p95, max and samples over a frame', () => {
    const lines = [
      { at: 2, run: 'a', from: 1, stats: { 'ipc:terminal:create': stat(400, 430), 'ipc:all': stat(1, 2, 400, 430), 'renderer:frame:code': stat(60) } },
      { at: 3, run: 'a', from: 2, stats: { 'ipc:terminal:create': stat(450), 'broken': { n: 1 } } }
    ].map(line => JSON.stringify(line)).join('\n') + '\nnot json\n'
    const text = summarize(lines, 10)
    const rows = text.split('\n').filter(row => /^(ipc|renderer|main):/.test(row))
    expect(rows.map(row => row.split(/\s+/)[0])).toEqual(['ipc:terminal:create', 'ipc:all', 'renderer:frame:code'])
    expect(rows[0].split(/\s+/).slice(1)).toEqual(['3', '450', '450', '450', '3'])
    expect(text).toContain('2 windows')
    expect(text).not.toContain('broken')
    expect(summarize('', 10)).toContain('(no measurements yet)')
  })
})

describe('event-loop delay', () => {
  const ms = (value: number) => (value + 20) * 1e6 // the histogram's reading includes its own 20 ms tick
  it('turns the histogram into buckets of the delay beyond each tick', () => {
    const stat = loopStat({ count: 1000, mean: ms(4), max: ms(180), percentiles: new Map([[0, ms(0)], [50, ms(1)], [90, ms(20)], [99, ms(60)], [99.9, ms(150)], [100, ms(180)]]) })!
    expect(stat.n).toBe(1000)
    expect(stat.max).toBeCloseTo(180)
    expect(stat.b.reduce((sum, count) => sum + count, 0)).toBe(1000)
    expect(stat.b).toEqual([500, 400, 0, 90, 10, 0, 0, 0, 0])
    expect(quantile(stat, 0.5)).toBe(16)
    expect(quantile(stat, 0.95)).toBe(100)
    expect(loopStat({ count: 0, mean: 0, max: 0, percentiles: new Map() })).toBeNull()
  })

  it('writes the loop with each window and holds no timer of its own', () => {
    vi.useFakeTimers()
    try {
      const journal = startPerfJournal(directory)
      expect(vi.getTimerCount()).toBe(0)
      journal.ipc('terminal:create', 30)
      const line = JSON.parse(journal.export().trim().split('\n').pop()!)
      expect(Object.keys(line.stats)).toEqual(expect.arrayContaining(['ipc:all', 'ipc:terminal:create']))
    } finally {
      stopPerfJournal()
      vi.useRealTimers()
    }
  })
})

describe('Git phase timing', () => {
  it('keeps cache, refresh, CLI and fallback samples out of IPC totals and excludes request data', async () => {
    vi.resetModules()
    vi.useFakeTimers()
    const { startPerfJournal, stopPerfJournal } = await import('../../electron/main/services/perf/perf-journal')
    const { changedCountFor } = await import('../../electron/main/ipc/git.ipc')
    const { GitService } = await import('../../electron/main/services/git.service')
    const { DaemonPtyClient, setActivePtyDaemonClient } = await import('../../electron/main/services/terminal/daemon-pty')
    const journal = startPerfJournal(directory)
    try {
      const root = '/private/project'
      const service = new GitService({ spawnGit: async () => ({ status: 0, stdout: '', stderr: '' }) })
      const count = changedCountFor(service)
      expect(await count(root)).toBe(0)
      expect(await count(root)).toBe(0)
      await vi.advanceTimersByTimeAsync(600)
      await service.getDiffSummary(root, 'HEAD', true)
      const client = new DaemonPtyClient({ endpoint: '/unused.sock', platform: 'linux', token: 'unused' })
      vi.spyOn(client, 'connected', 'get').mockReturnValue(true)
      vi.spyOn(client, 'supportsCheckedWorktreeDiff', 'get').mockReturnValue(true)
      vi.spyOn(client, 'requestRpc').mockRejectedValue(new Error('worktree_diff_busy'))
      vi.stubEnv('OXESPACE_NATIVE_GIT_SUMMARY', '1')
      setActivePtyDaemonClient(client)
      const fallback = new GitService()
      const cli = fallback as unknown as { getMergeBaseSummary: typeof fallback['getMergeBaseSummary'] }
      vi.spyOn(cli, 'getMergeBaseSummary').mockRejectedValue(new Error('private failure'))
      await expect(fallback.getDiffSummary(root, 'HEAD', true)).rejects.toThrow('private failure')
      const lines = journal.export()
      const stats = JSON.parse(lines.trim().split('\n').pop()!).stats
      for (const phase of ['changed-count:cli', 'changed-count:cache', 'changed-count:refresh', 'diff-summary:cli', 'diff-summary:native-attempt', 'diff-summary:fallback']) {
        expect(stats[`git:${phase}`], phase).toMatchObject({ n: 1 })
      }
      expect(stats['ipc:all']).toBeUndefined()
      expect(lines).not.toContain('private')
    } finally {
      setActivePtyDaemonClient(null)
      vi.unstubAllEnvs()
      stopPerfJournal()
      vi.useRealTimers()
      vi.resetModules()
    }
  })
})

describe('IPC sender guard timing', () => {
  type Handler = (event: unknown, ...args: unknown[]) => unknown
  class Target extends EventEmitter {
    readonly handlers = new Map<string, Handler>()
    handle(channel: string, handler: Handler): void { this.handlers.set(channel, handler) }
  }
  const sender = Object.assign(new EventEmitter(), { mainFrame: { name: 'main' } })
  trustAppWindow({ webContents: sender as never })
  const event = { sender, senderFrame: sender.mainFrame }
  afterEach(() => { measureIpcWith(null) })

  it('reports each answered request by channel, sync, async and failed, and returns the answer untouched', async () => {
    const target = new Target()
    installIpcSenderGuard(target, null)
    target.handle('a:sync', () => 1)
    target.handle('a:async', async () => { await new Promise(resolve => setTimeout(resolve, 20)); return 2 })
    target.handle('a:fails', async () => { throw new Error('no') })
    const seen: Array<[string, number]> = []
    measureIpcWith((channel, ms) => seen.push([channel, ms]))
    expect(target.handlers.get('a:sync')!(event)).toBe(1)
    await expect(target.handlers.get('a:async')!(event)).resolves.toBe(2)
    await expect(target.handlers.get('a:fails')!(event)).rejects.toThrow('no')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(seen.map(([channel]) => channel)).toEqual(['a:sync', 'a:async', 'a:fails'])
    expect(seen[1][1]).toBeGreaterThanOrEqual(15)
  })

  it('stops measuring the synchronous prefix when the handler returns a promise', async () => {
    const target = new Target()
    installIpcSenderGuard(target, null)
    let now = 100
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const seen = vi.fn()
    try {
      target.handle('a:async', async () => { now += 22; await Promise.resolve(); now += 120 })
      measureIpcWith(seen)
      await target.handlers.get('a:async')!(event)
      expect(seen).toHaveBeenCalledWith('a:async', 142, 22)
    } finally { clock.mockRestore() }
  })

  it('measures nothing without the journal, and a failing measure never fails the request', () => {
    const target = new Target()
    installIpcSenderGuard(target, null)
    target.handle('b:sync', () => 'ok')
    expect(target.handlers.get('b:sync')!(event)).toBe('ok')
    measureIpcWith(() => { throw new Error('disk full') })
    expect(target.handlers.get('b:sync')!(event)).toBe('ok')
  })
})
