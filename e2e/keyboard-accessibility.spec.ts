import { _electron as electron, expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp, openDemoWorkspace } from './helpers/launch'
import { modeButton } from './helpers/modes'
import { installThreadFixtures, registerThreadProject } from './helpers/thread-fixtures'

test('primary Code navigation works by keyboard and restores focus after dialogs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oxe-keyboard-'))
  const workspaceRoot = join(root, 'demo')
  mkdirSync(workspaceRoot, { recursive: true })
  const app = await electron.launch({ args: [join(process.cwd(), 'e2e/electron-main.cjs')], env: {
    ...process.env, OXESPACE_DISABLE_SINGLE_INSTANCE: '1', OXESPACE_E2E_MOCK_NATIVE: '1', OXESPACE_DB_PATH: join(root, 'db.sqlite3')
  } })
  try {
    const page = await app.firstWindow()
    await page.waitForURL(/index\.html/)
    await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.show(); window.focus() })
    await page.setViewportSize({ width: 900, height: 650 })
    await page.locator('button[data-app-mode="code"]').click()

    const create = page.getByTestId('btn-new-workspace')
    await create.focus()
    await expect(create).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('wizard-dir-input')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('wizard-dir-input')).not.toBeVisible()
    await expect(create).toBeFocused()

    // OXE-254: the single Panels menu trigger lives in the workspace topbar once a workspace is open.
    await create.click()
    await page.getByTestId('wizard-dir-input').fill(workspaceRoot)
    await page.getByTestId('wizard-launch-btn').click()
    await expect(page.locator('[data-testid="workspace-grid"], [data-testid="workspace-split-grid"]').first()).toBeVisible()

    const tools = page.getByTestId('btn-open-tools')
    await tools.focus()
    await expect(tools).toBeFocused()
    await page.keyboard.press('Enter')
    const menu = page.getByRole('menu', { name: /Panels|More tools/ })
    await expect(menu).toBeVisible()
    expect(await page.evaluate(() => document.activeElement?.closest('[role="menu"]') !== null)).toBe(true)
    await page.keyboard.press('Escape')
    await expect(menu).not.toBeVisible()
    await expect(tools).toBeFocused()
  } finally { await app.close() }
})

// OXE-534 CA-2: the app moves focus to the conversation's title when it opens; that is no keyboard step of the
// person's, so the title shows no ring (before, Chromium drew :focus-visible on it after a pointer open).
test('the conversation title shows no focus ring after a pointer open', async () => {
  test.setTimeout(120_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'light' })
  try {
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await modeButton(page, 'thread').click()
    await page.getByRole('button', { name: 'New conversation in repo' }).click()
    await page.locator('[data-ui="new-conversation-title"]').waitFor()
    await page.locator('[data-ui="composer"] textarea').fill('Start')
    // Sent with the pointer: the new conversation opens and its title takes the focus.
    await page.getByRole('button', { name: 'Send', exact: true }).first().click()
    const title = page.locator('[data-ui="chat-title"]')
    await expect(title).toBeFocused()
    const ring = () => title.evaluate(element => ({ visible: element.matches(':focus-visible'), outline: getComputedStyle(element).outlineStyle }))
    expect(await ring()).toEqual({ visible: false, outline: 'none' })
    // The state changes that follow (the fixture's answer arriving) leave it without a ring too.
    await app.evaluate(() => (globalThis as unknown as { applyThreadState: (state: unknown) => void }).applyThreadState({ status: 'idle', title: 'Session storage', events: [{ type: 'message', id: 'u1', role: 'user', text: 'Start' }, { type: 'message', id: 'a1', role: 'assistant', text: 'Use an HttpOnly cookie.' }, { type: 'completed', status: 'completed' }] }))
    await expect(title).toContainText('Session storage')
    expect((await ring()).visible).toBe(false)
  } finally {
    await app.close()
  }
})
