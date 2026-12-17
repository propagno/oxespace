import { expect, test, type ElectronApplication } from '@playwright/test'
import { FIXED_NOW, launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

/**
 * OXE-532: a long command says how long it has run, only the composer stops a silent turn, and a
 * stopped turn has one status line with a way back. Fixture conversations only (OXESPACE_E2E_MOCK_NATIVE). The window's
 * clock is the fixtures' fixed time (FIXED_NOW); the spec moves it with page.clock to see the row's clock follow.
 */
async function apply(app: ElectronApplication, state: Record<string, unknown>): Promise<void> {
  await app.evaluate((_context, payload) => { (globalThis as unknown as { applyThreadState: (s: unknown) => void }).applyThreadState(payload) }, { title: 'Harden the session cookie', provider: 'claude', ...state })
}

async function open(): Promise<Awaited<ReturnType<typeof launchApp>>> {
  const launched = await launchApp({ appearance: 'light' })
  const { app, page, workspaceRoot } = launched
  // The transcript view is a stored preference another spec may have left on Verbose or Summary: this one reads Normal.
  await page.evaluate(() => localStorage.setItem('oxe.thread.viewMode', 'normal'))
  await page.reload()
  await page.waitForLoadState('load')
  await layoutAtWidth(app, page, 1440, 900)
  await installThreadFixtures(app, workspaceRoot)
  await openDemoWorkspace(page, workspaceRoot)
  await registerThreadProject(app, page, workspaceRoot)
  await openThreadWithState(app, page, workspaceRoot, 'empty')
  return launched
}

test('a long command keeps its clock and one responsive stop control after a silent minute', async () => {
  test.setTimeout(150_000)
  const { app, page } = await open()
  try {
    const now = FIXED_NOW
    await apply(app, {
      status: 'running',
      events: [{ type: 'message', id: 'u1', role: 'user', text: 'Run the full test suite.' }, { type: 'tool', id: 'long', name: 'Bash', state: 'running', detail: 'npm test', startedAt: now - 134_000 }],
      turns: [{ id: 'u1', sequence: 1, status: 'running', startedAt: now - 140_000, configuration: {} }],
      // The provider's last word was 95 s ago: the turn has been silent for more than a minute.
      extra: { connection: { state: 'connected', attempt: 0, changedAt: now - 140_000, lastNativeSignalAt: now - 95_000 } }
    })
    // The command's own row carries its clock, and the clock moves (one shared tick, no timer per row).
    const clock = page.locator('[data-ui="step"][data-state="running"] [data-ui="step-elapsed"]')
    await expect(clock).toHaveText('2m 14s')
    await page.clock.setFixedTime(new Date(FIXED_NOW + 3_000))
    await expect(clock).toHaveText('2m 17s')
    const card = page.locator('[data-ui="live-activity"]')
    await expect(card).toHaveClass(/is-stale/)
    await expect(card.getByRole('button')).toHaveCount(0)
    await expect(clock).toBeVisible()
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('thread:interrupt')
      ipcMain.handle('thread:interrupt', (_, id) => {
        if (id !== 'e2e-thread') throw Error('Wrong conversation')
        return new Promise<void>(resolve => {
          Object.assign(globalThis, { finishInterrupt: resolve })
        })
      })
    })
    const stop = page.locator('.thread-stop')
    await stop.click()
    await expect(stop).toHaveAttribute('aria-busy', 'true')
    await expect(stop).toHaveAccessibleName('Stopping…')
    await expect.poll(() => app.evaluate(() => 'finishInterrupt' in globalThis)).toBe(true)
    await app.evaluate(() => (globalThis as unknown as { finishInterrupt(): void }).finishInterrupt())
    await apply(app, { status: 'interrupted', events: [{ type: 'completed', status: 'interrupted' }] })
    await expect(stop).toHaveCount(0)
  } finally {
    await app.close()
  }
})

test('an interrupted turn shows one status line with continue and edit', async () => {
  test.setTimeout(150_000)
  const { app, page } = await open()
  try {
    await apply(app, {
      status: 'interrupted',
      events: [
        { type: 'message', id: 'u1', role: 'user', text: 'Refactor the auth module.' },
        { type: 'tool', id: 'r', name: 'Read', state: 'completed', detail: 'src/auth/session.ts' },
        { type: 'message', id: 'a1', role: 'assistant', text: 'Started reading the session helpers' },
        { type: 'completed', status: 'interrupted' }
      ],
      extra: { lastTurnStatus: 'interrupted' }
    })
    const turn = page.locator('[data-ui="turn"][data-turn-id="u1"]')
    await expect(page.getByText('Started reading the session helpers')).toBeVisible()
    // One line says how the turn ended: no "Interrupted" over "Stopped · 1 action".
    const line = page.locator('[data-ui="turn-stopped"]')
    await expect(line).toHaveCount(1)
    await expect(line).toContainText('Stopped by you')
    await expect(turn.locator('.thread-turn-timing')).toHaveCount(0)
    await expect(page.locator('.thread-timeline').getByText('Interrupted', { exact: true })).toHaveCount(0)
    // Edit prompt puts the prompt back in the composer; Continue sends "continue" in the same session, on the click only.
    const sends = () => app.evaluate(() => [...((globalThis as Record<string, unknown>).e2eThreadSends as string[])])
    const before = await sends()
    await line.getByRole('button', { name: 'Edit prompt', exact: true }).click()
    await expect(page.locator('textarea[data-thread-composer="true"]')).toHaveValue('Refactor the auth module.')
    expect(await sends()).toEqual(before)
    await line.getByRole('button', { name: 'Continue', exact: true }).click()
    await expect.poll(sends).toEqual([...before, 'continue'])
  } finally {
    await app.close()
  }
})
