import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'
import { connectFromContainer, openView } from './helpers/oxepod'
import type Catalog from '../shared/locales/en/oxequery.json'

for (const pt of [true, false]) {
  const locale = pt ? 'pt-BR' : 'en-US'
  test('Ten mode changes keep Chat and Query in place · ' + locale, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(100000)
    const copy = JSON.parse(readFileSync('shared/locales/' + (pt ? locale : 'en') + '/oxequery.json', 'utf8')) as typeof Catalog
    const { app, page, workspaceRoot } = await launchApp({ locale, appearance: pt ? 'dark' : 'light', density: pt ? 'compact' : 'comfortable' })
    try {
      await layoutAtWidth(app, page, pt ? 1180 : 1440, 850)
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'running')
      const filter = page.locator('[data-ui="sidebar-filter"] input:visible').first()
      const draft = page.locator('textarea[data-thread-composer]:visible').first()
      await filter.fill('Checking')
      await draft.fill('Review project files')
      await draft.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(7, 14))
      await connectFromContainer(page, 'pg-dev', pt ? {
        newConnection: copy.connections.new, fromContainer: 'De um contêiner em execução', container: 'Contêiner', save: copy.form.saveOpen
      } : undefined)
      await page.locator('.oq-tree').getByRole('treeitem', { name: 'users', exact: true }).click({ position: { x: 12, y: 8 } })
      const results = page.locator('.oq-results:visible')
      const search = results.locator('.oq-grid-filter input')
      await search.fill('bob')
      await expect(results.getByRole('gridcell', { name: 'bob', exact: true })).toBeVisible()
      await app.evaluate(({ ipcMain }) => {
        const counts = { writes: 0, runs: 0 }
        Object.assign(globalThis, { continuityCounts: counts })
        ipcMain.removeHandler('terminal:write')
        ipcMain.handle('terminal:write', () => { counts.writes++ })
        // Instrument the existing mock only in this isolated Electron process.
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const original = handlers.get('oxeQuery:call')
        if (!original) throw new Error('Query fixture unavailable')
        ipcMain.removeHandler('oxeQuery:call')
        ipcMain.handle('oxeQuery:call', (event, request) => {
          if (['sql.run', 'sql.script', 'sql.apply'].includes(request.op)) counts.runs++
          return original(event, request)
        })
      })
      for (const mode of ['code', 'thread', 'data', 'thread', 'code', 'data', 'code', 'thread', 'data', 'thread'] as const) {
        await openView(page, mode)
        if (mode === 'thread') {
          await expect(draft).toHaveValue('Review project files')
          await expect(filter).toHaveValue('Checking')
          await expect(page.locator('.thread-heading').first()).toContainText('Checking project files')
          const selected = await draft.evaluate(el => {
            const field = el as HTMLTextAreaElement
            return field.value.slice(field.selectionStart, field.selectionEnd)
          })
          expect(selected).toBe('project')
        } else if (mode === 'data') {
          await expect(search).toHaveValue('bob')
          await expect(results.getByRole('gridcell', { name: 'bob', exact: true })).toBeVisible()
        }
      }
      await page.screenshot({ path: info.outputPath('continuity.png'), animations: 'disabled' })
      expect(await app.evaluate(() => (globalThis as unknown as { continuityCounts: unknown }).continuityCounts)).toEqual({ writes: 0, runs: 0 })
    } finally { await app.close() }
  })
}
