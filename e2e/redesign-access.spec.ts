import { expect, test } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

for (const locale of ['pt-BR', 'en-US'] as const) {
  test('Codex access explanations and safe dismissal · ' + locale, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(90000)
    const pt = locale === 'pt-BR'
    const { app, page, workspaceRoot } = await launchApp({ appearance: 'dark', density: 'compact', locale })
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await layoutAtWidth(app, page, pt ? 1360 : 960, 820)
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      await app.evaluate(({ ipcMain }) => {
        const g = globalThis as unknown as { applyThreadState: (payload: unknown) => void; configured: number }
        g.configured = 0
        ipcMain.removeHandler('thread:configure')
        ipcMain.handle('thread:configure', () => { g.configured++; throw new Error('Unexpected modification') })
        g.applyThreadState({ status: 'idle', title: 'Frontend', provider: 'codex',
          extra: { access: 'full-access', approvalPolicy: 'on-request' }, events: [
            { type: 'message', id: 'q', role: 'user', text: 'Workspace' },
            { type: 'completed', status: 'completed' }
          ] })
      })
      const trigger = page.locator('.thread-config-trigger.is-permissions:visible').first()
      await expect(trigger).toHaveAttribute('data-access', 'full-access')
      await trigger.press('Enter')
      const options = page.locator('.thread-permission-options:visible')
      const guide = options.locator('.thread-access-guide')
      await expect(options).toBeVisible()
      await expect(guide).toBeHidden()
      await expect(options.locator('button[aria-pressed="true"]')).toHaveCount(2)
      await page.mouse.move(0, 0)
      await page.screenshot({ path: info.outputPath('codex-' + locale + '.png'), animations: 'disabled' })
      await options.locator('summary').press('Enter')
      await expect(guide).toContainText(workspaceRoot)
      await expect(guide.locator('strong')).toHaveCount(3)
      await page.keyboard.press('Escape')
      await expect(trigger).toBeFocused()
      await expect(options).toBeHidden()
      await trigger.press('Enter')
      await options.locator('button[aria-pressed]').last().press('Enter')
      const safe = page.locator('[data-dialog-cancel]')
      await expect(safe).toBeVisible()
      await expect(options).toBeHidden()
      await expect(safe).toBeFocused()
      const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ has: safe })
      await expect(dialog).toHaveAccessibleName(/\S/)
      await expect(safe).toHaveAccessibleName(/\S/)
      const tree = await dialog.ariaSnapshot()
      await info.attach('accessibility-' + locale, { body: tree.replaceAll(workspaceRoot, 'demo'), contentType: 'text/plain' })
      for (const key of ['Shift+Tab', 'Tab', 'Tab', 'Shift+Tab']) {
        await page.keyboard.press(key)
        await expect.poll(() => dialog.evaluate(node => node.contains(document.activeElement))).toBe(true)
      }
      await expect(safe).toBeFocused()
      await page.screenshot({ path: info.outputPath('confirm-' + locale + '.png'), animations: 'disabled' })
      await expect(safe).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(trigger).toBeFocused()
      expect(await app.evaluate(() => (globalThis as unknown as { configured: number }).configured)).toBe(0)
    } finally {
      await app.close()
    }
  })
}
