import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSettings, openSettingsPage } from './helpers/settings'

test('Settings stays usable in short windows and renders updater states', async () => {
  test.setTimeout(90000)
  const root = mkdtempSync(join(tmpdir(), 'oxe-settings-desktop-'))
  const app = await electron.launch({ args: [join(process.cwd(), 'e2e/electron-main.cjs')], env: {
    ...process.env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '1', OXESPACE_DB_PATH: join(root, 'app.sqlite3')
  } })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ ipcMain }) => {
      for (const channel of ['app:get-update-state', 'agent:list', 'agent:get-readiness', 'agent:compatibility']) ipcMain.removeHandler(channel)
      // A Claude CLI newer than the one the nightly contract check verified.
      ipcMain.handle('agent:list', () => [{ agentProfileId: 'builtin-claude', name: 'Claude Code', provider: 'claude', command: 'claude', commandTemplate: 'claude', isBuiltin: true }])
      ipcMain.handle('agent:get-readiness', () => [{ provider: 'claude', command: 'claude', status: 'ready', version: '2.2.0 (Claude Code)' }])
      ipcMain.handle('agent:compatibility', () => ({ checkedAt: '2026-10-22T06:20:00Z', ok: true, providers: { claude: { ok: true, versions: { 'ubuntu-latest': '2.1.306' } } } }))
      ipcMain.handle('app:get-update-state', () => ({ status: 'disabled', currentVersion: '0.13.0', availableVersion: null, progress: null, error: null, lastCheckedAt: null, preferences: { mode: 'auto', pinnedVersion: null } }))
    })
    await openSettings(page)
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await expect(settings).toBeVisible()
    await settings.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: /^Agents/ }).click()
    await expect(settings.getByTestId('provider-contract-claude')).toHaveText('Newer than checked')
    await expect(settings.getByTestId('provider-contract-claude')).toHaveAttribute('title', /newer than 2\.1\.306/)
    // v1.7: the nav lists 8 sections; Notifications, About and Diagnostics live inside General and Data & System.
    const categories = [['general', 'General'], ['providers', 'Agents & Accounts'], ['terminal', 'Terminal & Shortcuts'], ['notifications', 'General', 'Notifications'], ['about', 'Data & System', 'About'], ['diagnostics', 'Data & System', 'Diagnostics']]
    for (const width of [1440, 1280, 900, 600]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : width === 1280 ? 720 : 600 })
      if (width === 600) {
        const layout = await settings.evaluate(el => {
          const main = el.querySelector('.settings-center-main')!.getBoundingClientRect()
          const nav = el.querySelector('.settings-center-nav')!.getBoundingClientRect()
          return { mainWidth: main.width, navHeight: nav.height, navBottom: nav.bottom, mainTop: main.top }
        })
        expect(layout.mainWidth).toBeGreaterThan(500)
        expect(layout.navHeight).toBeLessThan(150)
        expect(layout.mainTop).toBeGreaterThanOrEqual(layout.navBottom)
      }
      for (const [id, label, pageName] of categories) {
        if (width < 900) {
          const picker = settings.getByRole('combobox', { name: 'Settings category', exact: true })
          // A category may carry a count, e.g. Agents & Accounts (1).
          const name = new RegExp('^' + label + '(?: \\(\\d+\\))?$')
          const option = picker.getByRole('option', { name })
          await picker.selectOption({ label: await option.innerText() })
          await expect(picker.locator('option:checked')).toHaveText(name)
        } else await settings.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: new RegExp(`^${label}`) }).click()
        if (pageName) await settings.getByRole('tablist', { name: 'Pages in this section' }).getByRole('tab', { name: pageName, exact: true }).click()
        expect(await settings.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
        const scroller = settings.locator('.settings-center-content')
        expect(await scroller.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
        expect(await scroller.evaluate(el => el.scrollTop)).toBe(0)
        if (id === 'about') {
          await expect(settings.getByTestId('btn-check-app-updates')).toBeEnabled()
          // R4 took RTK out: no RTK card and no update button for it.
          await expect(settings.getByTestId('settings-rtk-update')).toHaveCount(0)
          await expect(settings.getByTestId('btn-update-rtk')).toHaveCount(0)
        }
        await settings.screenshot({ path: test.info().outputPath(`${width}-${id}.png`) })
        await scroller.evaluate(el => { el.scrollTop = el.scrollHeight })
        const end = await scroller.evaluate(el => ({ bottom: el.getBoundingClientRect().bottom, contentBottom: el.firstElementChild!.getBoundingClientRect().bottom }))
        expect(end.contentBottom).toBeLessThanOrEqual(end.bottom + 1)
        if (width > 760) await expect(settings.getByRole('button', { name: 'Close settings', exact: true })).toBeVisible()
        await expect(settings.getByRole('button', { name: 'Back to work', exact: true })).toBeVisible()
      }
    }
    await page.setViewportSize({ width: 960, height: 640 })
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1.5) })
    await expect.poll(() => settings.evaluate(el => el.querySelector('.settings-center-main')!.getBoundingClientRect().width)).toBeGreaterThan(500)
    expect(await settings.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await expect(settings.getByRole('button', { name: 'Back to work' })).toBeVisible()
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1) })
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.keyboard.press('Control+f')
    await expect(settings.getByRole('searchbox', { name: 'Search settings' })).toBeFocused()
    await settings.getByRole('searchbox', { name: 'Search settings' }).fill('health')
    const nav = settings.getByRole('navigation', { name: 'Settings categories' })
    await expect(nav.getByRole('button')).toHaveCount(1)
    await expect(nav.getByRole('button', { name: /^Data & System/ })).toBeVisible()
    await settings.getByRole('searchbox', { name: 'Search settings' }).clear()
    await nav.getByRole('button', { name: /^Data & System/ }).click()
    await settings.getByRole('tablist', { name: 'Pages in this section' }).getByRole('tab', { name: 'About', exact: true }).click()
    // How the app updates is the person's choice, and it is saved.
    const updateMode = settings.getByRole('radiogroup', { name: 'How OXESpace updates' })
    await expect(updateMode.getByRole('radio', { name: 'Automatic' })).toHaveAttribute('aria-checked', 'true')
    await updateMode.getByRole('radio', { name: 'Off' }).click()
    await expect(settings.getByTestId('app-update-mode-hint')).toContainText('Never checks on its own')
    await settings.getByRole('switch', { name: /^Stay on v/ }).click()
    await expect(settings.getByTestId('app-update-mode-hint')).toContainText(/Staying on v/)
    const savedPreferences = await app.evaluate(({ app: electronApp }) => {
      const fs = process.getBuiltinModule('node:fs') as typeof import('node:fs'), path = process.getBuiltinModule('node:path') as typeof import('node:path')
      return fs.readFileSync(path.join(electronApp.getPath('userData'), 'update-preferences.json'), 'utf8')
    })
    expect(JSON.parse(savedPreferences)).toMatchObject({ mode: 'off', pinnedVersion: expect.any(String) })
    // Fresh installs follow the build channel. Exercise both choices and verify each on disk.
    const version: string = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')).version
    const startsOnBeta = version.includes('-')
    const beta = settings.getByRole('switch', { name: /^Receive beta versions/ })
    await expect(beta).toHaveAttribute('aria-checked', String(startsOnBeta))
    for (const enabled of [!startsOnBeta, startsOnBeta]) {
      await beta.click()
      await expect(beta).toHaveAttribute('aria-checked', String(enabled))
      await expect.poll(async () => JSON.parse(await app.evaluate(({ app: electronApp }) => {
        const fs = process.getBuiltinModule('node:fs') as typeof import('node:fs'), path = process.getBuiltinModule('node:path') as typeof import('node:path')
        return fs.readFileSync(path.join(electronApp.getPath('userData'), 'update-preferences.json'), 'utf8')
      })).channel).toBe(enabled ? 'beta' : 'stable')
    }
    await settings.getByRole('switch', { name: /^Stay on v/ }).click()
    await updateMode.getByRole('radio', { name: 'Automatic' }).click()
    await page.evaluate(() => { document.documentElement.dataset.theme = 'one-dark' })
    await settings.screenshot({ path: test.info().outputPath('1280-updates-one-dark.png') })
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send('app:update-state', { status: 'downloading', currentVersion: '0.13.0', availableVersion: '0.14.0', progress: 42, error: null, lastCheckedAt: Date.now() })
    })
    await expect(settings.getByRole('meter')).toHaveAttribute('aria-valuenow', '42')
    await settings.screenshot({ path: test.info().outputPath('1280-updates-downloading.png') })
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send('app:update-state', { status: 'downloaded', currentVersion: '0.13.0', availableVersion: '0.14.0', progress: 100, error: null, lastCheckedAt: Date.now() })
    })
    await expect(settings.getByTestId('btn-install-app-update')).toBeVisible()
    await settings.screenshot({ path: test.info().outputPath('1280-updates-ready.png') })
    await page.keyboard.press('Escape')
    await expect(settings).not.toBeVisible()
    await page.getByRole('button', { name: 'Restart to update' }).click()
    await expect(page.getByRole('dialog', { name: 'OXESpace update' }).getByRole('button', { name: 'Restart now' })).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('titlebar-update-ready.png') })
    await page.keyboard.press('Escape')
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send('app:update-state', { status: 'available', installMode: 'manual', currentVersion: '0.13.0', availableVersion: '0.14.0', progress: null, error: null, lastCheckedAt: Date.now() })
    })
    await page.getByRole('button', { name: 'Update to 0.14.0' }).click()
    await expect(page.getByRole('dialog', { name: 'OXESpace update' }).getByRole('link', { name: 'Open releases page' })).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('titlebar-update-manual.png') })
  } finally { await app.close() }
})

test('Settings shows the policy files that apply, their rules and a file set aside, read only', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oxe-settings-policy-'))
  const app = await electron.launch({ args: [join(process.cwd(), 'e2e/electron-main.cjs')], env: {
    ...process.env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '1', OXESPACE_DB_PATH: join(root, 'app.sqlite3')
  } })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('policy:get')
      ipcMain.handle('policy:get', () => ({
        locations: [{ layer: 'user', path: '/home/me/policy.json' }, { layer: 'managed', path: '/etc/oxespace/policy.json' }],
        sources: [{ layer: 'managed', path: '/etc/oxespace/policy.json', organization: 'Acme', rules: [{ effect: 'deny', action: 'integration.use', resource: 'db:prod*' }] }],
        problems: ['/home/me/policy.json: not valid JSON']
      }))
    })
    await openSettings(page)
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await openSettingsPage(settings, 'Agents & permissions', 'Approvals and safety')
    const policy = settings.getByTestId('policy-settings')
    await expect(policy.getByRole('heading', { name: 'Managed · Acme' })).toBeVisible()
    await expect(policy.getByRole('list', { name: 'Managed rules' })).toContainText('integration.use · db:prod*')
    await expect(policy.getByRole('alert')).toHaveText('Not applied: /home/me/policy.json: not valid JSON')
    await expect(policy).toContainText('This file has an error and is ignored.')
    await expect(policy.getByRole('textbox')).toHaveCount(0)
  } finally {
    await app.close()
  }
})
