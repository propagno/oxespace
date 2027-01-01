import { expect, test } from '@playwright/test'
import { launchApp } from './helpers/launch'

/**
 * F26 canary on the real Electron: the close guard holds a quit by wrapping `app.emit`, which works only while
 * Electron routes its native `before-quit` through the JS `emit`. If an Electron upgrade changes that, the quit here
 * is no longer held, the app goes away mid-test, and this fails before anyone ships an unguarded close.
 * (The guard itself fails open in that case: quitting works as it did before F26.)
 */
test('Electron still routes before-quit through app.emit, so the close guard can hold a quit', async () => {
  test.setTimeout(120_000)
  const { app, page } = await launchApp()
  try {
    const result = await app.evaluate(() => (globalThis as unknown as { __oxeCloseGateCanary?: () => Promise<{ asked: number; listenerRan: boolean }> }).__oxeCloseGateCanary?.())
    expect(result).toEqual({ asked: 1, listenerRan: false })
    // Still running after the held quit: the window answers.
    expect(await page.evaluate(() => document.readyState)).toBe('complete')
  } finally {
    await app.close()
  }
})

test('a stand-in turn confirms the real quit dialog and exits cleanly', async () => {
  const info = test.info()
  const { app, page } = await launchApp({ realClock: true, env: {
    OXESPACE_E2E_MOCK_NATIVE: '0', CLAUDE_CONFIG_DIR: info.outputPath('claude-config'),
    CODEX_HOME: info.outputPath('codex-home'), ANTHROPIC_API_KEY: '', OPENAI_API_KEY: ''
  } })
  const child = app.process()
  try {
    await expect(page.locator('.app-shell')).toBeVisible()
    // Exercise the real Main/preload binding before injecting the active turn.
    expect(await page.evaluate(() => window.oxe.thread?.runningForClose?.())).toEqual([])
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('thread:running-for-close')
      ipcMain.handle('thread:running-for-close', () => [{ id: 'stand-in', title: 'Fixture turn' }])
    })
    await page.evaluate(() => {
      document.addEventListener('click', event => {
        if ((event.target as Element).closest('[data-testid=running-turns-proceed]')) console.log('stand-in confirmed')
      }, true)
    })
  } finally {
    const confirmed = page.waitForEvent('console', { predicate: m => m.text() === 'stand-in confirmed', timeout: 10_000 })
    await Promise.all([app.close(), confirmed])
  }
  expect(child.exitCode).toBe(0)
})
