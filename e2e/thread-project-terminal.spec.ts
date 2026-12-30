import { expect, test } from '@playwright/test'
import { launchApp } from './helpers/launch'
import { mountShellView } from './helpers/shell-view'

test('Thread owns a real shell that survives panel detach without creating a Code workspace', async () => {
  test.setTimeout(60000)
  const { app, page, workspaceRoot: root } = await launchApp({ realClock: true, env: { OXESPACE_E2E_MOCK_NATIVE: '0' } })
  let dispose: (() => Promise<void>) | undefined
  try {
    const ids = await test.step('register project and create thread', () => page.evaluate(async root => {
      const project = await window.oxe.thread!.addProject(root)
      const snapshot = await window.oxe.thread!.create({ projectId: project.projectId, provider: 'codex' })
      return { workspaceId: snapshot.thread.workspaceId, paneId: `thread-shell:${snapshot.thread.id}:1` }
    }, root))
    dispose = await mountShellView(page, ids.paneId)
    await test.step('start shell and write marker', () => page.evaluate(async ids => {
      await window.oxe.terminal.start({ ...ids, cols: 100, rows: 24 })
      await window.oxe.terminal.write({ paneId: ids.paneId, data: 'echo OXE_THREAD_SHELL_READY\r' })
    }, ids))
    await expect.poll(() => page.evaluate(async ids => (await window.oxe.terminal.attach({ paneId: ids.paneId })).replay, ids)).toContain('OXE_THREAD_SHELL_READY')
    const before = await page.evaluate(ids => window.oxe.terminal.status(ids.paneId), ids)
    await page.evaluate(async ids => {
      await window.oxe.terminal.detach({ paneId: ids.paneId })
      await window.oxe.terminal.resize({ paneId: ids.paneId, cols: 70, rows: 16 })
      await window.oxe.terminal.attach({ paneId: ids.paneId })
    }, ids)
    expect(await page.evaluate(ids => window.oxe.terminal.status(ids.paneId), ids)).toMatchObject({ running: true, pid: before.pid })
    expect(await page.evaluate(() => window.oxe.workspace.list())).toEqual([])
    await test.step('stop shell', () => page.evaluate(ids => window.oxe.terminal.stop({ paneId: ids.paneId }), ids))
    expect(await page.evaluate(ids => window.oxe.terminal.status(ids.paneId), ids)).toMatchObject({ running: false })
  } finally {
    try { await dispose?.() } finally { await test.step('close application', () => app.close()) }
  }
})
