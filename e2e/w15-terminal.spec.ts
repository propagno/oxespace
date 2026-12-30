import { mountShellView } from './helpers/shell-view'
import { test, expect } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { launchApp } from './helpers/launch'

test('W15 · terminal retains its process and working directory after a round trip', async ({ browserName }, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(90_000)
  const { app, page, workspaceRoot } = await launchApp({ realClock: true, env: { OXESPACE_E2E_MOCK_NATIVE: '0' } })
  try {
    const { paneId, workspaceId } = await page.evaluate(async root => {
      const api = window.oxe.thread
      if (!api) throw Error('Missing thread service')
      const project = await api.addProject(root)
      const { thread } = await api.create({ projectId: project.projectId, provider: 'codex' })
      const paneId = 'thread-shell:' + thread.id + ':1'
      return { paneId, workspaceId: thread.workspaceId }
    }, workspaceRoot)
    const dispose = await mountShellView(page, paneId)
    try {
      await page.evaluate(input => window.oxe.terminal.start(input), { workspaceId, paneId, cols: 100, rows: 24 })
      const stamp = Date.now()
      const status = () => page.evaluate(id => window.oxe.terminal.status(id), paneId)
      const contains = (marker: string) => page.evaluate(async ({ paneId, marker }) => {
        const { replay } = await window.oxe.terminal.attach({ paneId })
        return replay.includes(marker)
      }, { paneId, marker })
      const write = (data: string) => page.evaluate(args => window.oxe.terminal.write(args), { paneId, data: data + '\r' })
      await expect.poll(async () => (await status()).pid, { timeout: 30_000 }).toBeGreaterThan(0)
      const before = await status()
      expect(before.running).toBe(true)
      expect(before.pid).toBeGreaterThan(0)
      // The assembled marker can only occur in output, never in the echoed command.
      await write('node -e "console.log(\'OXE_\'+\'READY_\'+require(\'node:path\').basename(process.cwd()))"')
      await expect.poll(() => contains('OXE_READY_demo-repo'), { timeout: 30_000 }).toBe(true)
      const ready = Date.now() - stamp
      await page.evaluate(async id => {
        await window.oxe.terminal.detach({ paneId: id })
        await window.oxe.terminal.resize({ paneId: id, cols: 82, rows: 20 })
        await window.oxe.terminal.attach({ paneId: id })
      }, paneId)
      await expect(status()).resolves.toMatchObject({ pid: before.pid, running: true })
      await write('node -e "console.log(\'OXE_\'+\'BACK_\'+require(\'node:path\').basename(process.cwd()))"')
      await expect.poll(() => contains('OXE_BACK_demo-repo'), { timeout: 15_000 }).toBe(true)
      await expect(status()).resolves.toMatchObject({ pid: before.pid, running: true })
      expect(await page.evaluate(() => window.oxe.workspace.list())).toEqual([])
      writeFileSync(info.outputPath('terminal.json'), JSON.stringify({ ready, roundTrip: Date.now() - stamp, samePid: true, sameRoot: true }))
    } finally {
      try { await dispose() } finally { await page.evaluate(id => window.oxe.terminal.stop({ paneId: id }), paneId) }
    }
  } finally { await app.close() }
})
