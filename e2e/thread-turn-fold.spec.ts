import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FIXED_NOW, launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

/**
 * OXE-529: when a turn ends, only its tool calls and thoughts fold. What the agent wrote mid-turn stays where it was
 * read, a failed command retains its exit code and keyboard access to its output in Normal,
 * and the folded line says what it holds. The turn is the UX benchmark's agentic one (UXB, live-linux-027 vs -039).
 */
const MID = 'First I read the session helpers, then I run the auth tests to see what fails before changing anything.'
const FINAL = 'The cookie is now HttpOnly. One test still fails: the rotation keeps the old id.'
const FAIL_TAIL = 'Tests: 1 failed, 11 passed, 12 total'

const events = [
  { type: 'message', id: 'u1', role: 'user', text: 'Harden the session cookie and run the auth tests.' },
  { type: 'reasoning', id: 'r1', text: 'Read the helpers first, then run the tests.', startedAt: FIXED_NOW - 60_000, completedAt: FIXED_NOW - 54_000 },
  { type: 'message', id: 'mid', role: 'assistant', text: MID },
  { type: 'tool', id: 'x1', name: 'Read', state: 'completed', detail: 'src/auth/callback.ts', startedAt: FIXED_NOW - 50_000, completedAt: FIXED_NOW - 49_500 },
  { type: 'tool', id: 'x2', name: 'Read', state: 'completed', detail: 'src/auth/session.ts', startedAt: FIXED_NOW - 49_000, completedAt: FIXED_NOW - 48_500 },
  { type: 'tool', id: 'ok', name: 'Bash', state: 'completed', detail: 'npm run typecheck', output: 'TypeScript checks passed', exitCode: 0, startedAt: FIXED_NOW - 30_000, completedAt: FIXED_NOW - 22_000 },
  { type: 'tool', id: 'bad', name: 'Bash', state: 'failed', detail: 'npm test -- auth', output: `FAIL tests/auth.test.ts\n  rotates the session id on sign-in\n    expected a new id, received the old one\n${FAIL_TAIL}`, exitCode: 1, startedAt: FIXED_NOW - 20_000, completedAt: FIXED_NOW - 12_000 },
  { type: 'message', id: 'final', role: 'assistant', text: FINAL },
  { type: 'completed', status: 'completed' }
]

async function open(): Promise<{ app: ElectronApplication; page: Page }> {
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'light' })
  // The transcript view is a stored preference another spec may have left on Verbose or Summary: these start on Normal.
  await page.evaluate(() => localStorage.setItem('oxe.thread.viewMode', 'normal'))
  await page.reload()
  await page.waitForLoadState('load')
  await layoutAtWidth(app, page, 1440, 900)
  await installThreadFixtures(app, workspaceRoot)
  await openDemoWorkspace(page, workspaceRoot)
  await registerThreadProject(app, page, workspaceRoot)
  await openThreadWithState(app, page, workspaceRoot, 'empty')
  await app.evaluate((_context, payload) => { (globalThis as unknown as { applyThreadState: (s: unknown) => void }).applyThreadState(payload) }, {
    status: 'idle', title: 'Harden the session cookie', provider: 'claude', events,
    turns: [{ id: 'u1', sequence: 1, status: 'completed', startedAt: FIXED_NOW - 61_000, completedAt: FIXED_NOW - 10_000, configuration: {} }]
  })
  await page.locator('.thread-timeline').getByText(FINAL).waitFor()
  return { app, page }
}

test('assistant text written mid-turn stays visible after the turn folds', async () => {
  test.setTimeout(150_000)
  const { app, page } = await open()
  try {
    const timeline = page.locator('.thread-timeline')
    const folds = page.getByTestId('thread-turn-fold')
    await expect(folds).toHaveCount(2)
    await expect(folds.nth(0)).toHaveAttribute('aria-expanded', 'false')
    await expect(folds.nth(1)).toHaveAttribute('aria-expanded', 'false')
    // Both messages, in the order they arrived; only the thought and the tools went into their segment folds.
    const mid = timeline.locator('.thread-message-assistant').filter({ hasText: MID })
    const final = timeline.locator('.thread-message-assistant').filter({ hasText: FINAL })
    await expect(mid).toBeVisible()
    await expect(final).toBeVisible()
    expect((await mid.boundingBox())!.y).toBeLessThan((await final.boundingBox())!.y)
    await expect(timeline.locator('[data-ui="reasoning"]')).toHaveCount(0)
    await expect(timeline.locator('[data-ui="explore-group"]')).toHaveCount(0)
    await expect(timeline.locator('[data-ui="step"]').filter({ hasText: 'npm run typecheck' })).toHaveCount(0)
    // Opened, the folds give the thought and the tools back, and the messages stay where they were.
    await folds.nth(0).click()
    await expect(timeline.locator('[data-ui="reasoning"]')).toHaveCount(1)
    await folds.nth(1).click()
    await expect(timeline.locator('[data-ui="step"]').filter({ hasText: 'npm run typecheck' })).toBeVisible()
    await expect(mid).toBeVisible()
  } finally {
    await app.close()
  }
})

test('finished failures keep their exit code and reopen with their output', async () => {
  test.setTimeout(150_000)
  const { app, page } = await open()
  try {
    const timeline = page.locator('.thread-timeline')
    const workFold = page.getByTestId('thread-turn-fold').nth(1)
    await expect(workFold).toHaveAttribute('aria-expanded', 'false')
    await expect(workFold).toHaveAttribute('data-has-failure', 'true')
    await workFold.click()
    // Normal keeps the exit code visible while the automatic preview retracts.
    const failed = timeline.locator('[data-ui="step"][data-state="failed"]')
    await expect(failed).toHaveCount(1)
    await expect(failed.locator('.thread-step-toggle')).toHaveAttribute('aria-expanded', 'false')
    await expect(failed.locator('[data-ui="step-output"]')).toBeHidden()
    await expect(failed.locator('[data-ui="step-exit"]')).toHaveText('Exit code 1')
    await failed.locator('.thread-step-toggle').press('Enter')
    await expect(failed).toHaveAttribute('data-open', 'true')
    await expect(failed.locator('[data-ui="step-output"]')).toContainText(FAIL_TAIL)
    await expect(failed.locator('[data-ui="step-exit"]')).toHaveText('Exit code 1')
    // Verbose and Summary (Ctrl+O): the failure is open there too (expand its segment fold in Summary if collapsed).
    for (const view of ['verbose', 'summary']) {
      await timeline.focus()
      await page.keyboard.press('Control+o')
      if (view === 'summary') {
        const failedFold = timeline.locator('[data-testid="thread-turn-fold"][data-has-failure="true"][aria-expanded="false"]').first()
        if (await failedFold.isVisible().catch(() => false)) await failedFold.click()
      }
      const exit = timeline.locator('[data-ui="step-exit"]').filter({ hasText: 'Exit code 1' })
      await expect(exit, `${view}: the exit code is on screen`).toBeVisible()
      await expect(timeline.locator('[data-ui="step-output"]').filter({ hasText: FAIL_TAIL }).first(), `${view}: the end of the output`).toBeVisible()
    }
    // Back to Normal (Summary → Normal), so the stored view is left as found.
    await timeline.focus()
    await page.keyboard.press('Control+o')
  } finally {
    await app.close()
  }
})

test('the folded group names what it holds', async () => {
  test.setTimeout(150_000)
  const { app, page } = await open()
  try {
    // Per-segment pills (v1.7): the thought before mid-turn text and the 4 actions (including 1 failed) after it.
    const folds = page.getByTestId('thread-turn-fold')
    await expect(folds).toHaveCount(2)
    await expect(folds.nth(0)).toHaveText('Thought 6s')
    await expect(folds.nth(1)).toHaveText('4 actions · 2 commands · 2 reads · 1 failed')
  } finally {
    await app.close()
  }
})
