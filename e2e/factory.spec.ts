import { expect, test } from '@playwright/test'
import { factoryTestEnv } from './helpers/factory-test-env'
import { launchApp } from './helpers/launch'
import { removeTempDir } from '../tests/helpers/removeTempDir'

test('Factory preload requires explicit workspace and never accepts a renderer actor', async () => {
  const { app, page, root: dir, workspaceRoot: root } = await launchApp({ realClock: true, env: factoryTestEnv })
  try {
    await page.waitForFunction(() => !!window.oxe?.factory)
    const workspaceId = await page.evaluate(async rootPath => {
      const workspace = await window.oxe.workspace.create({ rootPath, layoutPreset: 1, autoStart: false })
      if (!('id' in workspace)) throw Error('Expected an isolated workspace')
      return workspace.id
    }, root)
    expect(await page.evaluate(id => window.oxe.factory.list({ workspaceId: id }), workspaceId)).toMatchObject({ items: [] })
    await expect(page.evaluate(() => window.oxe.factory.list({ workspaceId: 'absent' }))).rejects.toThrow(/INVALID_SCOPE/)
    await expect(page.evaluate(id => {
      const input = { workspaceId: id, actor: 'user' }
      return window.oxe.factory.list(input)
    }, workspaceId)).rejects.toThrow(/INVALID_FIELDS/)
    expect(await page.evaluate(() => {
      const unsubscribe = window.oxe.factory.onChanged(() => {})
      unsubscribe()
      return typeof unsubscribe
    })).toBe('function')
  } finally {
    try { await app.close() } finally { removeTempDir(dir) }
  }
})
