import { expect, test } from '@playwright/test'
import { killApp, launchApp } from '../helpers/perf-harness'

// Separate from latency gates. The read counter changes the measured renderer.
test('first paint reuses the hydrated preferences on reload', async () => {
  const { app, page, pid } = await launchApp()
  try {
    const ready = page.getByTestId('btn-new-workspace')
    await ready.waitFor({ state: 'visible' })
    expect(await page.evaluate(() => ['oxe.sidebar.collapsed', 'oxe.sidebar.collapsed.code', 'oxe.sidebar.collapsed.thread']
      .filter(key => localStorage.getItem(key) !== null))).toEqual([])

    await page.addInitScript(() => {
      const read = Storage.prototype.getItem
      Storage.prototype.getItem = function (key) {
        if (key === 'oxe-settings') performance.mark('test:settings-read')
        return read.call(this, key)
      }
    })
    for (const [appearance, language] of [['light', 'pt-BR'], ['dark', 'en']] as const) {
      await page.evaluate(([appearance, language]) => {
        localStorage.setItem('oxe-settings', JSON.stringify({
          state: { appearance, language, motion: 'reduce', surfaceStyle: 'pure', colorScheme: 'flexoki' }, version: 12
        }))
      }, [appearance, language])
      await page.reload()
      await ready.waitFor({ state: 'visible' })
      const result = await page.evaluate(() => {
        const { mode, motion, surface, scheme } = document.documentElement.dataset
        return { mode, motion, surface, scheme, language: document.documentElement.lang,
          reads: performance.getEntriesByName('test:settings-read').length,
          restores: performance.getEntriesByName('oxe:restore-sidebar').length }
      })
      expect(result).toEqual({ mode: appearance, language, motion: 'reduce', surface: 'pure', scheme: 'flexoki', reads: 1, restores: 1 })
    }
  } finally { await killApp(app, pid) }
})
