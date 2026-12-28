import { expect, test } from '@playwright/test'
import { launchApp, openDemoWorkspace, resizeWindow } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

for (const appearance of ['dark', 'light'] as const) {
  for (const density of ['compact', 'comfortable'] as const) {
    const locale = appearance === 'dark' ? 'pt-BR' : 'en-US'
    test(`Chat controls · ${appearance} · ${density} · ${locale}`, async ({ browserName }, info) => {
      expect(browserName).toBe('chromium')
      test.setTimeout(90000)
      const { app, page, workspaceRoot } = await launchApp({ appearance, density, locale })
      try {
        await installThreadFixtures(app, workspaceRoot)
        await openDemoWorkspace(page, workspaceRoot)
        await registerThreadProject(app, page, workspaceRoot)
        await openThreadWithState(app, page, workspaceRoot, 'conversation')
        const nav = page.locator('.thread-navigation:visible')
        const field = page.locator('[data-thread-composer]:visible')
        const item = nav.locator('[data-thread-row] [data-ui="sidebar-row"][aria-current="page"]').first()
        await expect(item).toBeVisible()
        await page.evaluate(async () => { await document.fonts.ready })
        for (const width of [1400, 940]) {
          await resizeWindow(app, width, 850)
          await page.mouse.move(500, 400)
          await field.focus()
          const title = item.locator('[data-ui="row-title"]')
          const initial = (await title.boundingBox())!
          await page.screenshot({ path: info.outputPath(`chat-${width}.png`) })
          await item.focus()
          const focused = (await title.boundingBox())!
          expect(focused.x).toBeCloseTo(initial.x, 0)
          expect(focused.y).toBeCloseTo(initial.y, 0)
          await item.hover()
          await nav.screenshot({ path: info.outputPath(`navigation-${width}.png`) })
          const row = (await item.boundingBox())!
          const action = nav.locator('[data-thread-row]:has([aria-current="page"]) [data-testid="thread-row-action"]').first()
          const button = (await action.boundingBox())!
          expect(button.y + button.height / 2).toBeCloseTo(row.y + row.height / 2, 0)
          expect(focused.x + focused.width).toBeLessThanOrEqual(button.x)
          // The splitter's grab area extends beyond the navigation edge by design.
          for (const selector of ['.nav-panel', '.thread-project-list']) {
            const content = nav.locator(selector).first()
            await expect(content).toBeVisible()
            expect(await content.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
          }
          await field.focus()
          await field.press('Backspace')
          await expect(field).toBeFocused()
          const filter = nav.getByRole('searchbox')
          await filter.focus()
          await expect(nav.locator('.sidebar-state-filter')).toBeVisible()
          await nav.screenshot({ path: info.outputPath(`filter-${width}.png`) })
          await filter.press('Escape')
          await expect(nav.locator('.sidebar-state-filter')).toHaveCount(0)
        }
      } finally { await app.close() }
    })
  }
}
