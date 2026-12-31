import { expect, test } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

for (const pt of [true, false]) {
  const locale = pt ? 'pt-BR' : 'en-US'
  test('Read and compare loaded replies without sending or losing the draft · ' + locale, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(90000)
    const { app, page, workspaceRoot } = await launchApp({ appearance: pt ? 'dark' : 'light', density: pt ? 'compact' : 'comfortable', locale })
    try {
      await layoutAtWidth(app, page, pt ? 1480 : 1090, 850)
      const other = 'Keep the session identifier in a secure cookie.'
      await installThreadFixtures(app, workspaceRoot, other)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await app.evaluate((_electron, root) => {
        const extra = [
          ['review', 'approval', 'Revisar dependências', 'codex'],
          ['build', 'running', 'Validar compilação', 'claude'],
          ['test', 'running', 'Testes de integração', 'codex'],
          ['retry', 'failed', 'Analisar a execução anterior', 'claude']
        ]
        const state = globalThis as unknown as { e2eExtraThreads: unknown[]; e2eWorkspaceId: string }
        state.e2eExtraThreads = extra.map(([id, status, title, provider], index) => ({
          id, status, title, provider, workspaceId: state.e2eWorkspaceId, rootPath: root, projectId: 'e2e-project',
          createdAt: 1791980400000, updatedAt: 1791980400000 - index * 60000, pinned: false, nativeSessionId: null
        }))
      }, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      const reader = page.getByTestId('thread-answer-reader')
      const draft = page.locator('.thread-cell').first().getByRole('textbox').first()
      await draft.fill('WIP')
      const work = page.getByTestId('work-center-open')
      await work.press('Enter')
      const center = page.getByTestId('work-center')
      await expect(center).toContainText('Try another approach')
      await expect(center.locator('section[data-state=attention]')).toContainText('Revisar dependências')
      await expect(center.locator('section[data-state=running] strong')).toHaveCount(2)
      await page.screenshot({ path: info.outputPath('work-' + locale + '.png'), animations: 'disabled' })
      const search = center.getByRole('searchbox')
      await search.fill('no-match-xyz')
      await expect(center.getByRole('status')).toBeVisible()
      await search.fill('another')
      await expect(center).toContainText('Try another approach')
      await search.fill('')
      await page.keyboard.press('Escape')
      await expect(work).toBeFocused()
      await expect(draft).toHaveValue('WIP')
      const more = page.locator('.thread-heading-actions').first().getByRole('button', { name: pt ? 'Mais ações' : 'More actions', exact: true })
      await more.press('Enter')
      await page.getByRole('menuitem', { name: pt ? 'Ler última resposta' : 'Focus on last answer' }).click()
      await expect(reader).toContainText('Use an HttpOnly cookie.')
      await page.screenshot({ path: info.outputPath('focus-' + locale + '.png'), animations: 'disabled' })
      await page.keyboard.press('Escape')
      await expect(more).toBeFocused()
      await page.locator('[data-thread-row="e2e-thread-chat"]').click({ button: 'right' })
      await page.getByRole('menuitem', { name: pt ? 'Abrir ao lado' : 'Open to the side' }).click()
      await expect(page.locator('.thread-cell').nth(1)).toContainText(other)
      await more.press('Enter')
      await page.getByRole('menuitem', { name: pt ? 'Comparar respostas' : 'Compare answers' }).click()
      await expect(reader).toContainText('Use an HttpOnly cookie.')
      await expect(reader).toContainText(other)
      await expect(reader).not.toContainText('WIP')
      await expect(reader).not.toContainText('internal step')
      await expect(reader).not.toContainText('Incomplete answer')
      await expect(reader).not.toContainText('README.md')
      await expect.poll(() => reader.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await reader.getByRole('button', { name: pt ? 'Resposta anterior' : 'Older answer' }).click()
      await expect(reader).toContainText('Session data stays on the server.')
      await reader.getByRole('button', { name: pt ? 'Resposta seguinte' : 'Newer answer' }).click()
      await expect(reader).toContainText(other)
      const swap = reader.getByRole('button', { name: pt ? 'Trocar lados' : 'Swap sides' })
      await swap.click()
      await expect(reader.locator('h3').first()).toHaveText('Try another approach')
      await swap.click()
      const columns = await reader.locator('section > [role="region"]').evaluateAll(elements => elements.map(el => el.getBoundingClientRect().top))
      expect(columns).toHaveLength(2)
      expect(Math.abs(columns[0] - columns[1])).toBeLessThanOrEqual(1)
      await page.screenshot({ path: info.outputPath('compare-' + locale + '.png'), animations: 'disabled' })
      const column = reader.locator('section').filter({ has: page.locator('h3') }).first()
      const update = column.getByRole('button', { name: pt ? 'Atualizar histórico' : 'Update history' })
      const publish = (done: boolean) => app.evaluate((_electron, completed) => {
        const payload = {
          title: completed ? 'A very long session title for checking alignment between a short and a very long name in a split workspace' : 'Streaming response',
          status: completed ? 'idle' : 'running',
          events: [
            { type: 'message', id: 'q3', role: 'user', text: 'Explain' },
            { type: 'message', id: 'a3', role: 'assistant', text: completed ? 'Completed example.\n\n'.repeat(80) : 'Private partial' },
            ...(completed ? [{ type: 'completed', status: 'completed' }] : [])
          ]
        }
        ;(globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(payload)
      }, done)
      await publish(false)
      await expect(column.locator('h3')).toHaveText('Streaming response')
      await expect(update).toHaveCount(0)
      await expect(reader).not.toContainText('Private partial')
      await publish(true)
      await expect(update).toBeVisible()
      const regions = reader.locator('section > [role="region"]')
      const tops = await regions.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top))
      expect(Math.abs(tops[0] - tops[1])).toBeLessThanOrEqual(1)
      await page.screenshot({ path: info.outputPath('update-' + locale + '.png'), animations: 'disabled' })
      await update.press('Enter')
      await expect(column).toContainText('Use an HttpOnly cookie.')
      const newer = column.getByRole('button', { name: pt ? 'Resposta seguinte' : 'Newer answer' })
      await expect(newer).toBeFocused()
      await newer.press('Enter')
      await expect(column).toContainText('Completed example.')
      await expect.poll(() => regions.first().evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(170)
      // Chromium snaps scrolling to the device grid under layoutAtWidth's fractional zoom.
      // Choose an integral physical pixel, then require the exact same offset on both restores.
      const offset = await regions.first().evaluate(el => {
        const target = Math.round(170 * devicePixelRatio) / devicePixelRatio
        el.scrollTop = target
        return target
      })
      await expect.poll(() => regions.first().evaluate(el => el.scrollTop)).toBeCloseTo(offset, 1)
      await swap.click()
      await expect.poll(() => regions.last().evaluate(el => el.scrollTop)).toBeCloseTo(offset, 1)
      await swap.click()
      await column.getByRole('button', { name: pt ? 'Resposta anterior' : 'Older answer' }).click()
      await expect(column).toContainText('Use an HttpOnly cookie.')
      await newer.click()
      await expect.poll(() => regions.first().evaluate(el => el.scrollTop)).toBeCloseTo(offset, 1)
      await page.keyboard.press('Escape')
      await expect(draft).toHaveValue('WIP')
      expect(await app.evaluate(() => (globalThis as unknown as { e2eThreadSends: string[] }).e2eThreadSends)).not.toContain('WIP')
    } finally { await app.close() }
  })
}
