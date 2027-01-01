import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

test('W14 · two sessions retain their own drafts and history when resizing', async ({ browserName }, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(120_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'light', locale: 'en-US' })
  try {
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await layoutAtWidth(app, page, 1440, 860)
    await openThreadWithState(app, page, workspaceRoot, 'conversation')
    const primary = await page.evaluate(() => {
      if (!window.oxe.thread) throw Error('Missing thread API')
      return window.oxe.thread.read('e2e-thread')
    })
    if (!primary) throw Error('Missing primary snapshot')
    await app.evaluate(({ ipcMain }, snapshot) => {
      const other = {
        thread: { ...snapshot.thread, id: 'e2e-thread-chat', provider: 'codex', parentThreadId: snapshot.thread.id, title: 'Try another approach' },
        events: [{ type: 'message', id: 'other-event', role: 'assistant', text: 'Separate reply' }]
      }
      ipcMain.removeHandler('thread:read')
      ipcMain.handle('thread:read', (_event, id) => id === other.thread.id ? other : snapshot)
    }, primary)
    await page.getByRole('button', { name: 'Actions for Try another approach' }).click()
    await page.getByRole('menuitem', { name: 'Open to the side' }).click()
    const cells = page.locator('.thread-grid.is-split .thread-cell')
    await expect(cells).toHaveCount(2)
    const left = cells.first().getByRole('textbox', { name: 'Message' })
    const right = cells.last().getByRole('textbox', { name: 'Message' })
    await left.fill('Draft one')
    await right.fill('Draft two')
    for (const width of [1440, 800, 1440]) {
      await layoutAtWidth(app, page, width, 780)
      const selector = page.locator('.thread-compact-switch')
      if (width === 800) {
        await expect(selector).toBeVisible()
        await selector.getByRole('button').first().click()
        await expect(right).toBeHidden()
      } else {
        await expect(selector).toBeHidden()
      }
      await expect(left).toBeInViewport()
      await expect(left).toHaveValue('Draft one')
      if (width === 800) {
        await selector.getByRole('button').last().click()
        await expect(left).toBeHidden()
      }
      await expect(right).toBeInViewport()
      await expect(right).toHaveValue('Draft two')
      await expect(cells.first()).toContainText('HttpOnly')
      await expect(cells.last()).toContainText('Separate reply')
      await expect(cells.first()).not.toContainText('Separate reply')
      await expect(cells.last()).not.toContainText('HttpOnly')
      const shot = await app.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(info.outputPath('two-' + width + '.png'), Buffer.from(shot, 'base64'))
    }
    expect(await app.evaluate(() => (globalThis as unknown as { e2eThreadSends: string[] }).e2eThreadSends)).toEqual(['Start'])
  } finally { await app.close() }
})
