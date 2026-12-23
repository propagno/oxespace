import { expect, test } from '@playwright/test'
import { launchApp, openDemoWorkspace, resizeWindow } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

for (const appearance of ['dark', 'light'] as const) {
  test('Chat navigation and composer ' + appearance, async ({browserName}, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(90000)
    const {app, page, workspaceRoot} = await launchApp({appearance, locale: appearance === 'dark' ? 'pt-BR' : 'en-US'})
    try {
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      for (const width of [1400, 940]) {
        await resizeWindow(app, width, 850)
        const nav = page.locator('.thread-navigation:visible')
        const shell = page.locator('.thread-composer-shell:visible')
        await expect(shell).toBeVisible()
        await expect(nav.locator('.agent-provider-icon').first()).toBeVisible()
        const composer = await shell.boundingBox()
        const turn = await page.locator('.thread-turn-fold:visible').first().boundingBox()
        expect(turn?.x).toBeCloseTo(composer!.x,0)
        expect(turn?.width).toBeCloseTo(composer!.width,0)
        await page.screenshot({path: info.outputPath(appearance + width + '.png')})
        const filters = nav.locator('.sidebar-state-filter [role=radio]')
        await filters.first().focus()
        await page.keyboard.press('ArrowRight')
        await expect(filters.nth(1)).toHaveAttribute('aria-checked','true')
        await expect(filters.nth(1)).toBeFocused()
        await page.keyboard.press('ArrowLeft')
        await expect(filters.first()).toHaveAttribute('aria-checked','true')
        await expect(filters.first()).toBeFocused()
      }
    } finally { await app.close() }
  })
}
