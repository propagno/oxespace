import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import { launchApp } from './helpers/launch'

test('Claude artifacts default on and preserve opt-out across Electron restarts', async () => {
  test.setTimeout(60_000)
  // Use the real settings IPC and SQLite, still isolated by launchApp's synthetic profile.
  const env = { OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DISABLE_AUTO_UPDATE: '1' }
  const original = await launchApp({ env, realClock: true, locale: 'pt-BR' })
  try {
    expect(await original.app.evaluate(({ app }) => [app.getPath('userData'), process.env.OXESPACE_DB_PATH]))
      .toEqual([join(original.root, 'user-data'), join(original.root, 'oxespace.sqlite3')])
    expect(await original.page.evaluate(() => window.oxe.thread!.claudeArtifacts!())).toBe(true)
    expect(await original.page.evaluate(() => window.oxe.thread!.setClaudeArtifacts!(false))).toBe(false)
  } finally { await original.app.close() }
  const reopened = await launchApp({ env, reopen: original, realClock: true, locale: 'en-US' })
  try {
    expect(await reopened.page.evaluate(() => window.oxe.thread!.claudeArtifacts!())).toBe(false)
    expect(await reopened.page.evaluate(() => window.oxe.thread!.setClaudeArtifacts!(true))).toBe(true)
    expect(await reopened.page.evaluate(() => window.oxe.thread!.claudeArtifacts!())).toBe(true)
  } finally { await reopened.app.close() }
})
