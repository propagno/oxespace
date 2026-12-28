import { expect, test } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchForPerf, packagedExecutable } from '../helpers/perf-launch'
import { moduleSamples, type StartupEvent } from '../helpers/startup-module-samples'

// Only report aggregate data. Omit URLs, module paths, arguments or process identifiers. Renderer
// module spans have no name in the production trace. Keep individual timings
// and offsets instead. Spans may be nested, including across multiple threads.
function startupWork(events: StartupEvent[]) {
  const commit = events.find(e => e.name === 'oxe:first-commit')
  if (!commit) throw Error('Renderer did not commit within the trace window')
  const renderer = events.filter(e => e.pid === commit.pid).sort((a, b) => a.ts - b.ts)
  const interactive = renderer.find(e => e.name === 'oxe:interactive' && e.ts >= commit.ts)
  const frame = renderer.find(e => e.name === 'DrawFrame' && e.ts >= commit.ts)
  const paint = renderer.find(e => e.name === 'firstContentfulPaint')
  if (!interactive || !frame || !paint) throw Error('Incomplete renderer startup trace')
  const ms = (us: number) => Math.round(us / 10) / 100
  const end = Math.max(frame.ts, interactive.ts, paint.ts)
  const names = new Set(['v8.evaluateModule', 'UpdateLayoutTree', 'Layout', 'PrePaint', 'Paint', 'Layerize', 'RasterTask', 'Commit'])
  const totals: Record<string, { count: number; ms: number }> = {}
  const modules: { offsetMs: number; ms: number }[] = []
  for (const event of renderer) {
    if (event.ts > end) break
    if (event.ph !== 'X' || !names.has(event.name) || event.dur === undefined) continue
    const span = totals[event.name] ??= { count: 0, ms: 0 }
    span.count++
    span.ms += Math.min(event.dur, end - event.ts) / 1000
    if (event.name === 'v8.evaluateModule' && modules.length < 128) {
      modules.push({ offsetMs: ms(event.ts - commit.ts), ms: ms(event.dur) })
    }
  }
  for (const span of Object.values(totals)) span.ms = Math.round(span.ms * 100) / 100
  const samples = process.env.OXE_BOOT_CPU_PROFILE === '1' ? moduleSamples(renderer, commit, end) : undefined
  return { samples, commitToDrawMs: ms(frame.ts - commit.ts), commitToFcpMs: ms(paint.ts - commit.ts),
    commitToInteractiveMs: ms(interactive.ts - commit.ts), totals, modules }
}

test('capture first composition and module evaluation on a fresh profile', async () => {
  test.skip(process.env.OXE_BOOT_TRACE !== '1', 'Diagnostic only, separate from timing gates')
  if (!packagedExecutable()) throw Error('Use an inspection copy of the package')
  test.setTimeout(60_000)
  const root = mkdtempSync(join(tmpdir(), 'oxe-boot-trace-'))
  const trace = join(root, 'startup-events.json')
  try {
    const app = await launchForPerf({
      ...process.env, OXESPACE_DB_PATH: join(root, 'oxespace.sqlite3'),
      OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0'
    }, undefined, true)
    try {
      const page = await app.firstWindow()
      await page.getByTestId('btn-new-workspace').waitFor()
      await expect.poll(() => existsSync(trace) && statSync(trace).size > 0, { timeout: 12_000 }).toBe(true)
      // The file can exist before the tracing service has finished flushing.
      await page.waitForTimeout(5_100)
    } finally { await app.close() }
    if (statSync(trace).size > 64 * 1024 ** 2) throw Error('Startup trace too large')
    const result = startupWork(JSON.parse(readFileSync(trace, 'utf8')).traceEvents)
    if (result.samples) expect(Object.values(result.samples).some(n => n > 0)).toBe(true)
    expect(result.modules.length).toBeGreaterThan(0)
    expect(result.totals.Layout.count).toBeGreaterThan(0)
    expect(result.totals.Paint.count).toBeGreaterThan(0)
    console.log('[startup-work]', JSON.stringify(result))
  } finally {
    if (existsSync(trace)) unlinkSync(trace)
  }
})
