import { expect, test, type ElectronApplication } from '@playwright/test'
import { launchApp, openDemoWorkspace, resizeWindow, type Appearance } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

/**
 * OXE-533 · the conversation list and /resume in the built app, with the UX benchmark's 35 conversations (two pinned):
 * a pinned row keeps the height of an unpinned row of its variant, with its pin on the title line, the hover actions never cover the title, and
 * /resume lists the saved conversations as left-aligned rows with age, provider and state, the search focused and one
 * paragraph of help below. The main process is the Thread fixture's stand-in.
 */
const SHOTS = 'e2e/screenshots/sidebar'
const NOW = Date.UTC(2026, 9, 14, 12, 0, 0)

async function openList(appearance: Appearance) {
  const launched = await launchApp({ appearance })
  const { app, page, workspaceRoot } = launched
  await resizeWindow(app, 1440, 900)
  await installThreadFixtures(app, workspaceRoot)
  await openDemoWorkspace(page, workspaceRoot)
  await registerThreadProject(app, page, workspaceRoot)
  await openThreadWithState(app, page, workspaceRoot, 'conversation')
  await seedConversations(app, workspaceRoot)
  return launched
}

async function seedConversations(app: ElectronApplication, root: string): Promise<void> {
  await app.evaluate(({ ipcMain, BrowserWindow }, { fixtureRoot, now }) => {
    for (const channel of ['command', 'list']) ipcMain.removeHandler(`thread:${channel}`)
    ipcMain.handle('thread:command', (_event, _id, text: string) => text.trim().startsWith('/resume') ? { kind: 'panel', surface: 'sessions' } : { kind: 'none' })
    const g = globalThis as Record<string, unknown>
    const titles = ['Harden the session cookie', 'Fix flaky retry test', 'Migrate to pnpm workspaces', 'Explain the billing reconciler', 'Add dark mode to settings', 'Upgrade Electron to 38', 'Investigate memory leak in terminal', 'Write release notes 1.6.3', 'Refactor approval cards', 'Profile cold start']
    ipcMain.handle('thread:list', () => {
      const base = { workspaceId: g.e2eWorkspaceId, projectId: 'e2e-project', rootPath: fixtureRoot, nativeSessionId: null, createdAt: now }
      const others = Array.from({ length: 34 }, (_, index) => ({ ...base, id: `h-${index}`, title: titles[index % titles.length] + (index >= titles.length ? ` (${Math.floor(index / titles.length) + 1})` : ''),
        status: index === 1 ? 'running' : index === 3 ? 'failed' : 'idle', lastTurnStatus: index === 3 ? 'failed' : 'completed', pinned: index < 2, provider: index % 3 === 0 ? 'codex' : 'claude', updatedAt: now - (index + 1) * 3_600_000 }))
      return [{ ...base, id: 'e2e-thread', title: 'Retry strategy review', provider: 'claude', status: 'idle', lastTurnStatus: 'completed', pinned: false, updatedAt: now }, ...others]
    })
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('thread:changed', { threadId: 'h-0' })
  }, { fixtureRoot: root, now: NOW })
}

for (const appearance of ['light', 'dark'] as Appearance[]) {
  test(`pinned rows keep their variant's height and hover actions never cover the title (${appearance})`, async () => {
    test.setTimeout(120_000)
    const { app, page, consoleErrors } = await openList(appearance)
    try {
      const pinned = page.locator('[data-ui="thread-pinned-section"] [data-thread-row="h-0"]')
      await expect(pinned).toBeVisible({ timeout: 30_000 })
      // At rest: no pointer over the row and the focus outside it (on hover and focus the age and pin give way to the actions).
      await page.mouse.move(900, 450)
      await page.locator('textarea[data-thread-composer="true"]').focus()
      await expect(pinned.locator('[data-ui="row-pin"]')).toBeVisible()
      // Measured in the page (the title by its ellipsizing cell, the row-title span's parent): the pinned row, and the first unpinned row of the same variant (a two-line main row) the list shows.
      const atRest = await page.evaluate(() => {
        const box = (node: Element | null | undefined) => node ? node.getBoundingClientRect() : null
        const row = document.querySelector('[data-ui="thread-pinned-section"] [data-thread-row="h-0"]')!
        const sameVariant = [...document.querySelectorAll('[data-thread-row]')].find(other => other !== row && !other.closest('[data-ui="thread-pinned-section"]')
          && !other.querySelector('[data-ui="row-pin"]') && Boolean(other.querySelector('[data-ui="row-meta"]')) === Boolean(row.querySelector('[data-ui="row-meta"]')))
        const pin = box(row.querySelector('[data-ui="row-pin"]')), title = box(row.querySelector('[data-ui="row-title"]')?.parentElement), meta = box(row.querySelector('[data-ui="row-meta"]'))
        return { meta, pinnedHeight: box(row.querySelector('[data-ui="sidebar-row"]'))!.height, plainHeight: box(sameVariant?.querySelector('[data-ui="sidebar-row"]'))?.height ?? null, pin, title }
      })
      // The pinned row keeps the height of an unpinned row of its variant: the pin adds no line.
      expect(atRest.plainHeight, 'an unpinned row of the same variant is on screen').not.toBeNull()
      expect(Math.abs(atRest.pinnedHeight - atRest.plainHeight!)).toBeLessThanOrEqual(1)
      // The pin is on the title line (centred on the title's text box, within a pixel or two of grid rounding), above the
      // second line, after the title and never over it.
      const pinMid = atRest.pin!.top + atRest.pin!.height / 2, titleMid = atRest.title!.top + atRest.title!.height / 2
      expect(Math.abs(pinMid - titleMid)).toBeLessThanOrEqual(atRest.title!.height / 2 + 2)
      if (atRest.meta) expect(pinMid).toBeLessThan(atRest.meta.top)
      // The title ellipsizes in its own cell; its text box may round a fraction of a pixel into the gap before the pin.
      expect(atRest.pin!.left).toBeGreaterThanOrEqual(atRest.title!.right - 1)
      await page.locator('[data-ui="thread-pinned-section"]').screenshot({ path: `${SHOTS}/oxe533-pinned-${appearance}.png` })
      // On hover the actions appear and the title ends before them.
      await pinned.locator('[data-ui="sidebar-row"]').hover()
      const actions = pinned.locator('[data-testid="thread-row-action"]')
      await expect(actions.first()).toBeVisible()
      const onHover = await pinned.evaluate(row => ({
        // The title's own span keeps its full text width when ellipsized; the cell around it is what is drawn.
        titleRight: row.querySelector('[data-ui="row-title"]')!.parentElement!.getBoundingClientRect().right,
        firstAction: Math.min(...[...row.querySelectorAll('[data-testid="thread-row-action"]')].map(node => node.getBoundingClientRect().left))
      }))
      expect(onHover.titleRight).toBeLessThanOrEqual(onHover.firstAction + 1)
      await pinned.screenshot({ path: `${SHOTS}/oxe533-pinned-hover-${appearance}.png` })
      expect(consoleErrors.filter(line => line.startsWith('pageerror:'))).toEqual([])
    } finally {
      await app.close()
    }
  })
}

test('resume lists saved conversations with time, provider and state', async () => {
  test.setTimeout(120_000)
  const { app, page, consoleErrors } = await openList('dark')
  try {
    const composer = page.locator('textarea[data-thread-composer="true"]')
    await composer.click(); await composer.fill('/resume'); await composer.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Resume work' })
    await expect(dialog).toBeVisible()
    const rows = dialog.locator('[data-ui="resume-saved-list"] [data-resume-row]')
    // Same agent and folder as the open conversation (the 22 Claude ones), newest first.
    await expect(rows).toHaveCount(22)
    await expect(rows.first().locator('[data-ui="row-title"]')).toHaveText('Fix flaky retry test')
    const first = rows.nth(1)
    await expect(first.locator('[data-ui="row-title"]')).toHaveText('Migrate to pnpm workspaces')
    await expect(first.locator('.agent-provider-icon')).toBeVisible()
    await expect(first).toContainText('3h')
    await expect(first.locator('[data-ui="row-meta"]')).toContainText('Finished')
    // Left-aligned: the title starts at the row's left padding, not centred.
    const [rowBox, titleBox] = await Promise.all([first.boundingBox(), first.locator('[data-ui="row-title"]').boundingBox()])
    expect(titleBox!.x - rowBox!.x).toBeLessThan(rowBox!.width / 4)
    await dialog.screenshot({ path: `${SHOTS}/oxe533-resume-dark.png` })
    expect(consoleErrors.filter(line => line.startsWith('pageerror:'))).toEqual([])
  } finally {
    await app.close()
  }
})

test('resume focuses the search and keeps the help below the list', async () => {
  test.setTimeout(120_000)
  const { app, page, consoleErrors } = await openList('light')
  try {
    const composer = page.locator('textarea[data-thread-composer="true"]')
    await composer.click(); await composer.fill('/resume'); await composer.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Resume work' })
    await expect(dialog.getByRole('searchbox', { name: 'Find a session' })).toBeFocused()
    const help = dialog.locator('[data-ui="resume-help"]')
    await expect(help).toBeVisible()
    expect(await dialog.evaluate(node => {
      const list = node.querySelector('[data-ui="resume-saved-list"]'), text = node.querySelector('[data-ui="resume-help"]')
      return Boolean(list && text && list.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING)
    })).toBe(true)
    await page.keyboard.type('billing')
    await expect(dialog.locator('[data-resume-row]')).toHaveCount(2)
    await dialog.screenshot({ path: `${SHOTS}/oxe533-resume-light.png` })
    expect(consoleErrors.filter(line => line.startsWith('pageerror:'))).toEqual([])
  } finally {
    await app.close()
  }
})
