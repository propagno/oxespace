/**
 * OXE-505 boot bisect probe (diagnostic branch oxe-perf-boot-bisect only, never a gate). Several packaged builds, made on
 * the same runner, launched round robin in ONE Playwright process, so the runner's own drift cancels between refs.
 * The launch is the release gate's boot probe (perf-gate/boot-probe.spec.ts): packaged binary, fresh --user-data-dir,
 * FIRST_RUN=stay, en-US. Each visit: BISECT_WARMUPS discarded launches, then BISECT_LAUNCHES measured ones.
 * One `[BOOT]` line per measured launch, with the main process's startup measures and the renderer's own timeline,
 * all as ms since the main process started:
 *  - interactive: main's `oxe:interactive` (the gate's metric); appReady, ipcHandlers, wcStart/wcDur (window-create),
 *    readyToShow: main's other phases;
 *  - rStart: the renderer's navigation start; rDomInteractive, firstPaint, rMark (renderer `oxe:interactive` mark);
 *  - ipcLag: interactive − rMark, the time main took to take the renderer's report.
 * Env: BISECT_EXES = "name|exe;name|exe;…" (the first is the base), BISECT_ROUNDS, BISECT_OUT (results file).
 */
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { appendFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const EXES = (process.env.BISECT_EXES ?? '').split(';').map(pair => pair.trim()).filter(Boolean).map(pair => {
  const at = pair.indexOf('|')
  return { name: pair.slice(0, at), exe: pair.slice(at + 1) }
})
const ROUNDS = Number(process.env.BISECT_ROUNDS || 11)
const WARMUPS = Number(process.env.BISECT_WARMUPS ?? 1)
const LAUNCHES = Number(process.env.BISECT_LAUNCHES || 2)
const OUT = process.env.BISECT_OUT

async function close(app: ElectronApplication): Promise<void> {
  const pid = app.process().pid
  await Promise.race([app.close().catch(() => {}), new Promise(resolve => setTimeout(resolve, 10_000))])
  try { if (pid) process.kill(pid) } catch { /* already gone */ }
}

async function boot(exe: string): Promise<Record<string, number>> {
  const root = mkdtempSync(join(tmpdir(), 'oxespace-bisect-'))
  mkdirSync(join(root, 'repo'), { recursive: true })
  const env = Object.fromEntries(Object.entries({ ...process.env, TZ: 'UTC', OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '1',
    OXESPACE_E2E_FIRST_RUN: 'stay', OXESPACE_DB_PATH: join(root, 'oxespace.sqlite3'), OXESPACE_LOCALE: 'en-US' })
    .filter((entry): entry is [string, string] => entry[1] !== undefined))
  const app = await electron.launch({ executablePath: exe, args: [`--user-data-dir=${root}`], env })
  try {
    const page = await app.firstWindow()
    await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible' })
    const main = (): Promise<{ origin: number; measures: Record<string, { start: number; duration: number }> }> => app.evaluate(() => ({
      origin: performance.timeOrigin,
      measures: Object.fromEntries(performance.getEntriesByType('measure').filter(e => e.name.startsWith('oxe:')).map(e => [e.name, { start: e.startTime, duration: e.duration }]))
    }))
    await expect.poll(async () => Object.keys((await main()).measures)).toContain('oxe:interactive')
    const { origin, measures } = await main()
    const r = await page.evaluate(() => {
      const out: Record<string, number> = { origin: performance.timeOrigin }
      for (const entry of performance.getEntriesByType('paint')) out[entry.name] = entry.startTime
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
      out.domInteractive = nav?.domInteractive ?? NaN
      out.mark = performance.getEntriesByName('oxe:interactive', 'mark')[0]?.startTime ?? NaN
      return out
    })
    const m = (name: string, key: 'start' | 'duration'): number => measures[`oxe:${name}`]?.[key] ?? NaN
    const rel = (ms: number): number => r.origin + ms - origin
    const interactive = m('interactive', 'duration')
    return {
      interactive,
      appReady: m('app-ready', 'duration'),
      ipcHandlers: m('ipc-handlers', 'duration'),
      wcStart: m('window-create', 'start'),
      wcDur: m('window-create', 'duration'),
      readyToShow: m('ready-to-show', 'duration'),
      rStart: rel(0),
      rDomInteractive: rel(r.domInteractive),
      firstPaint: rel(r['first-paint'] ?? NaN),
      rMark: rel(r.mark),
      ipcLag: interactive - rel(r.mark),
      // Extra marks a diagnostic ref adds (oxe:x-<step>), their durations.
      ...Object.fromEntries(Object.entries(measures).filter(([name]) => name.startsWith('oxe:x-')).map(([name, value]) => [name.slice(4), value.duration])),
      deferredInit: m('deferred-init', 'duration')
    }
  } finally {
    await close(app)
  }
}

test('OXE-505 boot bisect, round robin on one runner', async () => {
  test.setTimeout(ROUNDS * EXES.length * (WARMUPS + LAUNCHES) * 60_000)
  expect(EXES.length, 'BISECT_EXES names at least one build').toBeGreaterThan(0)
  for (let round = 1; round <= ROUNDS; round++) {
    // Rotate the order every round, so no ref always follows the same other ref.
    const order = EXES.map((_, i) => EXES[(i + round - 1) % EXES.length])
    for (const { name, exe } of order) {
      for (let i = 0; i < WARMUPS + LAUNCHES; i++) {
        try {
          const values = await boot(exe)
          if (i < WARMUPS) continue
          const line = `[BOOT] ref=${name} round=${round} launch=${i - WARMUPS} ` + Object.entries(values).map(([k, v]) => `${k}=${v.toFixed(1)}`).join(' ')
          console.log(line)
          if (OUT) appendFileSync(OUT, line + '\n')
        } catch (error) {
          console.log(`[BOOT] ref=${name} round=${round} launch=${i} failed ${String(error).split('\n')[0]}`)
        }
      }
    }
  }
})
