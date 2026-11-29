/**
 * OXE-536 diagnostic (not an acceptance gate): why Settings' first open regresses against v1.6.2. Same flow as
 * e2e/perf-benchmark.spec.ts "modal surfaces" (launch, create a workspace, click Open settings, input → the frame where
 * .settings-center is present), with, at the click: the idle preload's marks (oxe:preload:*) and the load times of
 * the Settings and OxeChat chunks (resource timing). Variants per launch: `asis` (click as soon as the workspace is
 * up, as the benchmark does) and `settled` (click once the idle preload has left its mark). Lines start with [SETTINGS].
 */
import { test } from '@playwright/test'
import { createWorkspace, killApp, launchApp, timeDomToggle } from '../helpers/perf-harness'

const VARIANTS = (process.env.SETTINGS_VARIANTS ?? 'asis,settled,asis,settled,asis,settled').split(',')

function log(tag: string, value: unknown): void { console.log(`[SETTINGS] ${tag} ${JSON.stringify(value)}`) }

test('OXE-536 diagnostic: Settings first open and the idle preload', async () => {
  test.setTimeout(600_000)
  for (const [index, variant] of VARIANTS.entries()) {
    const label = `${variant}#${index + 1}`
    const { app, page, pid } = await launchApp()
    try {
      await createWorkspace(page)
      if (variant === 'settled') {
        await page.waitForFunction(() => performance.getEntriesByType('mark').some(mark => mark.name.startsWith('oxe:preload:') && !mark.name.includes('view-skipped')), undefined, { timeout: 20_000 }).catch(() => undefined)
        await page.waitForTimeout(300)
      }
      const before = await page.evaluate(() => {
        const marks = performance.getEntriesByType('mark').filter(mark => mark.name.startsWith('oxe:')).map(mark => [mark.name, Math.round(mark.startTime)])
        const chunks = performance.getEntriesByType('resource').filter(entry => /Settings|settingsPages|ThreadGrid|ThreadSidebar|usage|idlePreload/i.test(entry.name))
          .map(entry => [entry.name.split('/').pop(), Math.round(entry.startTime), Math.round((entry as PerformanceResourceTiming).responseEnd)])
        return { now: Math.round(performance.now()), marks, chunks }
      })
      const ms = await timeDomToggle(page, () => page.getByRole('button', { name: 'Open settings' }).click(), '.settings-center', true)
      const after = await page.evaluate(() => performance.getEntriesByType('resource').filter(entry => /Settings|settingsPages/i.test(entry.name))
        .map(entry => [entry.name.split('/').pop(), Math.round(entry.startTime), Math.round((entry as PerformanceResourceTiming).responseEnd)]))
      console.log(`[RESULT] Settings, first open (${variant}) n=1 median=${ms.toFixed(1)} first=${ms.toFixed(1)}`)
      log(`${label} at click`, before)
      log(`${label} settings chunks after`, after)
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
