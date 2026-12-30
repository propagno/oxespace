import { expect, test } from '@playwright/test'
import { launchApp, openDemoWorkspace, resizeWindow } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

for (const appearance of ['dark', 'light'] as const) {
  test('evidence links in a completed answer open registered sibling reports ' + appearance, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(90000)
    const { app, page, workspaceRoot } = await launchApp({ appearance, locale: appearance === 'dark' ? 'pt-BR' : 'en-US' })
    const sibling = 'C:/Projetos/medidas'
    const report = sibling + '/dist/MEMORIA-1.6.27.md'
    const series = sibling + '/dist/resources-summary.json'
    const plan = sibling + '/docs/plans/oxechat-capacidade-1627.md'
    try {
      await resizeWindow(app, 1100, 820)
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await app.evaluate(({ ipcMain }, { root, sibling }) => {
        const g = globalThis as Record<string, unknown>
        g.e2eWorkspaceId = 'thread:e2e-project'
        for (const channel of ['thread:projects', 'thread:places', 'thread:resolve-path', 'fs:read-file']) ipcMain.removeHandler(channel)
        ipcMain.handle('thread:projects', () => ({ projects: [{
          projectId: 'e2e-project', displayName: 'repo', identityLabel: root,
          contexts: [root, sibling].map(rootPath => ({ rootPath, label: 'repo' }))
        }], unavailable: [] }))
        ipcMain.handle('thread:places', () => ({ places: [] }))
        ipcMain.handle('thread:resolve-path', (_, id, path) => {
          if (id !== 'e2e-thread') throw new Error('Wrong conversation')
          return { kind: 'found', path, placeId: null, via: 'absolute' }
        })
        ipcMain.handle('fs:read-file', (_, input) => {
          if (input.workspaceId !== 'thread:e2e-project' || input.rootPath !== sibling) throw new Error('Wrong checkout')
          return { content: input.relativePath.endsWith('.json') ? '{"samples":42,"cpu":1}' : '# ' + input.relativePath }
        })
      }, { root: workspaceRoot, sibling })
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      const text = '## Evidências\n\n- [Relatório detalhado da investigação](' + report + ')\n- [Séries temporais das medições](' + series + ')\n\n**Documento**\n\n[oxechat-capacidade-1627.md](' + plan + ')'
      await app.evaluate((_, text) => {
        const g = globalThis as unknown as Record<string, (s: unknown) => void>
        g.applyThreadState({ status: 'idle', title: 'Rust', events: [
          { type: 'message', id: 'q', role: 'user', text: 'Mostrar evidências' },
          { type: 'message', id: 'a', role: 'assistant', text },
          { type: 'completed', status: 'completed' }
        ] })
      }, text)
      const answer = page.locator('.thread-markdown').filter({ hasText: 'Relatório detalhado' })
      const links = answer.getByRole('link')
      await expect(links).toHaveCount(3)
      for (const path of [report, series, plan]) await expect(answer.getByText(path, { exact: true })).toBeVisible()
      for (const link of await links.all()) {
        const sameLine = await link.evaluate(anchor => {
          const icon = anchor.querySelector('svg')!.getBoundingClientRect()
          const label = document.createRange()
          label.selectNodeContents(anchor.childNodes[1])
          const text = label.getBoundingClientRect()
          return icon.top < text.bottom && icon.bottom > text.top
        })
        expect(sameLine).toBe(true)
      }
      await answer.screenshot({ path: info.outputPath(appearance + '-evidence.png') })
      for (const [index, expected] of ['dist/MEMORIA-1.6.27.md', '{"samples":42,"cpu":1}', 'docs/plans/oxechat-capacidade-1627.md'].entries()) {
        const opener = links.nth(index)
        const timeline = page.locator('.thread-timeline:visible')
        await opener.focus()
        const top = await timeline.evaluate(el => el.scrollTop)
        if (index === 1) await links.nth(index).press('Enter')
        else await links.nth(index).click()
        const dialog = page.getByRole('dialog')
        await expect(dialog).toBeVisible()
        await expect(dialog.locator(index === 1 ? 'pre' : 'h1')).toContainText(expected)
        await page.keyboard.press('Escape')
        await expect(dialog).toHaveCount(0)
        await expect(opener).toBeFocused()
        await expect.poll(async () => Math.abs(await timeline.evaluate(el => el.scrollTop) - top)).toBeLessThanOrEqual(1)
      }
    } finally { await app.close() }
  })
}
