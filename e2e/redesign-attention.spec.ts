import { expect, test, type ElectronApplication } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject, setThreadState } from './helpers/thread-fixtures'

async function seedQueue(app: ElectronApplication, pt: boolean, workspaceRoot: string) {
  await app.evaluate(({ ipcMain }, { root, titles }) => {
    const state = globalThis as unknown as { e2eWorkspaceId: string; e2eExtraThreads: unknown[]; w0Responses: number }
    state.e2eExtraThreads = ['running', 'failed', 'interrupted', 'idle'].map((status, index) => ({
      id: 'context-' + index, status, title: titles[index], provider: 'codex', projectId: 'e2e-project',
      workspaceId: state.e2eWorkspaceId, rootPath: root, createdAt: 1791978000000, updatedAt: 1791979800000 - index * 60000, nativeSessionId: null, pinned: false
    }))
    state.w0Responses = 0
    for (const channel of ['thread:respond', 'thread:respond-pending']) {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, () => {
        state.w0Responses++
        return { ok: true }
      })
    }
  }, {
    root: workspaceRoot,
    titles: pt ? ['Validar compilação', 'Analisar falha', 'Importar dados', 'Revisar testes']
      : ['Check build', 'Investigate failure', 'Import data', 'Review tests']
  })
}

for (const pt of [true, false]) {
  const locale = pt ? 'pt-BR' : 'en-US'
  test(`Find the pending command across six sessions and return without deciding · ${locale}`, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(90_000)
    const { app, page, workspaceRoot } = await launchApp({ locale, appearance: pt ? 'dark' : 'light', density: pt ? 'compact' : 'comfortable' })
    try {
      await layoutAtWidth(app, page, pt ? 960 : 1440, 850)
      const other = 'Independent session for a draft'
      await installThreadFixtures(app, workspaceRoot, other)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await seedQueue(app, pt, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'approval')
      // openThreadWithState sends the initial message to create the fixture thread.
      const activity = () => app.evaluate(() => {
        const state = globalThis as unknown as { w0Responses: number; e2eThreadSends: string[] }
        return { decisions: state.w0Responses, sends: state.e2eThreadSends }
      })
      const initial = await activity()
      expect(initial).toEqual({ decisions: 0, sends: ['Start'] })
      const card = page.getByRole('region', { name: pt ? 'Executar comando no terminal' : 'Run a command in the terminal' })
      await expect(card).toContainText('npm run typecheck')
      const origin = page.getByRole('button', { name: /^Try another approach/ })
      await origin.click()
      await expect(page.locator('.thread-cell').first()).toContainText(other)
      const draft = page.locator('.thread-cell').first().getByRole('textbox').first()
      const text = 'Keep this draft in its original conversation.'
      await draft.fill(text)
      const open = page.getByTestId('work-center-open')
      const center = page.getByTestId('work-center')
      const started = performance.now()
      await open.press('Enter')
      await expect(center.locator('section time')).toHaveCount(6)
      const pending = center.locator('section[data-state=attention]').getByRole('button', { name: /Update the Thread guide/ }).filter({ has: page.locator('time') })
      await expect(center.locator('section[data-state=attention] time')).toHaveCount(1)
      await expect(pending).toBeInViewport()
      await page.screenshot({ path: info.outputPath('attention.png'), animations: 'disabled' })
      const filter = center.getByRole('button', { name: pt ? /Só pendências/ : /Needs you only/ })
      await expect(center).toContainText(pt ? 'Conversas carregadas (6)' : 'Loaded conversations (6)')
      await filter.press('Enter')
      await expect(filter).toHaveAttribute('aria-pressed', 'true')
      await expect(center.locator('section time')).toHaveCount(1)
      await expect(pending).toBeVisible()
      await page.screenshot({ path: info.outputPath('filtered.png'), animations: 'disabled' })
      await filter.press('Enter')
      const search = center.getByRole('searchbox')
      await search.fill(pt ? 'compilacao' : 'check build')
      await expect(center.locator('section time')).toHaveCount(1)
      await search.press('Escape')
      await expect(search).toHaveValue('')
      await expect(search).toBeFocused()
      await expect(center.locator('section time')).toHaveCount(6)
      await search.press('ArrowDown')
      await expect(pending).toBeFocused()
      await page.keyboard.press('End')
      await expect(center.locator('button[data-session]').last()).toBeFocused()
      await page.keyboard.press('Home')
      await expect(pending).toBeFocused()
      await page.keyboard.press('ArrowUp')
      await expect(search).toBeFocused()
      await search.press('ArrowDown')
      await expect(pending).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(center).toBeHidden()
      await expect(card).toContainText('npm run typecheck')
      const elapsed = performance.now() - started
      console.log('[attention-ms]', locale, Math.round(elapsed))
      expect(elapsed).toBeLessThanOrEqual(15000)
      await expect(card).toContainText('repo · main')
      await expect(card).toContainText(pt ? 'Risco: Baixo' : 'Risk: Low')
      await page.screenshot({ path: info.outputPath('decision.png'), animations: 'disabled' })
      await page.keyboard.press('ControlOrMeta+Shift+a')
      const queue = page.getByRole('dialog').getByRole('listbox')
      await expect(queue).toBeFocused()
      await expect(queue.getByRole('option')).toHaveCount(1)
      await expect(queue.getByRole('option')).toContainText('Chat')
      await page.screenshot({ path: info.outputPath('queue.png'), animations: 'disabled' })
      await page.keyboard.press('Escape')
      await expect(queue).toBeHidden()
      await expect(card).toBeVisible()
      await origin.click()
      await expect(draft).toHaveValue(text)
      // The source clears its request while the user is writing in a different session.
      await setThreadState(app, workspaceRoot, 'conversation')
      await open.press('Enter')
      await expect(center.locator('section time')).toHaveCount(6)
      await expect(center.locator('section[data-state=attention]')).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(center).toBeHidden()
      await expect(draft).toHaveValue(text)
      expect(await activity()).toEqual(initial)
    } finally { await app.close() }
  })

  test('Return to a draft when a request disappears or is answered · ' + locale, async ({ browserName }) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(90000)
    const { app, page, workspaceRoot } = await launchApp({ locale, appearance: pt ? 'dark' : 'light', density: pt ? 'compact' : 'comfortable' })
    try {
      await layoutAtWidth(app, page, pt ? 960 : 1440, 850)
      await installThreadFixtures(app, workspaceRoot, 'Draft session')
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await seedQueue(app, pt, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'approval')
      const origin = page.getByRole('button', { name: /^Try another approach/ })
      const draft = page.locator('.thread-cell').first().getByRole('textbox').first()
      const center = page.getByTestId('work-center')
      const dialog = page.getByRole('dialog')
      const list = dialog.getByRole('listbox')
      const decisions = () => app.evaluate(() => (globalThis as unknown as { w0Responses: number }).w0Responses)
      await origin.click()
      await expect(page.locator('.thread-cell').first()).toContainText('Draft session')
      await draft.fill('Keep me')
      for (const answer of [false, true]) {
        if (answer) await setThreadState(app, workspaceRoot, 'approval')
        await page.getByTestId('work-center-open').press('Enter')
        await expect(center.locator('section time')).toHaveCount(6)
        const pending = center.locator('section[data-state=attention] button[data-session]')
        await pending.press('Enter')
        await expect(center).toBeHidden()
        await expect(page.locator('.thread-cell').first()).toContainText('npm run typecheck')
        await page.keyboard.press('ControlOrMeta+Shift+a')
        await expect(list).toBeFocused()
        await expect(list.getByRole('option')).toHaveCount(1)
        if (answer) {
          await list.press('d')
          await expect.poll(decisions).toBe(1)
        }
        await setThreadState(app, workspaceRoot, 'conversation')
        await expect(list).toBeHidden()
        await expect(dialog).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
        await origin.click()
        await expect(draft).toHaveValue('Keep me')
        expect(await decisions()).toBe(answer ? 1 : 0)
      }
    } finally { await app.close() }
  })
}
