import { expect, test } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace, pinWorkspaceColor } from './helpers/launch'
import { seedGitRepo } from './helpers/seed'
import { togglePanel } from './helpers/panels'
import { openSettings } from './helpers/settings'
import { connectFromContainer } from './helpers/oxepod'
import { installThreadFixtures, openThreadWithState, registerThreadProject, setThreadState } from './helpers/thread-fixtures'
import { readFileSync } from 'node:fs'
import type Catalog from '../shared/locales/en/oxequery.json'

const pt = JSON.parse(readFileSync('shared/locales/pt-BR/oxequery.json', 'utf8')) as typeof Catalog

for (const appearance of ['dark', 'light'] as const) {
  const english = appearance === 'dark'
  const locale = english ? 'en-US' : 'pt-BR'
  const density = english ? 'compact' : 'comfortable'
  test(`Desktop surfaces · ${appearance} · ${density} · ${locale}`, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(150000)
    const { app, page, workspaceRoot } = await launchApp({ appearance, density, locale })
    const capture = async (name: string) => {
      await page.mouse.move(0, 0)
      await page.evaluate(async () => { await document.fonts.ready })
      await page.screenshot({ animations: 'disabled', path: info.outputPath(name + '.png') })
    }
    try {
      await layoutAtWidth(app, page, 1400, 850)
      await installThreadFixtures(app, workspaceRoot)
      seedGitRepo(workspaceRoot, { withBranchChanges: true })
      await openDemoWorkspace(page, workspaceRoot)
      await pinWorkspaceColor(page)
      await registerThreadProject(app, page, workspaceRoot)
      await expect(page.getByTestId('terminal-pane').first()).toBeVisible()
      await capture('code')
      await expect(page.locator('header button:not([data-ui]):not([role=tab]), aside button:not([data-ui]):not([role=tab])')).toHaveCount(0)
      if (english) {
        await togglePanel(page, 'Changes')
        const panel = page.getByTestId('changes-panel')
        await panel.getByRole('treeitem', { name: 'app.ts' }).first().click()
        await expect(panel.locator('.monaco-diff-editor').first()).toContainText('CHANGED', { timeout: 15000 })
        await capture('diff')
        const files = panel.getByRole('button', { name: 'Changed files', exact: true })
        const editor = panel.locator('.changes-diff')
        const before = (await editor.boundingBox())!
        await files.press('Enter')
        await expect(panel.locator('.changes-files')).toBeHidden()
        await expect(files).toHaveAttribute('aria-expanded', 'false')
        await expect.poll(async () => {
          const expanded = (await editor.boundingBox())!
          return expanded.height * expanded.width
        }).toBeGreaterThan(before.height * before.width)
        await capture('diff-expanded')
        await files.press('Space')
        await expect(panel.locator('.changes-files')).toBeVisible()
        await expect(panel.locator('.monaco-diff-editor').first()).toContainText('CHANGED')
        await togglePanel(page, 'Changes')
      }
      await openSettings(page)
      const dialog = page.getByRole('dialog').first()
      await expect(dialog).toBeVisible()
      await capture('settings')
      const categories = dialog.locator('.settings-center-nav nav button')
      const current = dialog.locator('.settings-center-nav nav [aria-current="page"]')
      const original = await current.textContent()
      await current.press('End')
      await expect(categories.last()).toBeFocused()
      await categories.last().press('Home')
      await expect(categories.first()).toBeFocused()
      await categories.first().press('ArrowDown')
      await expect(categories.nth(1)).toBeFocused()
      await expect(current).toHaveText(original!)
      await categories.nth(1).press('ArrowUp')
      await page.keyboard.press('Enter')
      await expect(categories.first()).toHaveAttribute('aria-current', 'page')
      await categories.filter({ hasText: /MCP/i }).first().click()
      const tools = dialog.getByTestId('tools-settings')
      await expect(tools).toBeVisible()
      const details = tools.locator('details').filter({ has: page.locator('dl') }).first()
      await expect(details).toBeVisible()
      await capture('settings-mcp')
      await details.locator('summary').press('Enter')
      await expect(details.locator('dl').first()).toBeVisible()
      await capture('settings-mcp-details')
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await connectFromContainer(page, 'pg-dev', english ? undefined : {
        newConnection: pt.connections.new, fromContainer: 'De um contêiner em execução', container: 'Contêiner', save: pt.form.saveOpen
      })
      await expect(page.locator('.oq-editor .monaco-editor').first()).toBeVisible({ timeout: 15000 })
      await capture('query')
      const toolbar = page.locator('.oq-editor-toolbar:visible')
      await expect(toolbar.locator('[data-oq-timeout]')).toBeVisible()
      expect(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      await expect(page.locator('[data-ui=prompt-card]').first()).toBeVisible()
      await capture('timeline')
      await setThreadState(app, workspaceRoot, 'approval')
      await expect(page.locator('[data-ui=row-attention]').first()).toBeVisible()
      await capture('approval')
      await page.keyboard.press('ControlOrMeta+Shift+a')
      const queue = page.getByRole('dialog').getByRole('listbox')
      await expect(queue).toBeFocused()
      await expect(queue.getByRole('option', { selected: true })).toHaveCount(1)
      await capture('queue')
      await page.keyboard.press('Escape')
      await expect(queue).toBeHidden()
      await expect(page.locator('[data-ui=row-attention]').first()).toBeVisible()
      await setThreadState(app, workspaceRoot, 'conversation')
      await page.locator('.thread-header-panel').and(page.getByRole('button', { name: /Browser|Preview|Navegador|Prévia/i })).first().click()
      const address = page.locator('.thread-review-host:visible .web-preview-address-input')
      await address.focus()
      await expect(address).toBeFocused()
      await capture('browser')
      await layoutAtWidth(app, page, 960, 720)
      await expect(address).toBeVisible()
      await capture('browser-narrow')
    } finally { await app.close() }
  })
}
