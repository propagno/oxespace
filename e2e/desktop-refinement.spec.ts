import { expect, test } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace, pinWorkspaceColor } from './helpers/launch'
import { seedGitRepo } from './helpers/seed'
import { togglePanel } from './helpers/panels'
import { openSettings } from './helpers/settings'
import { connectFromContainer } from './helpers/oxepod'
import { installThreadFixtures, openThreadWithState, registerThreadProject, setThreadState } from './helpers/thread-fixtures'
import { readFileSync, writeFileSync } from 'node:fs'
import type Catalog from '../shared/locales/en/oxequery.json'

const pt = JSON.parse(readFileSync('shared/locales/pt-BR/oxequery.json', 'utf8')) as typeof Catalog

for (const appearance of ['dark', 'light'] as const) for (const density of ['compact', 'comfortable'] as const) for (const locale of ['en-US', 'pt-BR'] as const) {
  const english = locale === 'en-US'
  test(`Desktop surfaces · ${appearance} · ${density} · ${locale}`, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(150000)
    const { app, page, workspaceRoot } = await launchApp({ appearance, density, locale })
    const capture = async (name: string) => {
      await page.mouse.move(0, 0)
      await page.evaluate(async () => { await document.fonts.ready })
      await page.screenshot({ animations: 'disabled', path: info.outputPath(name + '.png') })
    }
    // Electron zooms below the native minimum. capturePage includes the full window at that zoom.
    const resize = async (width: number) => {
      await layoutAtWidth(app, page, width, width === 1400 ? 850 : 720)
      await page.evaluate(async () => { await document.fonts.ready })
    }
    const snapshot = async (name: string) => {
      await page.evaluate(async () => {
        const transitions = document.getAnimations().filter(animation => animation instanceof CSSTransition)
        await Promise.allSettled(transitions.map(animation => animation.finished))
      })
      const boxes = await page.evaluate(() => {
        const regions = ['.changes-panel', '.changes-toolbar', '.changes-diff', '.oq-results', '.oq-results-bar', '.web-preview-address-input', '[data-tool-group]']
        return Array.from(document.querySelectorAll(regions.join(','))).filter(el => el.clientWidth).map(el => {
          const { x, y, width, height } = el.getBoundingClientRect()
          return { region: regions.find(key => el.matches(key)), x, y, width, height, overflow: el.scrollWidth - el.clientWidth }
        })
      })
      writeFileSync(info.outputPath(name + '.json'), JSON.stringify(boxes, null, 2))
      const image = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(info.outputPath(name + '.png'), Buffer.from(image, 'base64'))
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
        const collapse = page.getByTestId('workspace-review-panel').getByRole('button', { name: 'Collapse panel' })
        for (const width of [960, 800]) {
          await resize(width)
          await expect(collapse).toBeInViewport({ ratio: 1 })
          await expect.poll(async () => (await editor.boundingBox())!.height / (await panel.boundingBox())!.height).toBeGreaterThanOrEqual(0.5)
          const labels = panel.locator('.changes-ref > span')
          await expect(labels).toHaveCount(2)
          expect(await labels.evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth))).toBe(true)
          await snapshot('diff-' + width)
        }
        await resize(1400)
        const before = (await editor.boundingBox())!
        await files.press('Enter')
        await expect(panel.locator('.changes-files')).toBeHidden()
        await expect(files).toHaveAttribute('aria-expanded', 'false')
        await expect.poll(async () => {
          const expanded = (await editor.boundingBox())!
          return expanded.height * expanded.width
        }).toBeGreaterThan(before.height * before.width)
        await capture('diff-expanded')
        await resize(800)
        await expect(collapse).toBeInViewport({ ratio: 1 })
        const menus = page.locator('.pane-header .pane-actions-menu > button:visible')
        await expect(menus).toHaveCount(2)
        for (const menu of await menus.all()) {
          await expect(menu).toBeInViewport({ ratio: 1 })
          expect(await menu.evaluate(button => {
            const header = button.closest('.pane-header')!.getBoundingClientRect()
            const box = button.getBoundingClientRect()
            return box.left >= header.left && box.right <= header.right
          })).toBe(true)
        }
        await snapshot('diff-expanded-800')
        await resize(1400)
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
      await resize(800)
      await expect(tools.locator('[data-tool-group]').nth(1)).toBeInViewport({ ratio: 1 })
      await snapshot('settings-mcp-800')
      await resize(1400)
      await details.locator('summary').press('Enter')
      await expect(details.locator('dl').first()).toBeVisible()
      await capture('settings-mcp-details')
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await connectFromContainer(page, 'pg-dev', english ? undefined : {
        newConnection: pt.connections.new, fromContainer: 'De um contêiner em execução', container: 'Contêiner', save: pt.form.saveOpen
      })
      await expect(page.locator('.oq-editor .monaco-editor').first()).toBeVisible({ timeout: 15000 })
      await expect(page.locator('.oq-start:visible')).toContainText(/Execute a consulta para ver os resultados|Run the query to see results/)
      await capture('query')
      const toolbar = page.locator('.oq-editor-toolbar:visible')
      await expect(toolbar.locator('[data-oq-timeout]')).toBeVisible()
      expect(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      await page.locator('.oq-tree').getByRole('treeitem', { name: 'users', exact: true }).click({ position: { x: 12, y: 8 } })
      const results = page.locator('.oq-results:visible')
      await results.locator('.oq-grid-filter input').fill('bob')
      await expect(results.getByRole('gridcell', { name: 'bob', exact: true })).toBeVisible()
      await results.locator('.oq-grid-filter select').selectOption('0')
      const criterion = results.locator('.oq-grid-criteria button')
      await expect(criterion).toContainText('bob')
      await capture('criteria')
      await criterion.press('Enter')
      await expect(results.locator('.oq-grid-filter input')).toBeFocused()
      await results.locator('.oq-grid-filter select').selectOption('-1')
      await results.locator('.oq-grid-filter input').fill('bob')
      await expect(results.getByRole('gridcell', { name: 'bob', exact: true })).toBeVisible()
      const reason = results.locator('.oq-editor-bar-row > .oq-muted')
      await expect(reason).toBeVisible()
      for (const width of [800, 880, 940, 960, 1000, 1100, 1400]) {
        await resize(width)
        await expect.poll(() => results.evaluate(node => {
          const bar = node.querySelector('.oq-results-bar')!.getBoundingClientRect()
          const copy = node.querySelector('.oq-result-actions select')!.getBoundingClientRect()
          const extras = node.querySelector('.oq-extras')!.getBoundingClientRect()
          return node.scrollWidth <= node.clientWidth && copy.bottom <= bar.bottom && bar.bottom <= extras.top + 0.5
        }), { message: 'Result actions and table structure at ' + width }).toBe(true)
        await expect(reason).toBeInViewport({ ratio: 1 })
        if (width === 800 || width === 880 || width === 960) await snapshot('results-' + width)
        if (width === 800) {
          const plan = toolbar.locator('.oq-plan-menu button')
          await plan.press('Enter')
          await expect(page.getByRole('menuitem')).toHaveCount(3)
          await page.keyboard.press('Escape')
          await expect(plan).toBeFocused()
          await results.locator('.oq-columns button').first().press('Enter')
          await expect(results.locator('.oq-columns button').first()).toHaveAttribute('aria-expanded', 'true')
          await results.locator('.oq-columns button').first().press('Enter')
        }
      }
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      await expect(page.locator('[data-ui=prompt-card]').first()).toBeVisible()
      await capture('timeline')
      const access = page.locator('.thread-config-trigger.is-permissions:visible').first()
      await access.press('Enter', { timeout: 5000 })
      const options = page.locator('.thread-permission-options:visible')
      await expect(options).toBeVisible()
      const guide = options.locator('.thread-access-guide')
      await expect(guide).toBeHidden()
      await capture('access')
      const disclosure = options.locator('summary').first()
      await disclosure.press('Enter')
      await expect(guide).toBeVisible()
      await disclosure.press('Enter')
      await expect(guide).toBeHidden()
      await page.keyboard.press('Escape')
      await expect(options).toBeHidden()
      await setThreadState(app, workspaceRoot, 'approval')
      await expect(page.locator('[data-ui=row-attention]').first()).toBeVisible()
      await capture('approval')
      await resize(960)
      await snapshot('approval-960')
      await resize(1400)
      await page.keyboard.press('ControlOrMeta+Shift+a')
      const queue = page.getByRole('dialog').getByRole('listbox')
      await expect(queue).toBeFocused()
      await expect(queue.getByRole('option', { selected: true })).toHaveCount(1)
      const preview = page.getByRole('dialog').filter({ has: page.getByRole('listbox') })
      await expect(preview.locator('pre code')).toHaveText('npm run typecheck')
      expect(await preview.evaluate(el => {
        const exact = el.querySelector('pre code')
        const facts = el.querySelector('dl')
        return Boolean(exact && facts && (exact.compareDocumentPosition(facts) & Node.DOCUMENT_POSITION_FOLLOWING))
      })).toBe(true)
      await capture('queue')
      await page.keyboard.press('Escape')
      await expect(queue).toBeHidden()
      await expect(page.locator('[data-ui=row-attention]').first()).toBeVisible()
      await setThreadState(app, workspaceRoot, 'conversation')
      await page.locator('.thread-header-panel').and(page.getByRole('button', { name: /Browser|Preview|Navegador|Prévia/i })).first().click()
      const address = page.locator('.thread-review-host:visible .web-preview-address-input')
      await address.focus()
      await expect(address).toBeFocused()
      await expect(page.locator('.thread-review-host .web-preview-header')).toHaveCount(0)
      await expect(page.locator('.thread-review-host .web-preview-project')).toBeVisible()
      await capture('browser')
      await layoutAtWidth(app, page, 960, 720)
      await expect(address).toBeVisible()
      await capture('browser-narrow')
      let lastWidth = 0
      for (const width of [800, 960]) {
        await resize(width)
        await expect(address).toBeInViewport({ ratio: 1 })
        const size = await address.evaluate(input => ({ width: input.clientWidth, overflow: input.scrollWidth - input.clientWidth }))
        expect(size.overflow).toBe(0)
        expect(size.width).toBeGreaterThan(lastWidth)
        lastWidth = size.width
        await snapshot('browser-' + width)
      }
      const more = page.getByTestId('web-preview-more-actions').filter({ visible: true })
      await more.press('Enter')
      await expect(page.getByTestId('web-preview-overflow-menu')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(more).toBeFocused()
    } finally { await app.close() }
  })
}
