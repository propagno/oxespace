import { expect, test } from '@playwright/test'
import { launchApp, openDemoWorkspace, resizeWindow, type Appearance } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

/** OXE-561 · in the built app, each plan step's signal is centred on its label's first line, a --space-2 away. */
for (const appearance of ['light', 'dark'] as Appearance[]) {
  test(`step status icons are centred on the first line and spaced from the label (${appearance})`, async () => {
    test.setTimeout(120_000)
    const { app, page, workspaceRoot, consoleErrors } = await launchApp({ appearance })
    try {
      await resizeWindow(app, 1440, 900)
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      await app.evaluate((_context, state) => { (globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(state) }, {
        status: 'idle', title: 'Plan', events: [
          { type: 'message', id: 'u1', role: 'user', text: 'Plan it.' },
          { type: 'plan', id: 'plan', steps: [
            { label: 'Disparar os dois levantamentos em segundo plano', status: 'completed' },
            { label: 'Rodar os testes de autenticação', status: 'inProgress' },
            { label: 'Comparar os dois repositórios', status: 'pending' }
          ] },
          { type: 'completed', status: 'completed' }
        ]
      })
      const card = page.locator('.thread-view [data-ui="plan-card"]').first()
      await expect(card.locator('li')).toHaveCount(3)
      const space = await page.evaluate(() => { const probe = document.createElement('span'); probe.style.width = 'var(--space-2)'; document.body.append(probe); const width = probe.getBoundingClientRect().width; probe.remove(); return width })
      const rows = await card.locator('li').evaluateAll(items => items.map(item => {
        const signal = item.querySelector('[data-ui="status-signal"]')!.getBoundingClientRect()
        const line = item.querySelector('span')!.getClientRects()[0]
        return { signalMid: signal.top + signal.height / 2, lineMid: line.top + line.height / 2, gap: line.left - signal.right }
      }))
      for (const row of rows) {
        expect(Math.abs(row.signalMid - row.lineMid)).toBeLessThanOrEqual(1.5)
        expect(row.gap).toBeGreaterThanOrEqual(space - 0.5)
      }
      await card.screenshot({ path: `e2e/screenshots/approvals/oxe561-plan-card-${appearance}.png` })
      expect(consoleErrors.filter(line => line.startsWith('pageerror:'))).toEqual([])
    } finally {
      await app.close()
    }
  })
}
