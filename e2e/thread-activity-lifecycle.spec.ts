import { expect, test } from '@playwright/test'
import { FIXED_NOW, freezeClock, launchApp, openDemoWorkspace, resizeWindow } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

for (const locale of ['en', 'pt-BR']) for (const appearance of ['light', 'dark'] as const) {
  test(`timeline decisions and background work · ${appearance} · ${locale}`, async () => {
    const pt = locale === 'pt-BR'
    const info = test.info()
    test.setTimeout(120_000)
    const { app, page, workspaceRoot, consoleErrors } = await launchApp({ appearance, locale })
    try {
      await freezeClock(page)
      await resizeWindow(app, appearance === 'light' ? 1024 : 1280, 728)
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'question')
      const jump = page.locator('.thread-request-links button')
      await expect(jump).toHaveText(pt ? 'Ir ao pedido 1' : 'Go to request 1')
      await jump.focus()
      await page.keyboard.press('Enter')
      await expect(page.locator('[data-request-id="native-choice"] section:focus')).toBeVisible()
      await jump.focus()
      await page.keyboard.press('Alt+Shift+j')
      await expect(page.locator('[data-request-id="native-choice"] section:focus')).toBeVisible()
      await page.screenshot({ path: info.outputPath('question.png') })

      const update = async (running: boolean) => app.evaluate((_context, payload) => {
        ;(globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(payload)
      }, {
        status: 'idle', title: 'Background check', provider: 'claude',
        extra: { lastTurnStatus: 'completed', background: running ? { running: 1, since: FIXED_NOW - 2000 } : null },
        events: [
          { type: 'message', id: 'u2', role: 'user', text: 'Check background work' },
          { type: 'subagent', id: 'b', action: 'Background command', state: running ? 'running' : 'completed',
            receiverThreadIds: ['job'], agents: [], startedAt: FIXED_NOW - 2000 },
          { type: 'message', role: 'assistant', id: 'a', text: 'The check was launched.' },
          { type: 'completed', status: 'completed' }
        ]
      })
      await update(true)
      const live = page.locator('[data-ui="live-activity"]')
      await expect(live).toContainText(pt ? /segundo plano/i : /background/i)
      await expect(page.locator('.thread-turn-outcome')).toHaveCount(0)
      await expect(jump).toHaveCount(0)
      await expect(live.locator('[role="status"]')).not.toContainText(/\d+s/)
      await page.screenshot({ path: info.outputPath('background.png') })
      await live.getByRole('button', { name: pt ? 'Ocultar acompanhamento' : 'Hide tracking' }).click()
      await expect(live.getByRole('button', { name: pt ? 'Mostrar tarefas em segundo plano' : 'Show background work' })).toBeVisible()
      await page.keyboard.press('Enter')
      await expect(live.getByRole('button', { name: pt ? 'Ocultar acompanhamento' : 'Hide tracking' })).toBeVisible()
      await update(false)
      await expect(live).toHaveCount(0)
      await expect(page.locator('.thread-turn-outcome')).toHaveText(pt ? 'Concluído' : 'Finished')
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
      expect(consoleErrors).toEqual([])
    } finally {
      await app.close()
    }
  })
}
