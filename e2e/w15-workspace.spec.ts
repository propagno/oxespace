import { expect, test } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'

for (const appearance of ['dark', 'light'] as const) {
  const locale = appearance === 'light' ? 'en-US' : 'pt-BR'
  test('W15 · pane identity and secondary actions at narrow widths · ' + locale, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(120_000)
    const { app, page, workspaceRoot } = await launchApp({ appearance, locale, density: appearance === 'dark' ? 'compact' : 'comfortable' })
    try {
      await openDemoWorkspace(page, workspaceRoot)
      const headers = page.getByTestId('pane-container').locator('[data-ui="pane-header"]:visible')
      await expect.poll(() => headers.count()).toBeGreaterThan(1)
      for (const width of [1440, 800]) {
        await layoutAtWidth(app, page, width, 820)
        await page.evaluate(async () => { await document.fonts.ready })
        for (const header of await headers.all()) {
          const trigger = header.locator('.pane-actions-menu > button[aria-haspopup="menu"]')
          await trigger.focus()
          await expect(trigger).toBeFocused()
          await expect(trigger).toBeInViewport({ ratio: 0.98 })
          await expect(trigger).toHaveAccessibleName(/\S/)
          await expect(header).toHaveAttribute('aria-current', 'true')
          await expect(page.locator('[data-ui="pane-header"][aria-current="true"]')).toHaveCount(1)
          await expect(header).not.toHaveCSS('box-shadow', 'none')
          await expect.poll(() => header.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
          await trigger.press('ArrowDown')
          const menu = page.getByTestId('pane-actions-menu')
          await expect(menu).toBeVisible()
          await expect(menu.locator('[role="menuitem"]:focus')).toHaveCount(1)
          await page.keyboard.press('End')
          await expect(menu.locator('[role="menuitem"]:focus')).toBeInViewport()
          await page.keyboard.press('Home')
          await expect(menu.locator('[role="menuitem"]:focus')).toBeInViewport()
          await page.keyboard.press('Escape')
          await expect(menu).toHaveCount(0)
          await expect(trigger).toBeFocused()
        }
        await page.screenshot({ path: info.outputPath('code-' + locale + '-' + width + '.png') })
      }
    } finally { await app.close() }
  })
}
