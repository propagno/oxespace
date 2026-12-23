import { expect, test } from '@playwright/test'
import { launchApp, openDemoWorkspace, resizeWindow, type Appearance } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

/**
 * OXE-530 · the plan review card in the built app, with the UX benchmark's ExitPlanMode request (the plan inside the
 * tool's JSON): the plan first, the JSON folded under "Exact text", Keep planning and the ways to implement, and the
 * comments riding along. The main process is the Thread fixture's stand-in; every answer the window sends is kept.
 * (e2e/oxc-f5/plan-card-run.spec.ts is frozen and covers the TodoWrite plan card, not this one.)
 */
const SHOTS = 'e2e/screenshots/approvals'
const NOW = Date.UTC(2026, 9, 14, 12, 0, 0)
const PLAN = '# Plan: harden the session cookie\n\n## 1. Verify state first\nMove the state check above the cookie write in `src/auth/callback.ts`.\n\n## 2. Rotate on sign-in\nAdd `rotate()` to `src/auth/session.ts` and call it from the callback.\n\n## 3. Tests\nAdd `tests/auth.test.ts` with the rotation case and run `npm test -- auth`.'

const planState = (planModes?: string[]) => ({
  status: 'approval', title: 'Harden the session cookie', extra: { mode: 'plan' },
  events: [
    { type: 'message', id: 'u1', role: 'user', text: 'Plan the cookie hardening first.' },
    { type: 'request', id: 'plan-1', request: {
      id: 'plan-1', nativeId: 'plan-1', nativeMethod: 'can_use_tool:ExitPlanMode', toolName: 'ExitPlanMode', kind: 'approval', title: 'Approve plan',
      detail: JSON.stringify({ plan: PLAN }), generation: 1, createdAt: NOW, state: 'pending', availableDecisions: ['accept', 'decline'], ...(planModes ? { planModes } : {})
    } }
  ]
})

async function openPlan(appearance: Appearance, planModes?: string[]) {
  const launched = await launchApp({ appearance })
  const { app, page, workspaceRoot } = launched
  await resizeWindow(app, 1440, 900)
  await installThreadFixtures(app, workspaceRoot)
  await openDemoWorkspace(page, workspaceRoot)
  await registerThreadProject(app, page, workspaceRoot)
  await openThreadWithState(app, page, workspaceRoot, 'conversation')
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { e2eResponses: unknown[] }
    g.e2eResponses = []
    ipcMain.removeHandler('thread:respond-pending')
    ipcMain.handle('thread:respond-pending', (_event, { requestId, response }) => { g.e2eResponses.push({ requestId, response }); return { ok: true } })
  })
  await app.evaluate((_context, state) => { (globalThis as unknown as Record<string, (s: unknown) => void>).applyThreadState(state) }, planState(planModes))
  const responses = () => app.evaluate(() => (globalThis as unknown as { e2eResponses: Array<{ requestId: string; response: Record<string, unknown> }> }).e2eResponses)
  return { ...launched, responses, card: page.getByRole('region', { name: 'Review plan' }) }
}

for (const appearance of ['light', 'dark'] as Appearance[]) {
  test(`the plan review shows the rendered plan first and the exact JSON folded (${appearance})`, async () => {
    test.setTimeout(120_000)
    const { app, page, card, consoleErrors } = await openPlan(appearance, ['default', 'acceptEdits'])
    try {
      const heading = card.getByRole('heading', { name: 'Plan: harden the session cookie' })
      await expect(heading).toBeVisible()
      const exact = card.getByTestId('approval-exact')
      await expect(exact).not.toHaveAttribute('open')
      await expect(card.getByText('{"plan":"# Plan')).toBeHidden()
      const order = await card.evaluate(node => {
        const plan = node.querySelector('[data-ui="plan-review"]'), folded = node.querySelector('[data-testid="approval-exact"]')
        return Boolean(plan && folded && plan.compareDocumentPosition(folded) & Node.DOCUMENT_POSITION_FOLLOWING)
      })
      expect(order).toBe(true)
      await card.screenshot({ path: `${SHOTS}/oxe530-plan-review-${appearance}.png` })
      await exact.locator('summary').click()
      await expect(exact).toHaveAttribute('open')
      await expect(card.getByText('{"plan":"# Plan')).toBeVisible()
      expect(consoleErrors.filter(line => line.startsWith('pageerror:'))).toEqual([])
    } finally {
      await app.close()
    }
  })
}

test('plan review offers implement, implement accepting edits and keep planning', async () => {
  test.setTimeout(120_000)
  const { app, card, responses, consoleErrors } = await openPlan('light', ['default', 'acceptEdits'])
  try {
    const footer = card.locator('footer')
    await expect(footer.getByRole('button').first()).toBeVisible()
    expect((await footer.getByRole('button').allTextContents()).map(name => name.trim())).toEqual(['Keep planning', 'Implement (approve each edit)', 'Implement and accept edits'])
    await footer.getByRole('button', { name: 'Implement and accept edits' }).click()
    await expect.poll(responses).toEqual([{ requestId: 'plan-1', response: { decision: 'accept', planMode: 'acceptEdits' } }])
    expect(consoleErrors.filter(line => line.startsWith('pageerror:'))).toEqual([])
  } finally {
    await app.close()
  }
})

test('plan comments ride along with the chosen action', async () => {
  test.setTimeout(120_000)
  const { app, page, card, responses, consoleErrors } = await openPlan('light', ['default', 'acceptEdits'])
  try {
    const section = card.locator('[data-ui="plan-section"]').nth(1)
    await section.hover()
    await section.locator('[data-action="add-plan-comment"]').click()
    await page.getByTestId('plan-comment-input').fill('Use a constant-time compare for the state')
    await page.getByRole('button', { name: 'Save comment' }).click()
    await card.locator('footer').getByRole('button', { name: 'Implement (approve each edit)' }).click()
    await expect.poll(async () => (await responses()).length).toBe(1)
    const [{ response }] = await responses()
    expect(response).toMatchObject({ decision: 'accept', planMode: 'default' })
    expect(String((response.updatedInput as { plan: string }).plan)).toContain('Use a constant-time compare for the state')
    await page.screenshot({ path: `${SHOTS}/oxe530-plan-comment.png` })
    expect(consoleErrors.filter(line => line.startsWith('pageerror:'))).toEqual([])
  } finally {
    await app.close()
  }
})
