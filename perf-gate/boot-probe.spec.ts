/**
 * Boot probe of the release gate (OXE-105, .github/workflows/manual-ops.yml operation=perf-gate). Copied into each measured ref's e2e/ as
 * e2e/perf-gate-boot.spec.ts; never run from here. Launches the app GATE_LAUNCHES times (default 4), the first one a
 * discarded warm-up, and prints one `[GATE-BOOT]` line per launch with the app's own marks:
 *  - interactive: main's `oxe:interactive` measure, process start to the first painted screen;
 *  - firstPaint: the renderer's first-paint entry since main's `oxe:window-create`.
 * The launch is helpers/perf-launch.ts's: the packaged binary when OXESPACE_PACKAGED_EXECUTABLE is set, a fresh
 * profile and database per launch. From the brand session's boot A/B probe (ci/perf-ab-m2, ci-ab/ab-boot.spec.ts).
 */
import { expect, test, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchForPerf } from './helpers/perf-launch'

const LAUNCHES = Number(process.env.GATE_LAUNCHES || 4)
const SIDE = process.env.GATE_SIDE || '?'
const ROUND = process.env.GATE_ROUND || '?'

async function close(app: ElectronApplication): Promise<void> {
  const pid = app.process().pid
  await Promise.race([app.close().catch(() => {}), new Promise(resolve => setTimeout(resolve, 10_000))])
  try { if (pid) process.kill(pid) } catch { /* already gone */ }
}

test('release gate: boot probe', async () => {
  test.setTimeout(LAUNCHES * 60_000)
  for (let i = 0; i < LAUNCHES; i++) {
    const root = mkdtempSync(join(tmpdir(), 'oxespace-gate-'))
    mkdirSync(join(root, 'repo'), { recursive: true })
    // No wizard launch here: FIRST_RUN=stay keeps the harness's first-run exit (OXE-506) out of the boot it measures.
    const app = await launchForPerf({ ...process.env, TZ: 'UTC', OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '1', OXESPACE_E2E_FIRST_RUN: 'stay', OXESPACE_DB_PATH: join(root, 'oxespace.sqlite3') })
    try {
      const page = await app.firstWindow()
      await page.getByTestId('btn-new-workspace').waitFor({ state: 'visible' })
      const main = (): Promise<{ origin: number; measures: Record<string, { start: number; duration: number }> }> => app.evaluate(() => ({
        origin: performance.timeOrigin,
        measures: Object.fromEntries(performance.getEntriesByType('measure').filter(e => e.name.startsWith('oxe:')).map(e => [e.name, { start: e.startTime, duration: e.duration }]))
      }))
      await expect.poll(async () => Object.keys((await main()).measures)).toContain('oxe:interactive')
      const { origin, measures } = await main()
      const renderer = await page.evaluate(() => {
        const out: Record<string, number> = { origin: performance.timeOrigin }
        for (const entry of performance.getEntriesByType('paint')) out[entry.name] = entry.startTime
        return out
      })
      const windowAt = origin + (measures['oxe:window-create']?.start ?? NaN)
      const interactive = measures['oxe:interactive']?.duration ?? NaN
      const firstPaint = renderer.origin + (renderer['first-paint'] ?? NaN) - windowAt
      console.log(`[GATE-BOOT] side=${SIDE} round=${ROUND} launch=${i} warmup=${i === 0 ? 1 : 0} interactive=${interactive.toFixed(1)} firstPaint=${firstPaint.toFixed(1)}`)
      // OXE-546 trace probe (branch oxe-renderer-r-trace only, never merged): the renderer's timeline from navigation to
      // first paint — resources, long animation frames with their scripts, long tasks, marks — and the start view.
      const trace = await page.evaluate(async () => {
        const base = (url: string): string => url.split('/').pop()?.replace(/-[\w-]{8}\.(js|css)$/, '.$1') ?? url
        const buffered = (type: string): Promise<PerformanceEntry[]> => new Promise(resolve => {
          try {
            const observer = new PerformanceObserver(list => { observer.disconnect(); resolve(list.getEntries()) })
            observer.observe({ type, buffered: true })
            setTimeout(() => { observer.disconnect(); resolve([]) }, 500)
          } catch { resolve([]) }
        })
        const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
        const paint = Object.fromEntries(performance.getEntriesByType('paint').map(e => [e.name, Math.round(e.startTime * 10) / 10]))
        const cut = (paint['first-paint'] ?? 0) + 400
        const r = (n: number): number => Math.round(n * 10) / 10
        const resources = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter(e => e.startTime < cut)
          .map(e => [base(e.name), e.initiatorType, r(e.startTime), r(e.responseEnd)])
        type Loaf = PerformanceEntry & { renderStart: number; styleAndLayoutStart: number; blockingDuration: number; scripts: Array<{ sourceURL: string; sourceFunctionName: string; invoker: string; invokerType: string; startTime: number; duration: number; executionStart: number; forcedStyleAndLayoutDuration: number }> }
        const loafs = ((await buffered('long-animation-frame')) as Loaf[]).filter(e => e.startTime < cut).map(e => ({
          start: r(e.startTime), dur: r(e.duration), render: r(e.renderStart), style: r(e.styleAndLayoutStart), block: r(e.blockingDuration),
          scripts: e.scripts.map(s => [base(s.sourceURL), s.invokerType, s.invoker.slice(0, 60), r(s.startTime), r(s.duration), r(s.executionStart - s.startTime), r(s.forcedStyleAndLayoutDuration)])
        }))
        const longtasks = (await buffered('longtask')).filter(e => e.startTime < cut).map(e => [r(e.startTime), r(e.duration)])
        const marks = performance.getEntriesByType('mark').filter(e => e.startTime < cut + 2000).map(e => [e.name, r(e.startTime)])
        let startView: string | null = null
        try { startView = localStorage.getItem('oxe.start-view') } catch { /* blocked */ }
        const button = document.querySelector('[data-testid="btn-new-workspace"]')
        return {
          nav: nav ? { responseEnd: r(nav.responseEnd), domInteractive: r(nav.domInteractive), dcl: r(nav.domContentLoadedEventStart), dclEnd: r(nav.domContentLoadedEventEnd), load: r(nav.loadEventStart) } : null,
          paint, resources, loafs, longtasks, marks, startView,
          shell: document.querySelector('main')?.className ?? null, inSidebar: Boolean(button?.closest('aside.sidebar')), firstRun: Boolean(document.querySelector('.first-run-shell'))
        }
      })
      console.log(`[TRACE] side=${SIDE} round=${ROUND} launch=${i} ${JSON.stringify(trace)}`)
    } finally {
      await close(app)
    }
  }
})
