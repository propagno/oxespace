import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('Code distinguishes terminal IDs from native sessions and exposes resume IDs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oxe-session-identity-'))
  const repo = join(root, 'repo'); mkdirSync(repo)
  const app = await electron.launch({ args: [join(process.cwd(), 'e2e/electron-main.cjs')], env: {
    ...process.env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '1', OXESPACE_DB_PATH: join(root, 'db.sqlite3')
  } })
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1024, height: 720 })
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('clipboard:write-text')
      ipcMain.handle('clipboard:write-text', (_event, value: string) => {
        ;(globalThis as typeof globalThis & { __copiedSessionText?: string }).__copiedSessionText = value
        return true
      })
    })
    await page.getByTestId('btn-new-workspace').click()
    await page.getByTestId('wizard-dir-input').fill(repo)
    await page.getByTestId('wizard-layout-card-1').click()
    await page.getByTestId('wizard-launch-btn').click()
    // OXE-467: Terminal details shows the provider session id main captured on its own (no manual search any more).
    // Main reports it through terminal:status; here it reports a Codex session found in the pane's directory.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('terminal:status')
      ipcMain.handle('terminal:status', () => ({
        running: true, seq: 0, altScreen: false, sessionId: 'pty-e2e-session-identity', startedAt: Date.now(),
        agentSession: { agent: 'codex', sessionId: '019f677a-bde3-7f52-94a4-28ad76da8faa', source: 'discovered', resumeCommand: 'codex resume 019f677a-bde3-7f52-94a4-28ad76da8faa' }
      }))
    })
    await page.getByRole('button', { name: 'More pane actions' }).first().click()
    await page.getByRole('menuitem', { name: 'Details' }).click()
    const details = page.getByRole('dialog', { name: 'Terminal details' })
    await expect(details).toBeVisible()
    await expect(details.getByText('Internal IDs and terminal process')).toBeVisible()
    await expect(details.getByText('PTY session ID (terminal)')).toBeHidden()
    await details.screenshot({ path: test.info().outputPath('terminal-details.png') })
    await details.getByText('Internal IDs and terminal process').click()
    await expect(details.getByText('PTY session ID (terminal)')).toBeVisible()
    // The terminal's own PTY id and the provider's native session id are separate rows, and the button is gone.
    await expect(details.getByText('pty-e2e-session-identity')).toBeVisible()
    await expect(details.getByRole('button', { name: 'Find Codex or Claude sessions' })).toHaveCount(0)
    await expect(details.getByText('Provider session ID')).toBeVisible()
    await expect(details.getByTestId('terminal-provider-session-id')).toHaveText('019f677a-bde3-7f52-94a4-28ad76da8faa')
    await expect(details.getByTestId('terminal-provider-session-source')).toHaveText('Detected automatically from local sessions')
    await details.screenshot({ path: test.info().outputPath('provider-session.png') })
    await details.getByRole('button', { name: 'Copy provider session ID' }).click()
    await expect(details.getByRole('button', { name: 'Copy provider session ID' })).toContainText('Copied')
    expect(await app.evaluate(() => (globalThis as typeof globalThis & { __copiedSessionText?: string }).__copiedSessionText)).toBe('019f677a-bde3-7f52-94a4-28ad76da8faa')
  } finally { await app.close() }
})
