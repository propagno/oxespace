import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { launchApp } from './helpers/launch'

test('OxeChat filters the real catalog and negotiates turn patches across preload', async () => {
  test.setTimeout(90_000)
  const { app, page, root, workspaceRoot } = await launchApp({ realClock: true, env: { OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DISABLE_AUTO_UPDATE: '1' } })
  try {
    expect(await app.evaluate(({ app }) => [app.getPath('userData'), process.env.OXESPACE_DB_PATH]))
      .toEqual([join(root, 'user-data'), join(root, 'oxespace.sqlite3')])
    const result = await page.evaluate(async root => {
      const api = window.oxe.thread!
      const { projectId } = await api.addProject(root)
      const create = async () => (await api.create({ projectId, rootPath: root, provider: 'claude', access: 'read-only' })).thread.id
      const first = await create()
      await api.command!(first, '/rename Active')
      const second = await create()
      await api.command!(second, '/rename Background')
      const base = await api.read(first)
      if (!base.sync || !api.readSince || first === second) throw Error('Expected two independent conversations and a cursor')
      const rejects = (request: Promise<unknown>) => request.then(() => false, () => true)
      const legacy = await api.readSince(first, base.sync)
      const patch = await api.readSince(first, { ...base.sync, turnPatches: true })
      return {
        titles: (await api.list([second])).map(row => row.title),
        empty: (await api.list([])).length,
        legacy: legacy.ok && legacy.turnsFromRevision === undefined,
        patch: patch.ok && patch.turnsFromRevision === base.sync.revision && patch.turns.length === 0,
        badFilter: await rejects(api.list(Array(65).fill(first))),
        badId: await rejects(api.list([''])),
        badCursor: await rejects(api.readSince(first, { ...base.sync, turnPatches: 'true' as unknown as true }))
      }
    }, workspaceRoot)
    expect(result).toEqual({ titles: ['Background'], empty: 0, legacy: true, patch: true, badFilter: true, badId: true, badCursor: true })
  } finally { await app.close() }
})
