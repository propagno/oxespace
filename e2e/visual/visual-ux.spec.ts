import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { layoutAtWidth, launchApp, openDemoWorkspace, type LaunchedApp } from '../helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject, setThreadState } from '../helpers/thread-fixtures'

// Capture the native viewport. Page screenshots can crop the renderer at Electron zoom factors above 1.
async function capture({ app, page }: LaunchedApp, name: string): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  const png = await app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
  const path = test.info().outputPath(name + '.png')
  writeFileSync(path, Buffer.from(png, 'base64'))
  await test.info().attach(name, { path, contentType: 'image/png' })
}

test('zoom preserves the active terminal and settings help dismisses before the parent', async () => {
  test.setTimeout(120_000)
  const session = await launchApp({ appearance: 'dark', locale: 'pt-BR' })
  const { app, page, workspaceRoot } = session
  try {
    await openDemoWorkspace(page, workspaceRoot)
    const shell = page.locator('.app-shell')
    await layoutAtWidth(app, page, 1280, 800)
    await expect(shell).not.toHaveClass(/sidebar-collapsed/)
    await layoutAtWidth(app, page, 320, 680)
    await expect(shell).toHaveClass(/sidebar-collapsed/)
    await expect.poll(() => page.locator('.workspace-surface').first().evaluate(el => el.clientWidth)).toBeGreaterThan(200)
    const menu = page.locator('.app-menu-button:visible')
    await expect(menu).toBeVisible()
    const addTerminal = page.getByTestId('workspace-topbar-add-terminal')
    await expect(page.locator('.sidebar-rail-workspace-btn.active')).toBeInViewport({ ratio: 1 })
    await expect(addTerminal).toBeInViewport({ ratio: 1 })
    await expect.poll(() => addTerminal.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await capture(session, 'shell-320')
    await menu.click()
    await expect(page.getByRole('menu').first()).toBeVisible()
    await capture(session, 'menu-320')
    await page.getByRole('menuitem', { name: 'Editar', exact: true }).focus()
    await page.keyboard.press('ArrowRight')
    const submenu = page.getByRole('menu').last()
    await expect(page.getByRole('menu')).toHaveCount(2)
    await expect.poll(() => submenu.evaluate(el => {
      const rect = el.getBoundingClientRect()
      return rect.left >= -1 && rect.right <= innerWidth + 1 && rect.top >= -1 && rect.bottom <= innerHeight + 1
    })).toBe(true)
    await capture(session, 'edit-320')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    for (const mode of ['thread', 'code']) {
      const button = page.locator(`[data-app-mode="${mode}"]`)
      await button.click()
      await expect(button).toHaveAttribute('aria-selected', 'true')
    }
    await layoutAtWidth(app, page, 1280, 800)
    await expect(shell).not.toHaveClass(/sidebar-collapsed/)
    await page.keyboard.press('Control+,')
    const settings = page.locator('.settings-center')
    await expect(settings).toBeVisible()
    await layoutAtWidth(app, page, 640, 800)
    const closeSettings = settings.getByRole('button', { name: 'Fechar configurações', exact: true })
    await expect(closeSettings).toBeInViewport({ ratio: 1 })
    await closeSettings.focus()
    await expect(closeSettings).toBeFocused()
    const select = settings.locator('.settings-compact-category select')
    await expect(select).toBeVisible()
    await select.focus()
    await page.keyboard.press('End')
    await expect.poll(() => select.evaluate(el => (el as HTMLSelectElement).selectedIndex)).toBe(await select.locator('option').count() - 1)
    const hint = settings.locator('[data-ui="info-hint"]:visible').first()
    await expect(hint).toHaveAccessibleName(/Detalhes/i)
    await hint.focus()
    await expect(hint).toHaveAttribute('aria-expanded', 'true')
    await capture(session, 'settings-help')
    await page.keyboard.press('Escape')
    await expect(hint).toHaveAttribute('aria-expanded', 'false')
    await expect(hint).toBeFocused()
    await expect(settings).toBeVisible()
    await capture(session, 'settings-dismissed')
    await page.keyboard.press('Escape')
    await expect(settings).toBeHidden()
  } finally {
    await app.close()
  }
})

test('command inspection does not approve a request and recovery guidance stays optional', async () => {
  test.setTimeout(120_000)
  const session = await launchApp({ appearance: 'light' })
  const { app, page, workspaceRoot } = session
  try {
    await layoutAtWidth(app, page, 1280, 800)
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await openThreadWithState(app, page, workspaceRoot, 'approval')
    const row = page.locator('[data-ui="row-attention"]')
    // The open thread owns the decision. The sidebar jumps to it and never offers a duplicate approval.
    const review = row.getByRole('button', { name: /Review/ })
    await expect(review).toBeVisible()
    await expect(row.getByRole('button', { name: 'Allow once' })).toHaveCount(0)
    await review.press('Enter')
    await expect(page.getByRole('button', { name: 'Allow once', exact: true })).toBeEnabled()
    // On an inactive thread, inspect via keyboard without submitting the request.
    await page.getByRole('button', { name: 'New conversation in repo' }).click()
    await expect(page.getByTestId('new-conversation')).toBeVisible()
    const trigger = row.getByRole('button', { name: /Inspect full command/ })
    await trigger.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Inspect full command' })
    await expect(dialog.locator('pre')).toHaveText('npm run typecheck')
    await capture(session, 'command')
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    await expect(row.getByRole('button', { name: 'Allow once' })).toBeEnabled()
    await page.locator('[data-ui="row-title"]').filter({ hasText: 'Update the Thread guide' }).click()
    await expect(review).toBeVisible()
    await setThreadState(app, workspaceRoot, 'usage-failure')
    const card = page.locator('[data-ui="failure-card"]')
    await expect(card).toBeVisible()
    await expect(card.locator('.thread-usage-window')).toHaveCount(2)
    await expect(card.locator('.thread-usage-window').first()).toBeVisible()
    await expect(page.locator('[data-ui="failure-backup-hint"]')).toHaveCount(0)
    await capture(session, 'usage')
  } finally {
    await app.close()
  }
})
