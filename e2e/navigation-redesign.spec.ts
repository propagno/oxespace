import { modeButton } from './helpers/modes'
import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('sidebar sessions and full-page settings preserve terminal DOM', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oxe-navigation-'))
  const repo = join(root, 'repo'); mkdirSync(repo)
  const app = await electron.launch({ args: [join(process.cwd(), 'e2e/electron-main.cjs')], env: {
    ...process.env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '1', OXESPACE_DB_PATH: join(root, 'db.sqlite3')
  } })
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByTestId('btn-new-workspace').click()
    await page.getByTestId('wizard-dir-input').fill(repo)
    await page.getByTestId('wizard-layout-card-2').click()
    await page.getByTestId('wizard-launch-btn').click()
    await expect(page.getByTestId('terminal-pane')).toHaveCount(2)
    await expect(modeButton(page, 'code')).toHaveAttribute('aria-selected', 'true')
    // The application menus sit behind one button (Windows and Linux; macOS keeps its native menu bar).
    if (process.platform !== 'darwin') {
      // From 1121 px the menus are listed in the title bar; a narrower window (a CI screen) keeps them behind one button.
      const menubar = page.getByRole('navigation', { name: 'Menu' })
      const appMenu = page.getByRole('button', { name: 'Application menu' })
      await expect.poll(async () => await menubar.isVisible() || await appMenu.isVisible()).toBe(true)
      if (await menubar.isVisible()) {
        for (const name of ['OXESpace', 'Workspace', 'View', 'Window']) await expect(menubar.getByRole('button', { name, exact: true })).toBeVisible()
        await menubar.getByRole('button', { name: 'OXESpace', exact: true }).click()
      } else {
        await appMenu.click()
        for (const name of ['OXESpace', 'Workspace', 'View', 'Window']) await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible()
        await page.getByRole('menuitem', { name: 'OXESpace', exact: true }).hover()
      }
      await expect(page.getByRole('menuitem', { name: /^Settings/ })).toBeVisible()
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await expect(page.getByRole('menu')).toHaveCount(0)
    }
    // Surfaces follow the design tokens of the active mode: panels (sidebar, work surface) on the window.
    const palette = await page.evaluate(() => {
      const token = (name: string) => { const el = document.createElement('span'); el.style.backgroundColor = `var(${name})`; document.body.append(el); const value = getComputedStyle(el).backgroundColor; el.remove(); return value }
      return {
        canvas: getComputedStyle(document.querySelector('.workspace-surface')!).backgroundColor,
        sidebar: getComputedStyle(document.querySelector('.sidebar')!).backgroundColor,
        titlebar: getComputedStyle(document.querySelector('.workbench-titlebar')!).backgroundColor,
        expected: { panel: token('--surface-base'), chrome: token('--surface-chrome') }
      }
    })
    expect(palette.canvas).toBe(palette.expected.panel)
    expect(palette.sidebar).toBe(palette.expected.chrome)
    expect(palette.titlebar).toBe(palette.expected.chrome)
    await expect(page.getByTestId('pane-session-row')).toHaveCount(2)
    await page.getByTestId('pane-session-row').last().click()
    await page.getByTestId('terminal-pane').first().evaluate(el => el.setAttribute('data-preserved', 'yes'))
    await page.screenshot({ path: test.info().outputPath('sidebar.png') })
    await page.getByRole('button', { name: 'Open settings' }).click()
    const nav = page.getByRole('navigation', { name: 'Settings categories' })
    await expect(nav.getByRole('button', { name: /^Appearance / })).toHaveAttribute('aria-current', 'page')
    await page.getByRole('button', { name: /^Terminal / }).click()
    await expect(page.getByRole('heading', { name: 'Terminal', exact: true })).toBeVisible()
    await page.getByRole('button', { name: /^General Navigation/ }).click()
    await expect(page.getByRole('heading', { name: 'General', exact: true })).toBeVisible()
    const settings = page.locator('.settings-center')
    // Settings fill the window below the title bar, which stays in view.
    expect(await settings.boundingBox()).toEqual({ x: 0, y: 36, width: 1280, height: 684 })
    await page.screenshot({ path: test.info().outputPath('settings-general.png') })
    // BRD-23 (OXE-100): the nav lists one scope at a time; the workspace's pages are behind the App/workspace switch.
    await page.getByRole('radiogroup', { name: 'Settings scope' }).getByRole('radio').last().click()
    await nav.getByRole('button', { name: /(^|: )General / }).last().click()
    await expect(page.getByRole('radio', { name: /Comfortable/ })).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('settings-workspace.png') })
    // A workspace change (density) applies at once (U2), so leaving asks nothing.
    await page.getByRole('radio', { name: /Comfortable/ }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Workspace settings saved' })).toBeVisible()
    await page.getByRole('button', { name: 'Back to work' }).click()
    await expect(page.getByRole('dialog', { name: 'Save your changes?' })).toHaveCount(0)
    await expect(settings).toHaveCount(0)
    await expect(page.locator('.terminal-pane[data-preserved="yes"]')).toHaveCount(1)
    // Settings deliberately restores terminal focus on the next animation
    // frame. Wait for that cleanup before testing a new keyboard destination.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const handle = page.getByRole('separator', { name: 'Sidebar width' })
    await handle.focus(); await page.keyboard.press('ArrowRight')
    await expect(handle).toHaveAttribute('aria-valuenow', '288')
    await page.reload()
    await expect(page.getByRole('separator', { name: 'Sidebar width' })).toHaveAttribute('aria-valuenow', '288')
    await page.getByRole('button', { name: 'Open settings' }).click()
    // BRD-23 (OXE-100): Settings reopens on the scope it was left in; the application's Appearance is in the App scope.
    await page.getByRole('radiogroup', { name: 'Settings scope' }).getByRole('radio', { name: 'App', exact: true }).click()
    await nav.getByRole('button', { name: /^Appearance / }).click()
    await expect(nav.getByRole('button', { name: /^Appearance / })).toHaveAttribute('aria-current', 'page')
    await page.setViewportSize({ width: 850, height: 650 })
    await expect(page.getByRole('group', { name: 'Settings category' })).toBeVisible()
    // The workspace's Projects and General are in its own scope.
    await page.getByRole('radiogroup', { name: 'Settings scope' }).getByRole('radio').last().click()
    await page.getByRole('group', { name: 'Settings category' }).getByRole('button', { name: 'Projects', exact: true }).click()
    await page.getByRole('group', { name: 'Settings category' }).getByRole('button', { name: 'General', exact: true }).click()
    await expect(page.getByRole('radiogroup', { name: 'Default shell profile' })).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('settings-compact.png') })
    await page.setViewportSize({ width: 1920, height: 1080 })
    // BRD-23 (OXE-100): back to the App scope; the nav lists sections, and Diagnostics is a page of Data & diagnostics.
    await page.getByRole('radiogroup', { name: 'Settings scope' }).getByRole('radio', { name: 'App', exact: true }).click()
    for (const category of ['Terminal', 'Notifications', 'About', 'Data & diagnostics']) {
      await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: new RegExp(`^${category}`) }).click()
      await expect(page.locator('.settings-center-main')).toBeVisible()
    }
    await page.getByRole('radiogroup', { name: 'Pages in this section' }).getByRole('radio', { name: 'Diagnostics', exact: true }).click()
    await page.screenshot({ path: test.info().outputPath('settings-diagnostics.png') })
    await expect(page.getByRole('heading', { name: 'Diagnostics', exact: true })).toBeVisible()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    // System motion follows the operating system through data-motion, which updates on the media change event.
    await expect.poll(() => page.locator('.app-shell').evaluate(el => parseFloat(getComputedStyle(el).transitionDuration))).toBeLessThanOrEqual(.001)
  } finally { await app.close() }
})
