/**
 * OXE-536 diagnostic (not an acceptance gate): why Settings' first open regresses against v1.6.2. Same flow as
 * e2e/perf-benchmark.spec.ts "modal surfaces" (launch, create a workspace, click Open settings, input → the frame where
 * .settings-center is present), with, at the click: the idle preload's marks (oxe:preload:*) and the load times of
 * the Settings and OxeChat chunks (resource timing). Variants per launch: `asis` (click as soon as the workspace is
 * up, as the benchmark does) and `settled` (click once the idle preload has left its mark). Lines start with [SETTINGS].
 */
import { test } from '@playwright/test'
import { createWorkspace, killApp, launchApp, timeDomToggle } from '../helpers/perf-harness'

// Round 1 (run 46212719592) showed the preload done ~1.1 s before the click in every launch (asis = settled). Round 2:
// `normal` against `nothreadcss` (the OxeChat chunk's stylesheets, injected by the idle preload, switched off before
// the click), with the open frame's script and style/layout time (long animation frames).
const VARIANTS = (process.env.SETTINGS_VARIANTS ?? 'normal,nothreadcss,normal,nothreadcss,normal,nothreadcss,normal,nothreadcss').split(',')

function log(tag: string, value: unknown): void { console.log(`[SETTINGS] ${tag} ${JSON.stringify(value)}`) }

test('OXE-536 diagnostic: Settings first open and the idle preload', async () => {
  test.setTimeout(600_000)
  for (const [index, variant] of VARIANTS.entries()) {
    const label = `${variant}#${index + 1}`
    const { app, page, pid } = await launchApp()
    try {
      await createWorkspace(page)
      if (variant !== 'asis') {
        await page.waitForFunction(() => performance.getEntriesByType('mark').some(mark => mark.name.startsWith('oxe:preload:') && !mark.name.includes('view-skipped')), undefined, { timeout: 20_000 }).catch(() => undefined)
        await page.waitForTimeout(300)
      }
      const before = await page.evaluate(() => {
        const marks = performance.getEntriesByType('mark').filter(mark => mark.name.startsWith('oxe:')).map(mark => [mark.name, Math.round(mark.startTime)])
        const chunks = performance.getEntriesByType('resource').filter(entry => /Settings|settingsPages|ThreadGrid|ThreadSidebar|usage|idlePreload/i.test(entry.name))
          .map(entry => [entry.name.split('/').pop(), Math.round(entry.startTime), Math.round((entry as PerformanceResourceTiming).responseEnd)])
        return { now: Math.round(performance.now()), marks, chunks }
      })
      const css = await page.evaluate((off) => {
        const sheets = [...document.styleSheets]
        let rules = 0, offRules = 0
        const list: Array<[string, number, boolean]> = []
        for (const sheet of sheets) {
          let count = 0
          try { count = sheet.cssRules.length } catch { /* cross-origin */ }
          const name = (sheet.href ?? 'inline').split('/').pop() ?? 'inline'
          const thread = /ThreadGrid|ThreadSidebar/.test(name)
          if (off && thread) { sheet.disabled = true; offRules += count }
          rules += count
          list.push([name, count, thread])
        }
        const w = window as unknown as { __loaf: unknown[] }
        w.__loaf = []
        try {
          new PerformanceObserver(entries => {
            for (const e of entries.getEntries() as unknown as Array<{ startTime: number; duration: number; renderStart: number; styleAndLayoutStart: number; scripts: Array<{ duration: number; sourceURL: string; invoker: string }> }>) {
              w.__loaf.push({ at: Math.round(e.startTime), dur: Math.round(e.duration), script: Math.round(e.scripts.reduce((a, x) => a + x.duration, 0)), render: Math.round(e.startTime + e.duration - e.renderStart), styleLayout: Math.round(e.startTime + e.duration - e.styleAndLayoutStart), src: e.scripts.slice(0, 3).map(x => `${x.invoker.slice(0, 40)} ${x.sourceURL.split('/').pop()} ${Math.round(x.duration)}`) })
            }
          }).observe({ type: 'long-animation-frame' })
        } catch { /* no LoAF */ }
        return { sheets: sheets.length, rules, offRules, list: list.filter(x => x[1] > 200) }
      }, variant === 'nothreadcss')
      log(`${label} css`, css)
      const clickAt = await page.evaluate(() => Math.round(performance.now()))
      const ms = await timeDomToggle(page, () => page.getByRole('button', { name: 'Open settings' }).click(), '.settings-center', true)
      const after = await page.evaluate(() => performance.getEntriesByType('resource').filter(entry => /Settings|settingsPages/i.test(entry.name))
        .map(entry => [entry.name.split('/').pop(), Math.round(entry.startTime), Math.round((entry as PerformanceResourceTiming).responseEnd)]))
      console.log(`[RESULT] Settings, first open (${variant}) n=1 median=${ms.toFixed(1)} first=${ms.toFixed(1)}`)
      log(`${label} at click`, before)
      await page.waitForTimeout(200)
      log(`${label} long frames from the click`, await page.evaluate((at) => ((window as unknown as { __loaf: Array<{ at: number }> }).__loaf).filter(f => f.at >= at - 20).map(f => ({ ...f, at: f.at - at })), clickAt))
      log(`${label} settings chunks after`, after)
      await page.evaluate(() => { for (const sheet of document.styleSheets) sheet.disabled = false })
      await page.getByRole('button', { name: 'Back to work', exact: true }).click()
      await page.locator('.settings-center').waitFor({ state: 'detached' })
      const again = await timeDomToggle(page, () => page.getByRole('button', { name: 'Open settings' }).click(), '.settings-center', true)
      log(`${label} second open`, Math.round(again * 10) / 10)
    } catch (error) {
      log(`${label} failed`, String(error).split('\n')[0])
    } finally {
      await killApp(app, pid)
    }
  }
})
