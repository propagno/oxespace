import { test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { launchApp, layoutAtWidth, openDemoWorkspace, type Appearance } from '../helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from '../helpers/thread-fixtures'

/**
 * OXE-552 · captures of the OxeChat conversation list for the main × branch side by side (lane S, 1.6.3). Captures only:
 * no assertion, every step soft, so the same file runs on main (before) and on the branch (after) through manual-ops
 * `acceptance` (spec_ref = the branch, product_ref = main or the branch). 22 conversations in every state: working,
 * needs you (a mini card), failed, stopped and unconfirmed, read-only, finished, idle, a worktree with changes, a
 * parallel chat, pinned rows, three providers. Light and dark, wide (1440×900) and narrow (900×700). The main process is
 * the Thread fixture's stand-in; no provider is called.
 */
const NOW = Date.UTC(2026, 10, 29, 12, 0, 0)
const SIZES = [{ name: 'wide', w: 1440, h: 900 }, { name: 'narrow', w: 900, h: 700 }] as const

async function seedList(app: ElectronApplication, root: string): Promise<void> {
  await app.evaluate(({ ipcMain, BrowserWindow }, { fixtureRoot, now }) => {
    for (const channel of ['list', 'pending-requests-all', 'sessions']) ipcMain.removeHandler(`thread:${channel}`)
    const g = globalThis as Record<string, unknown>
    const base = { workspaceId: g.e2eWorkspaceId, projectId: 'e2e-project', rootPath: fixtureRoot, nativeSessionId: null, pinned: false, provider: 'claude', status: 'idle', lastTurnStatus: 'completed' }
    const hour = 3_600_000
    const rows: Array<Record<string, unknown>> = [
      { id: 'e2e-thread', title: 'Retry strategy review', updatedAt: now },
      { id: 's-run', title: 'Fix flaky retry test', status: 'running', lastTurnStatus: undefined, pinned: true, updatedAt: now - 2 * 60_000 },
      { id: 's-pin', title: 'Harden the session cookie', provider: 'codex', pinned: true, updatedAt: now - hour },
      { id: 's-ask', title: 'Run the database migration', status: 'approval', lastTurnStatus: undefined, updatedAt: now - 5 * 60_000 },
      { id: 's-fail', title: 'Analyse the billing reconciler', provider: 'codex', status: 'failed', lastTurnStatus: 'failed', lastFailureCode: 'network', access: 'read-only', updatedAt: now - 63 * 24 * hour },
      { id: 's-stop', title: 'Faça uma análise por módulo', status: 'interrupted', lastTurnStatus: 'interrupted', providerObservation: { state: 'unknown', observedAt: now, source: 'unavailable', detail: 'restart' }, updatedAt: now - 38 * 24 * hour },
      { id: 's-stop-ro', title: 'Faça o ajuste em alguns testes', provider: 'codex', status: 'interrupted', lastTurnStatus: 'interrupted', access: 'read-only', updatedAt: now - 64 * 24 * hour },
      { id: 's-ro', title: 'oi', provider: 'codex', access: 'read-only', updatedAt: now - 24 * hour },
      { id: 's-ag', title: 'Oi', provider: 'antigravity', updatedAt: now - 24 * hour },
      { id: 's-new', title: 'New conversation', lastTurnStatus: undefined, updatedAt: now - 30 * 60_000 },
      { id: 's-wt', title: 'Migrate to pnpm workspaces', ownedWorktree: { path: `${fixtureRoot}-wt`, branch: 'chore/pnpm-workspaces', projectRoot: fixtureRoot, baseSha: '0'.repeat(40), createdAt: 1 }, updatedAt: now - 3 * hour },
      { id: 's-child', title: 'Try the lockfile route', parentThreadId: 's-wt', provider: 'codex', updatedAt: now - 3 * hour },
      ...['Explain the billing reconciler', 'Add dark mode to settings', 'Upgrade Electron to 38', 'Investigate memory leak in terminal', 'Write release notes 1.6.3', 'Refactor approval cards', 'Profile cold start', 'Audit the MCP servers', 'Tidy the changelog', 'Review the merge train']
        .map((title, index) => ({ id: `s-old-${index}`, title, provider: index % 3 === 0 ? 'codex' : 'claude', updatedAt: now - (index + 2) * 24 * hour }))
    ]
    const list = rows.map((row, index) => ({ ...base, createdAt: now - index * 1000, ...row }))
    ipcMain.handle('thread:list', () => list)
    ipcMain.handle('thread:pending-requests-all', () => [{ threadId: 's-ask', workspaceId: g.e2eWorkspaceId, threadTitle: 'Run the database migration', requestId: 'r-ask', kind: 'approval', title: 'Claude wants to run a command', createdAt: now, generation: 1, command: 'npm run migrate -- --env staging', policy: { decision: 'ask', reasons: ['changes files'], level: 'orange' }, impact: { risk: 'medium', reversible: true, kind: 'command' } }])
    ipcMain.handle('thread:sessions', () => list.filter(row => !row.parentThreadId).map(row => ({ id: row.id, rootPath: row.rootPath, chats: [{ id: row.id, provider: row.provider, main: true, status: row.status, changes: row.id === 's-wt' ? { additions: 42, deletions: 7 } : { additions: 0, deletions: 0 } }],
      openChatId: row.id, archived: false, changes: row.id === 's-wt' ? { additions: 42, deletions: 7 } : { additions: 0, deletions: 0 } })))
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('thread:changed', { threadId: 's-run' })
  }, { fixtureRoot: root, now: NOW })
}

async function settle(page: Page): Promise<void> {
  await page.mouse.move(1, 1)
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await page.waitForTimeout(400)
}

for (const appearance of ['light', 'dark'] as Appearance[]) {
  test(`OXE-552 captures of the OxeChat list (${appearance})`, async () => {
    test.setTimeout(240_000)
    const errors: string[] = []
    const shot = async (name: string, target: Locator | Page) => {
      try { await target.screenshot({ path: test.info().outputPath(`${appearance}-${name}.png`), animations: 'disabled' }) } catch (error) { errors.push(`${name}: ${String(error).slice(0, 200)}`) }
    }
    const { app, page, workspaceRoot } = await launchApp({ appearance })
    try {
      await layoutAtWidth(app, page, SIZES[0].w, SIZES[0].h)
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      await seedList(app, workspaceRoot)
      const sidebar = page.getByRole('complementary', { name: 'OxeChat sidebar' })
      await page.locator('[data-ui="row-attention"]').first().waitFor({ timeout: 15_000 }).catch(error => errors.push(`mini card: ${String(error).slice(0, 120)}`))
      for (const size of SIZES) {
        await layoutAtWidth(app, page, size.w, size.h).catch(error => errors.push(`resize ${size.name}: ${String(error).slice(0, 120)}`))
        await settle(page)
        await shot(`${size.name}-sidebar`, sidebar)
        await shot(`${size.name}-window`, page)
      }
      await layoutAtWidth(app, page, SIZES[0].w, SIZES[0].h).catch(() => undefined)
      // Hover and keyboard focus on a finished row; the state selector on Needs you.
      const row = sidebar.locator('[data-thread-row="s-old-1"] [data-ui="sidebar-row"]')
      await row.hover().catch(error => errors.push(`hover: ${String(error).slice(0, 120)}`))
      await page.waitForTimeout(300)
      await shot('wide-row-hover', sidebar)
      await row.focus().catch(() => undefined)
      await page.mouse.move(1, 1)
      await page.waitForTimeout(300)
      await shot('wide-row-focus', sidebar)
      await sidebar.getByRole('radio', { name: /^Needs you/ }).click().catch(error => errors.push(`filter: ${String(error).slice(0, 120)}`))
      await settle(page)
      await shot('wide-needs-you', sidebar)
      await sidebar.getByRole('radio', { name: /^All/ }).click().catch(() => undefined)
      const notes = { errors, rows: await sidebar.locator('[data-ui="sidebar-row"]').evaluateAll(nodes => nodes.map(node => ({ lines: node.getAttribute('data-lines'), variant: node.getAttribute('data-variant'), height: Math.round(node.getBoundingClientRect().height * 10) / 10, text: (node.textContent ?? '').slice(0, 60),
        // QA-Chat: the face of the title, of line 2 (the state) and of the age, as the app computes them.
        fonts: Object.fromEntries((['[data-ui="row-title"]', '[data-ui="row-meta"]', 'small'] as const).map(selector => { const el = node.querySelector(selector); return [selector, el ? getComputedStyle(el).fontFamily.split(',')[0] : null] })) }))) }
      writeFileSync(test.info().outputPath(`${appearance}-notes.json`), JSON.stringify(notes, null, 2))
    } finally {
      await app.close().catch(() => undefined)
    }
  })
}
