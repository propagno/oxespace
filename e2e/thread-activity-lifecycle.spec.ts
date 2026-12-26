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
      // The default mode must offer the same recovery as the detailed view.
      const publishTool = (name: string, state: 'running' | 'unknown') =>
        app.evaluate((_context, payload) => {
          ;(globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(payload)
        }, {
          status: state === 'running' ? 'running' : 'idle', title: 'Timeline',
          extra: { updatedAt: FIXED_NOW - 1000, connection: { state: 'connected', attempt: 0, changedAt: FIXED_NOW, lastNativeSignalAt: FIXED_NOW } },
          events: [
            { type: 'message', id: 'ask', role: 'user', text: 'Check project files' },
            { type: 'tool', id: 'tool-' + name, name, state, startedAt: FIXED_NOW - 1000,
              detail: name === 'Grep' ? 'config' : 'npm test', interrupted: state === 'unknown' }
          ]
        })
      await publishTool('Grep', 'running')
      const explore = page.locator('.thread-explore-toggle')
      await expect(explore).toBeVisible()
      await explore.click()
      const group = page.locator('[data-ui="explore-group"]')
      await expect(group).toContainText(pt ? /buscando/i : /searching/i)
      await expect(group).not.toContainText(/0 (achado|hit)|Fez 1 busca|Ran 1 search/i)
      await page.screenshot({ path: info.outputPath('search.png') })
      // An automatic error preview must not cover the final reply.
      const publishFailure = (done: boolean) => app.evaluate((_context, payload) => {
        ;(globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(payload)
      }, {
        status: done ? 'idle' : 'running', title: 'Timeline', provider: 'codex',
        events: [
          { type: 'message', id: 'ask-build', role: 'user', text: 'Check the build' },
          { type: 'tool', id: 'build-error', name: 'commandExecution', state: 'failed', exitCode: 1,
            detail: 'npm run build', output: 'Fixture build failed', startedAt: FIXED_NOW - 2000, completedAt: FIXED_NOW - 1000 },
          ...(done ? [{ type: 'message', role: 'assistant', id: 'report', text: 'Build needs a correction.' },
            { type: 'completed', status: 'completed' }] : [])
        ]
      })
      await publishFailure(false)
      const failedStep = page.locator('[data-ui="step"][data-state="failed"] .thread-step-toggle')
      const revealGroup = async () => {
        const folded = page.locator('.thread-turn-fold[aria-expanded="false"]')
        await expect(failedStep.or(folded).first()).toBeVisible()
        if (await folded.isVisible()) await folded.click()
      }
      await revealGroup()
      await expect(failedStep).toHaveAttribute('aria-expanded', 'true')
      await page.screenshot({ path: info.outputPath('failure-active.png') })
      await publishFailure(true)
      await expect(page.getByText('Build needs a correction.')).toBeVisible()
      await revealGroup()
      await page.screenshot({ path: info.outputPath('failure-finished.png') })
      await expect(failedStep).toHaveAttribute('aria-expanded', 'false')
      await failedStep.focus()
      await page.keyboard.press('Enter')
      await expect(failedStep).toHaveAttribute('aria-expanded', 'true')
      await expect(page.getByText('Fixture build failed', { exact: false }).first()).toBeVisible()
      await publishTool('Bash', 'unknown')
      const recovery = page.locator('.thread-tool-diagnostic-actions')
      await expect(recovery.getByRole('button', { name: pt ? 'Continuar' : 'Continue' })).toBeVisible()
      await expect(recovery.getByRole('button', { name: pt ? 'Dispensar' : 'Dismiss' })).toBeVisible()
      await recovery.getByRole('button', { name: pt ? 'Verificar turno' : 'Check turn' }).focus()
      await page.keyboard.press('Enter')
      await expect(page.locator('.thread-tool-diagnostic [role="status"]')).toContainText(pt ? 'não foi reenviada' : 'not resent')
      await expect(recovery.getByRole('button', { name: pt ? 'Continuar' : 'Continue' })).toBeEnabled()
      await page.screenshot({ path: info.outputPath('recovery.png') })
      expect(consoleErrors).toEqual([])
    } finally {
      await app.close()
    }
  })
}
