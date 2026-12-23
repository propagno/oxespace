import { test, expect } from '@playwright/test'
import { freezeClock, launchApp, openDemoWorkspace, pinWorkspaceColor, resizeWindow, type Appearance } from '../helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject, THREAD_STATES, type ThreadStateName } from '../helpers/thread-fixtures'
import { expectSurface } from '../helpers/visual'

const THEMES: Appearance[] = ['light', 'dark']
// 'anatomy' is the brand conformance scene (BRD-25), not a visual baseline.
const STATES = (Object.keys(THREAD_STATES) as ThreadStateName[]).filter(state => state !== 'anatomy')

// Independent cases keep every approval, failure and workbench comparison visible in CI.
for (const theme of THEMES) for (const state of STATES) {
  test(`thread states — ${theme} — ${state}`, async () => {
    test.setTimeout(180_000)
    const { app, page, workspaceRoot, consoleErrors } = await launchApp({ appearance: theme })
    try {
      // Verbose view shows every action row, which keeps the catalogue deterministic.
      await page.evaluate(() => localStorage.setItem('oxe.thread.viewMode', 'verbose'))
      await page.reload()
      await page.waitForLoadState('load')
      await freezeClock(page)
      // Match the committed platform-specific captures, even on larger Windows desktops.
      const [width, height] = process.platform === 'win32' ? [1024, 728] : [1280, 800]
      await resizeWindow(app, width, height)
      await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height])
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await pinWorkspaceColor(page)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, state)
      await expect(page.locator('.thread-view')).toContainText(THREAD_STATES[state].title.split(' ')[0])
      await expectSurface(page, `thread-${state}-${theme}`, {
        // Time is frozen, so ages and countdowns are stable. Code terminals stay mounted
        // behind Thread: masking `.xterm` here would hide the conversation itself.
        hide: [page.locator('.app-statusbar [class*="path"]')]
      })
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
      expect(consoleErrors).toEqual([])
    } finally {
      await app.close()
    }
  })
}
