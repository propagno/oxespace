import { expect, test } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { connectFromContainer } from './helpers/oxepod'
import { readFileSync } from 'node:fs'
import type Catalog from '../shared/locales/en/oxequery.json'

for (const pt of [true, false]) {
  const locale = pt ? 'pt-BR' : 'en-US'
  test('Review Query draft before terminal paste · ' + locale, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(90000)
    const copy = JSON.parse(readFileSync('shared/locales/' + (pt ? locale : 'en') + '/oxequery.json', 'utf8')) as typeof Catalog
    const { app, page, workspaceRoot } = await launchApp({ locale, appearance: pt ? 'dark' : 'light', density: pt ? 'compact' : 'comfortable' })
    try {
      await layoutAtWidth(app, page, pt ? 1180 : 1440, 850)
      await openDemoWorkspace(page, workspaceRoot)
      await app.evaluate(({ ipcMain }) => {
        const state = globalThis as unknown as { writes: string[] }
        state.writes = []
        ipcMain.removeHandler('terminal:status')
        ipcMain.removeHandler('terminal:write')
        ipcMain.handle('terminal:status', () => ({ running: true, sessionId: 'test-pty', seq: 1, altScreen: false }))
        ipcMain.handle('terminal:write', (_, input) => { if (input.pasteTarget) state.writes.push(input.data) })
      })
      await connectFromContainer(page, 'pg-dev', pt ? {
        newConnection: copy.connections.new, fromContainer: 'De um contêiner em execução', container: 'Contêiner', save: copy.form.saveOpen
      } : undefined)
      await page.getByRole('button', { name: copy.ask.button }).click()
      await page.getByRole('menuitem', { name: copy.ask.write }).click()
      const draft = page.getByRole('textbox', { name: copy.ask.request })
      const text = pt ? 'Liste os pedidos por cliente.' : 'List orders by customer.'
      await draft.fill(text)
      const start = page.getByRole('button', { name: copy.ask.paste, exact: true })
      await start.click()
      const target = page.getByRole('combobox', { name: pt ? 'Terminal de destino' : 'Destination terminal' })
      await expect(target).toHaveValue('')
      await expect(page.getByRole('dialog').filter({ has: target }).last().getByText('Query', { exact: true })).toBeVisible()
      await target.selectOption({ index: 1 })
      await page.getByRole('button', { name: pt ? 'Mostrar prévia' : 'Show preview' }).click()
      await expect(page.getByRole('dialog').locator('pre').last()).toContainText(text)
      await page.screenshot({ path: info.outputPath('paste.png'), animations: 'disabled' })
      const writes = () => app.evaluate(() => (globalThis as unknown as { writes: string[] }).writes)
      await page.keyboard.press('Escape')
      await expect(draft).toHaveValue(text)
      expect(await writes()).toEqual([])
      await start.click()
      await expect(target).toHaveValue('')
      await target.selectOption({ index: 1 })
      await page.getByRole('button', { name: pt ? 'Colar' : 'Paste', exact: true }).click()
      await expect.poll(writes).toEqual([expect.stringContaining(text)])
      await expect(page.getByRole('status').filter({ hasText: pt ? /colado no terminal/i : /Pasted into the terminal/ })).toBeVisible()
      expect((await writes())[0].endsWith('\x1b[201~')).toBe(true)
    } finally { await app.close() }
  })
}
