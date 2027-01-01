import { mountShellView } from './helpers/shell-view'
import { test, expect } from '@playwright/test'
import { realpathSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { launchApp } from './helpers/launch'

// A synthetic 1.6.31 profile with an accepted restriction. The widened file
// must stay pending while the shell starts, so the legacy row remains in use.
async function legacyProfile() {
  const prior = await launchApp({ realClock: true, env: { OXESPACE_E2E_MOCK_NATIVE: '0' } })
  await prior.app.close()
  const root = realpathSync.native(prior.workspaceRoot).replace(/\\/g, '/')
  const subject = 'project:' + (process.platform === 'win32' ? root.toLowerCase() : root)
  const modes = { android: 'on-demand', app: 'on-demand', data: 'off', docs: 'on-demand', orchestration: 'on-demand', preview: 'always' }
  const hash = createHash('sha256').update(JSON.stringify({ modes, state: 'value' })).digest('hex')
  const value = Object.fromEntries(Object.entries(modes).map(([key, mode]) => [key, { mode, source: key === 'data' ? 'project' : 'default' }]))
  const db = new DatabaseSync(join(prior.root, 'oxespace.sqlite3'))
  try {
    db.prepare("INSERT INTO accepted_project_config (subject, file, projection_hash, projection_json, accepted_via, accepted_at) VALUES (?, 'oxe.yaml', ?, ?, 'inherited', 1)")
      .run(subject, hash, JSON.stringify({ state: 'value', value }))
  } finally { db.close() }
  return prior
}

for (const upgrade of [false, true]) test('W15 · terminal retains its process and working directory after a round trip' + (upgrade ? ' · upgrade from 1.6.31' : ''), async ({ browserName }, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(90_000)
  const reopen = upgrade ? await legacyProfile() : undefined
  const { app, page, workspaceRoot } = await launchApp({ reopen, realClock: true, env: { OXESPACE_E2E_MOCK_NATIVE: '0' } })
  try {
    const defaultShellProfileId = process.platform === 'win32' ? 'builtin-powershell' : 'builtin-bash'
    const { paneId, workspaceId } = await page.evaluate(async ({ root, upgrade, defaultShellProfileId }) => {
      // A thread shell has no workspaces row. Only a Code pane exercises the
      // accepted project policy when preparing MCP arguments at shell startup.
      if (upgrade) {
        const ws = await window.oxe.workspace.create({ rootPath: root, layoutPreset: 1, autoStart: false, defaultShellProfileId })
        if (!('panes' in ws)) throw Error('Could not create the upgrade test workspace')
        return { workspaceId: ws.id, paneId: ws.panes[0].id }
      }
      const api = window.oxe.thread
      if (!api) throw Error('Missing thread service')
      const project = await api.addProject(root)
      const { thread } = await api.create({ projectId: project.projectId, provider: 'codex' })
      const paneId = 'thread-shell:' + thread.id + ':1'
      return { paneId, workspaceId: thread.workspaceId }
    }, { root: workspaceRoot, upgrade, defaultShellProfileId })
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
      const workspaces = await page.evaluate(() => window.oxe.workspace.list())
      if (upgrade) expect(workspaces.map(workspace => workspace.id)).toContain(workspaceId)
      else expect(workspaces).toEqual([])
      writeFileSync(info.outputPath('terminal.json'), JSON.stringify({ ready, roundTrip: Date.now() - stamp, samePid: true, sameRoot: true }))
    } finally {
      try { await dispose() } finally { await page.evaluate(id => window.oxe.terminal.stop({ paneId: id }), paneId) }
    }
  } finally { await app.close() }
})
