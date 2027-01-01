import { expect, test } from '@playwright/test'
import { COLOR_SCHEMES } from '../src/design/tokens/schemeIds'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'

test('Shared controls across all schemes, surfaces and densities', async ({ browserName }, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(180000)
  const { app, page, workspaceRoot } = await launchApp({ locale: 'en-US', appearance: 'dark' })
  try {
    await layoutAtWidth(app, page, 1512, 940)
    await openDemoWorkspace(page, workspaceRoot)
    await page.keyboard.press('Control+Shift+P')
    await page.keyboard.insertText('design system')
    await page.getByRole('option', { name: /design system viewer/i }).first().click()
    const catalog = page.getByRole('dialog', { name: 'Design system' })
    const sections = catalog.getByRole('navigation', { name: 'Design system sections' })
    await sections.getByRole('button', { name: 'Components', exact: true }).click()
    const picker = catalog.getByLabel('Color scheme', { exact: true })
    await page.evaluate(async () => { await document.fonts.ready })
    let combinations = 0
    for (const density of ['compact', 'comfortable']) {
      await catalog.locator('[role=radio][data-value=' + density + ']').first().click()
      for (const surface of ['default', 'pure']) {
        await catalog.locator('[role=radio][data-value=' + surface + ']').first().click()
        for (const scheme of COLOR_SCHEMES) {
          await picker.selectOption(scheme)
          await expect(catalog).toHaveAttribute('data-density', density)
          const samples = catalog.locator('[data-mode][data-scheme="' + scheme + '"][data-surface="' + surface + '"]')
          await expect(samples).toHaveCount(2)
          const colors = await samples.evaluateAll(els => els.map(el => {
            const css = getComputedStyle(el)
            return { ink: css.color, canvas: css.backgroundColor, visible: el.clientWidth > 0, mode: el.getAttribute('data-mode') }
          }))
          expect(colors.map(c => c.mode)).toEqual(['light', 'dark'])
          expect(colors[0].canvas).not.toEqual(colors[1].canvas)
          for (const color of colors) {
            expect(color.visible).toBeTruthy()
            expect(color.ink).not.toEqual(color.canvas)
          }
          combinations += colors.length
          if (surface === 'default' && density === 'compact') {
            await page.screenshot({ path: info.outputPath('theme-' + scheme + '.png'), animations: 'disabled' })
          }
        }
      }
    }
    console.log('[catalog]', combinations)
    await picker.selectOption('mandacaru')
    for (const width of [960, 1920]) {
      await layoutAtWidth(app, page, width, 820)
      await sections.getByRole('button', { name: 'States', exact: true }).click()
      await expect.poll(() => catalog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await page.screenshot({ path: info.outputPath('states-' + width + '.png'), animations: 'disabled' })
    }
  } finally {
    await app.close()
  }
})
