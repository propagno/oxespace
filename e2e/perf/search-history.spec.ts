// Manual, serial. Use playwright.tools.config.ts and only the test copy of a packaged binary.
// OXE_SEARCH_SUSTAINED=1 adds a separate 500-file ~2.7 GiB fixture. No live provider or model calls.
import { expect, test, type ElectronApplication } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { freemem, tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchForPerf, packagedExecutable } from '../helpers/perf-launch'
import { readLoop, startLoopRecorder } from '../helpers/main-loop'
import { seedSearchHistory } from '../helpers/search-fixture'

function stats(samples: number[]) {
  const sorted = samples.slice().sort((a, b) => a - b)
  const at = (q: number): number => sorted[Math.ceil(q * sorted.length) - 1]
  return { n: sorted.length, p50: at(.5), p95: at(.95), max: at(1) }
}

for (const files of [0, 50, 500] as const) {
  test('isolated transcript search, ' + files + ' files', async () => {
    const sustained = files === 500 && process.env.OXE_SEARCH_SUSTAINED === '1'
    const oversized = process.env.OXE_SEARCH_LARGE === '1'
    const soak = files === 500 ? Number(process.env.OXE_SEARCH_SOAK_MINUTES ?? 0) : 0
    if (![0, 10, 60, 480].includes(soak)) throw Error('Unsupported search soak duration')
    test.setTimeout((sustained ? 15 * 60_000 : 150_000) + soak * 60_000)
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-search-perf-')))
    const db = join(root, 'oxespace.sqlite3')
    const profile = packagedExecutable() ? root : join(root, 'user-data')
    const lifecycle = join(root, 'soak-lifecycle.jsonl')
    const recordLifecycle = soak > 0 || process.env.OXE_SEARCH_OBSERVE === '1'
    let app: ElectronApplication | undefined
    try {
      const bytes = seedSearchHistory(root, files, sustained, oversized)
      app = await launchForPerf({
        ...process.env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: db
      })
      const page = await app.firstWindow()
      await page.getByTestId('btn-new-workspace').first().waitFor({ timeout: 30_000 })
      if (recordLifecycle) {
        app.process().once('exit', (code, signal) => console.log('[search] process exit', { code, signal }))
        page.once('crash', () => console.log('[search] page crashed'))
        page.once('close', () => console.log('[search] page closed'))
        await app.evaluate(({ app, BrowserWindow }, file) => {
          const { appendFileSync } = process.getBuiltinModule('node:fs')
          const start = Date.now()
          const mark = (event: string, reason?: string, code?: number): void => {
            try { appendFileSync(file, JSON.stringify({ event, reason, code, ms: Date.now() - start }) + '\n') }
            catch { /* diagnostics must never interfere with cleanup */ }
          }
          app.once('before-quit', () => mark('before-quit'))
          app.once('will-quit', () => mark('will-quit'))
          app.once('render-process-gone', (_, _contents, details) => mark('renderer-gone', details.reason, details.exitCode))
          app.once('child-process-gone', (_, details) => mark(details.type, details.reason, details.exitCode))
          // Record only lifecycle signals, never titles, typed text or paths.
          // A close request is not proof of a crash or of who initiated it.
          for (const win of BrowserWindow.getAllWindows()) {
            const state = () => (win.isVisible() ? 'visible' : 'hidden') + (win.isFocused() ? ' focused' : ' blurred')
            win.on('close', () => mark('window-close', state()))
            win.once('closed', () => mark('window-closed'))
            win.on('unresponsive', () => mark('unresponsive'))
            win.on('responsive', () => mark('responsive'))
            if (process.platform === 'win32') {
              win.once('query-session-end', () => mark('query-session-end'))
              win.once('session-end', () => mark('session-end'))
              // Do not replace an application hook. These observers expire with this test window.
              if (!win.isWindowMessageHooked(0x0010)) win.hookWindowMessage(0x0010, () => mark('WM_CLOSE'))
              if (!win.isWindowMessageHooked(0x0112)) win.hookWindowMessage(0x0112, param => {
                if (param.length >= 4 && (param.readUInt32LE(0) & 0xfff0) === 0xf060) mark('SC_CLOSE')
              })
            }
            mark('window-ready', state())
          }
          app.once('window-all-closed', () => mark('window-all-closed'))
          process.once('uncaughtExceptionMonitor', () => mark('uncaught-exception'))
          process.once('exit', code => mark('process-exit', undefined, code))
          mark('ready')
        }, lifecycle)
      }
      const effective = await app.evaluate(({ app }) => [
        app.getPath('userData'), process.env.CODEX_HOME, process.env.CLAUDE_CONFIG_DIR, process.env.OXESPACE_DB_PATH
      ])
      expect(effective.map(path => path && realpathSync.native(path))).toEqual([
        profile, join(root, 'codex-home'), join(root, 'claude-config'), db
      ])
      expect(existsSync(db)).toBe(true)
      const query = (text: string) => page.evaluate(async query => {
        const start = performance.now()
        const input = { query, progressive: true as const }
        const { hits, indexedSessions, indexing } = await window.oxe.session.search(input)
        return { ms: performance.now() - start, indexedSessions, indexing, agents: hits.map(hit => hit.agent).sort() }
      }, text)
      const observe = process.env.OXE_SEARCH_OBSERVE === '1'
      if (observe) expect(await startLoopRecorder(app)).toBe(true)
      const sample = () => app!.evaluate(() => ({ cpu: process.cpuUsage(), rss: process.memoryUsage.rss() }))
      const before = observe ? await sample() : undefined
      const started = performance.now()
      const deadline = started + (sustained ? 720_000 : 60_000)
      const cold = await query('aftermarker')
      let result = cold
      let nextReport = started + 10_000
      while (result.indexing) {
        if (performance.now() > deadline) throw Error('Search index failed to settle')
        if (performance.now() >= nextReport) {
          console.log('[search] indexing', { files, indexed: result.indexedSessions, elapsedMs: performance.now() - started })
          if (freemem() < 1.5 * 2 ** 30) throw Error('Low memory during indexing')
          nextReport = performance.now() + 10_000
        }
        await page.waitForTimeout(150)
        result = await query('aftermarker')
      }
      const indexMs = performance.now() - started
      if (before) {
        const after = await sample()
        console.log('[search] main including worker', {
          cpuMs: (after.cpu.user + after.cpu.system - before.cpu.user - before.cpu.system) / 1000,
          rssChangeMiB: (after.rss - before.rss) / 2 ** 20,
          mainDelayMs: await readLoop(app)
        })
      }
      const expected = files ? ['claude', 'codex'] : []
      expect(result.indexedSessions).toBe(files)
      expect(result.agents).toEqual(expected)
      if (oversized) expect((await query('largemarker')).agents).toEqual(expected)
      const hits: number[] = [], misses: number[] = []
      for (let i = -5; i < 40; i++) {
        for (const match of i % 2 ? [true, false] : [false, true]) {
          const r = await query(match ? 'aftermarker' : 'missingmarker')
          expect(r.indexedSessions).toBe(files)
          expect(r.agents).toEqual(match ? expected : [])
          if (i >= 0) (match ? hits : misses).push(r.ms)
        }
      }
      console.log('[search] result', { files, bytes, indexMs, coldMs: cold.ms, hits: stats(hits), misses: stats(misses) })
      // Exercise the actual IPC and worker repeatedly, with bounded sample
      // retention and an independent memory floor on each iteration.
      const until = performance.now() + soak * 60_000
      let nextSample = performance.now()
      const latencies: number[] = []
      let requests = 0
      while (performance.now() < until) {
        if (freemem() < 1.5 * 2 ** 30) throw Error('Insufficient memory during search soak')
        const match = ++requests % 2 === 1
        const current = await query(match ? 'aftermarker' : 'missingmarker')
        expect(current.agents).toEqual(match ? expected : [])
        expect(current.indexedSessions).toBe(files)
        latencies.push(current.ms)
        if (performance.now() >= nextSample) {
          console.log('[search] soak', { requests, ...await sample(), query: stats(latencies) })
          latencies.length = 0
          nextSample = performance.now() + 60_000
        }
        await page.waitForTimeout(500)
      }
      if (soak) console.log('[search] soak complete', {
        soak, requests, ...await sample(), query: latencies.length ? stats(latencies) : undefined
      })
    } finally {
      if (recordLifecycle) console.log('[search] test cleanup')
      try {
        await app?.close()
      } finally {
        if (recordLifecycle && existsSync(lifecycle)) console.log('[search] lifecycle', readFileSync(lifecycle, 'utf8'))
      }
      // The exact mkdtemp directory only. Never remove a supplied profile.
      if (realpathSync.native(root) === root) rmSync(root, { recursive: true, force: true, maxRetries: 3 })
    }
  })
}
