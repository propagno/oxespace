import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { launchApp } from './helpers/launch'

// Real inference is explicitly opt-in, one request per selected CLI.
for (const provider of ['codex', 'claude', 'antigravity'] as const) {
  test('thread provider recovery · ' + provider, async () => {
    test.skip(process.env.OXE_TIMELINE_LIVE !== provider, 'Requires explicitly authorized inference')
    test.setTimeout(300_000)
    const env = { OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DISABLE_AUTO_UPDATE: '1' }
    const original = await launchApp({ liveAccount: true, realClock: true, env })
    const { root, workspaceRoot, page, app } = original
    let id = ''
    try {
      expect(await app.evaluate(({ app }) => [app.getPath('userData'), process.env.OXESPACE_DB_PATH]))
        .toEqual([join(root, 'user-data'), join(root, 'oxespace.sqlite3')])
      execFileSync('git', ['init', '--quiet'], { cwd: workspaceRoot })
      id = await page.evaluate(async ({provider, workspaceRoot}) => {
        const api = window.oxe.thread!
        const {projectId} = await api.addProject(workspaceRoot)
        const {thread} = await api.create({ projectId, rootPath: workspaceRoot, provider, access: 'read-only' })
        if (thread.provider !== provider || thread.rootPath !== workspaceRoot || thread.access !== 'read-only') throw Error('Unexpected thread configuration')
        return thread.id
      }, {provider, workspaceRoot})
      await page.evaluate(id => window.oxe.thread!.send(id, 'Do not use tools or read files. Reply only with TIMELINE-OK.'), id)
      await expect.poll(() => page.evaluate(async id => {
        const snapshot = await window.oxe.thread!.read(id)
        return snapshot.events.some(e => e.type === 'completed' && e.status === 'completed') &&
          snapshot.events.some(e => e.type === 'message' && e.role === 'assistant' && e.text.includes('TIMELINE-OK'))
      }, id), {timeout: 180_000, intervals: [1000]}).toBe(true)
    } finally {
      const start = Date.now()
      const child = app.process()
      await app.close()
      const duration = Date.now() - start
      console.log('Profile shutdown ms', duration)
      expect(child.exitCode).toBe(0)
      expect(duration).toBeLessThan(15_000)
    }
    const reopened = await launchApp({ liveAccount: true, realClock: true, env, reopen: original })
    try {
      const state = await reopened.page.evaluate(async id => {
        const snapshot = await window.oxe.thread!.read(id)
        return { provider: snapshot.thread.provider, status: snapshot.thread.status,
          turns: snapshot.turns?.map(turn => turn.status),
          results: snapshot.events.filter(e => e.type === 'completed').length,
          replies: snapshot.events.filter(e => e.type === 'message' && e.role === 'assistant' && e.text.includes('TIMELINE-OK')).length,
          tools: snapshot.events.filter(e => e.type === 'tool').length,
          pending: snapshot.pendingRequests?.length ?? 0 }
      }, id)
      expect(state).toEqual({ provider, status: 'idle', turns: ['completed'], results: 1, replies: 1, tools: 0, pending: 0 })
    } finally { await reopened.app.close() }
  })
}
