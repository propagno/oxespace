import type { Page } from '@playwright/test'

type WindowProbe = Window & { __oxeCommits: number }

// React DOM's production build still emits commit notifications, but does not
// report Profiler durations. Count actual commits, never infer them from DOM writes.
export async function installStreamProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if ('__REACT_DEVTOOLS_GLOBAL_HOOK__' in window) return
    const probe = window as unknown as WindowProbe
    probe.__oxeCommits = 0
    Object.defineProperty(window, '__REACT_DEVTOOLS_GLOBAL_HOOK__', { value: {
      supportsFiber: true, inject: () => 1,
      onCommitFiberRoot: () => { probe.__oxeCommits++ }
    } })
  })
  await page.reload()
  await page.getByTestId('btn-new-workspace').waitFor()
  if (!await page.evaluate(() => (window as unknown as WindowProbe).__oxeCommits)) throw Error('React commit probe unavailable')
}

// Record totals only. Chromium spans may nest and overlap across threads, so
// totals must not be added together or used as an estimate of hardware GPU time.
export async function traceStream(page: Page) {
  const session = await page.context().newCDPSession(page)
  const names = new Set(['UpdateLayoutTree', 'Layout', 'PrePaint', 'Paint', 'Layerize', 'CompositeLayers',
    'RasterTask', 'DrawFrame', 'Commit', 'FunctionCall', 'FireAnimationFrame', 'RunTask'])
  const totals: Record<string, { count: number; ms: number; maxMs: number }> = {}
  session.on('Tracing.dataCollected', ({ value }) => {
    for (const event of value) {
      if (!names.has(event.name) || (event.ph !== 'X' && event.ph !== 'I')) continue
      const entry = totals[event.name] ??= { count: 0, ms: 0, maxMs: 0 }
      const ms = Number(event.dur ?? 0) / 1000
      entry.count++
      entry.ms += ms
      entry.maxMs = Math.max(entry.maxMs, ms)
    }
  })
  const commits = () => page.evaluate(() => (window as unknown as WindowProbe).__oxeCommits)
  await session.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline.frame,cc', transferMode: 'ReportEvents' })
  const before = await commits()
  return async () => {
    try {
      const reactCommits = await commits() - before
      const done = new Promise<boolean>(resolve => session.once('Tracing.tracingComplete', e => resolve(e.dataLossOccurred)))
      await session.send('Tracing.end')
      if (await done) throw Error('Incomplete Chromium trace')
      if (!reactCommits || !totals.Paint || !totals.Layout) throw Error('Missing React or paint/layout observations')
      for (const entry of Object.values(totals)) {
        entry.ms = Math.round(entry.ms * 100) / 100
        entry.maxMs = Math.round(entry.maxMs * 100) / 100
      }
      return { reactCommits, totals }
    } finally { await session.detach() }
  }
}
