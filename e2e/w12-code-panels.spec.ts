import { expect, test } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { togglePanel } from './helpers/panels'

test('W12 · Code panel headings share a baseline and Delete keeps focus on the remaining controls', async ({ browserName }, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(120_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'dark', locale: 'en-US', density: 'compact' })
  try {
    await openDemoWorkspace(page, workspaceRoot)
    await layoutAtWidth(app, page, 1280, 820)
    for (const name of ['Commit & pull request', 'Files', 'Browser', 'Changes'] as const) await togglePanel(page, name)
    const stack = page.locator('.workspace-panel-stack:visible')
    const tabs = stack.locator('.workspace-panel-stack-tablist [role="tab"]')
    const header = stack.locator('.workspace-panel-stack-content > div:not([hidden]) [data-ui="dock-panel"] > header').first()
    const close = header.locator(':scope > button:last-child')
    await expect(tabs).toHaveCount(4)
    const heights: number[] = []
    for (const name of ['Git', 'Editor', 'Browser', 'Changes']) {
      const tab = stack.getByRole('tab', { name })
      await tab.press('Enter')
      await expect(tab).toHaveAttribute('aria-selected', 'true')
      await expect(tab).toHaveAttribute('aria-keyshortcuts', 'Delete')
      await expect(header.locator('h2')).not.toHaveText('')
      await expect(close).toBeInViewport()
      await expect(close).toHaveAccessibleName(/.+/)
      heights.push(await header.evaluate(el => el.getBoundingClientRect().height))
    }
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1)
    await layoutAtWidth(app, page, 960, 720)
    const active = stack.locator('.workspace-panel-stack-tablist [aria-selected="true"]')
    await expect(active).toHaveAccessibleName(/Changes/)
    await expect(close).toBeInViewport()
    await page.screenshot({ path: info.outputPath('panel-960.png') })
    for (const remaining of [3, 2, 1]) {
      await active.press('Delete')
      if (remaining === 1) {
        await expect(tabs).toHaveCount(0)
        await expect(close).toBeFocused()
      } else {
        await expect(tabs).toHaveCount(remaining)
        await expect(active).toBeFocused()
      }
    }
  } finally { await app.close() }
})
