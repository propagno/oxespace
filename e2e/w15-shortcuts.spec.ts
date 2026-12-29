import { expect, test } from '@playwright/test'
import { launchApp, layoutAtWidth } from './helpers/launch'
import { openSettings, openSettingsPage } from './helpers/settings'

test('W15 · shortcut reset explains hidden changes and preserves keyboard focus', async ({ browserName }, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(90_000)
  const { app, page } = await launchApp({ locale: 'en-US', density: 'comfortable', appearance: 'light' })
  try {
    await layoutAtWidth(app, page, 1280, 840)
    await openSettings(page)
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await openSettingsPage(settings, 'Keyboard')
    const keyboard = settings.getByTestId('keyboard-settings')
    const row = keyboard.locator('[data-keybinding="sidebar.toggle"]')
    const disable = row.getByRole('button', { name: /Turn off shortcut/ })
    await disable.press('Enter')
    const code = keyboard.getByRole('radio', { name: 'Code', exact: true })
    await code.press('Space')
    await expect(row).toHaveCount(0)
    const reset = keyboard.getByRole('button', { name: 'Reset all shortcuts' })
    await reset.focus()
    await reset.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('reset.png') })
    await expect(reset).toHaveAccessibleDescription('Includes shortcuts hidden by filters.')
    await reset.press('Enter')
    await expect(reset).toBeDisabled()
    await expect(reset).toHaveAccessibleDescription('All shortcuts use their defaults.')
    await expect(settings.locator(':focus')).toHaveCount(1)
    await page.keyboard.press('Shift+Tab')
    await expect(settings.locator(':focus')).toHaveCount(1)
    await keyboard.getByRole('radio', { name: 'All', exact: true }).press('Space')
    await expect(disable).toBeEnabled()
  } finally { await app.close() }
})
