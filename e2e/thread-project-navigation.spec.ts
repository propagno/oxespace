import { modeButton } from './helpers/modes'
import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, mkdirSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

test('Thread projects and conversations survive restart without creating Code workspaces', async () => {
  test.setTimeout(120000)
  const root = mkdtempSync(join(tmpdir(), 'oxespace-thread-independent-'))
  const first = join(root, 'first-project'), second = join(root, 'second-project'), codeOnly = join(root, 'code-only')
  mkdirSync(first); mkdirSync(second); mkdirSync(codeOnly)
  for (const directory of [first, second, codeOnly]) execFileSync('git', ['init', directory], { windowsHide: true, stdio: 'ignore' })
  const env = { ...process.env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DB_PATH: join(root, 'app.sqlite3') }
  const launch = () => electron.launch({ args: [join(process.cwd(), 'e2e/electron-main.cjs')], env })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    // firstWindow can resolve while the real Main is still installing IPC. Replacing
    // handlers then races registration and can terminate Electron before the first click.
    await modeButton(page, 'thread').waitFor({ state: 'visible' })
    // CI runners have no agent CLI installed, and NewConversationScreen requires an installed agent before sending;
    // keep thread:create real (SQLite persistence) while stubbing readiness and making thread:send a no-op.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('agent:get-readiness')
      ipcMain.handle('agent:get-readiness', () => [{ provider: 'claude', command: 'claude', status: 'ready' }])
      ipcMain.removeHandler('thread:send')
      ipcMain.handle('thread:send', () => {})
    })
    await modeButton(page, 'thread').click()
    const add = async (path: string) => {
      await page.locator('.thread-navigation [data-ui="sidebar-section"]').getByRole('button', { name: 'Add project' }).click()
      await page.getByRole('textbox', { name: 'Project folder path' }).fill(path)
      await page.getByRole('dialog', { name: 'Add project' }).getByRole('button', { name: 'Add project', exact: true }).click()
      await expect(page.getByRole('dialog', { name: 'Add project' })).toHaveCount(0).catch(async () => {
        throw Error(await page.getByRole('dialog', { name: 'Add project' }).innerText())
      })
    }
    await add(first); await add(second); await add(first)
    await expect(page.locator('.thread-project-group')).toHaveCount(2)
    const codeId = await page.evaluate(async directory => (await window.oxe.workspace.create({ rootPath: directory, autoStart: false }) as { id: string }).id, codeOnly)
    await expect(page.locator('.thread-project-group')).toHaveCount(2)
    expect(await page.evaluate(async () => (await window.oxe.workspace.list()).length)).toBe(1)
    await modeButton(page, 'code').click()
    await page.evaluate(async id => window.oxe.workspace.delete(id), codeId)
    expect(await page.evaluate(async () => (await window.oxe.workspace.list()).length)).toBe(0)
    await expect(page.locator('[data-testid="sidebar-workspace-item"]')).toHaveCount(0)
    await modeButton(page, 'thread').click()
    await expect(page.locator('.thread-project-group')).toHaveCount(2)
    await page.getByRole('button', { name: 'New conversation in first-project' }).click()
    const start = page.getByTestId('new-conversation')
    await expect(start).toBeVisible()
    const opener = start.locator('[data-ui="composer"] textarea')
    await opener.fill('First project check')
    await opener.press('Enter')
    await expect(start).toBeHidden()
    await expect(page.locator('.thread-session-title')).toHaveCount(1)
    const savedTitle = (await page.locator('.thread-session-title').first().innerText()).trim()
    expect(savedTitle).toMatch(/First project check|New conversation/)
    await page.getByRole('button', { name: 'Actions for second-project' }).click()
    await page.getByRole('menuitem', { name: 'Remove project…' }).click()
    await page.getByRole('dialog', { name: 'Remove this project?' }).getByRole('button', { name: 'Remove project', exact: true }).click()
    await expect(page.locator('.thread-project-group')).toHaveCount(1)
    await modeButton(page, 'code').click()
    await expect(page.locator('[data-testid="sidebar-workspace-item"]')).toHaveCount(0)
    await app.close()

    app = await launch()
    page = await app.firstWindow()
    // The window opens on the view it last remembered, and Chromium writes that to disk a moment after the click:
    // closing right after "OxeCode" sometimes reopened in OxeChat, which has no "New workspace" button. That was the
    // timeout seen once in several runs on Linux (2026-11-12). The switch below is in every view and waits by itself.
    await modeButton(page, 'thread').click()
    await expect(page.locator('.thread-project-group')).toHaveCount(1)
    await expect(page.locator('.thread-session-title')).toContainText([savedTitle])
    await page.getByRole('button', { name: 'Removed projects (1)' }).click()
    await page.getByRole('menuitem', { name: /second-project/ }).click()
    await expect(page.locator('.thread-project-group')).toHaveCount(2)
    const relocated = join(root, 'second-relocated')
    for (let attempt = 0; attempt < 10; attempt++) {
      try { renameSync(second, relocated); break }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EBUSY' || attempt === 9) throw error
        await page.waitForTimeout(200)
      }
    }
    await page.getByRole('button', { name: 'Actions for second-project' }).click()
    await page.getByRole('menuitem', { name: 'Project settings' }).click()
    const settings = page.getByRole('dialog', { name: 'Chat project · second-project' })
    await expect(settings.locator('.thread-project-current-path')).toContainText(/second-project$/)
    await expect(settings.getByText('Relink missing directory')).toBeVisible()
    await expect(settings.getByRole('textbox', { name: 'New project directory' })).toBeVisible()
    await expect(settings.getByText(/ENOENT/)).toHaveCount(0)
    await settings.getByRole('textbox', { name: 'New project directory' }).fill(relocated)
    await settings.getByRole('button', { name: 'Relink directory' }).click()
    const relinked = page.getByRole('dialog', { name: 'Chat project · second-relocated' })
    await expect(relinked).toBeVisible()
    await page.getByRole('dialog', { name: 'Chat project · second-relocated' }).getByRole('button', { name: 'Close', exact: true }).click()
    await expect(page.getByRole('button', { name: 'New conversation in second-relocated' })).toBeVisible()
    await modeButton(page, 'code').click()
    await expect(page.locator('[data-testid="sidebar-workspace-item"]')).toHaveCount(0)
    await modeButton(page, 'thread').click()
    await page.getByRole('button', { name: 'Actions for second-relocated' }).click()
    await page.getByRole('menuitem', { name: 'Open in Code' }).click()
    await expect(page.locator('[data-testid="sidebar-workspace-item"]')).toHaveCount(1)
    await modeButton(page, 'thread').click()
    await expect(page.locator('.thread-project-group')).toHaveCount(2)
  } finally { await app.close() }
})
