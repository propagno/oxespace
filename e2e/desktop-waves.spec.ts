import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { modeButton } from './helpers/modes'
import { installThreadFixtures, openThreadWithState, registerThreadProject, setThreadState, THREAD_STATES } from './helpers/thread-fixtures'

test('Keyboard journey through Chat and docked tools', async ({ browserName }, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(120_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'dark', locale: 'en-US' })
  let recording = false
  let recorder: Promise<void> | undefined
  try {
    page.setDefaultTimeout(10000)
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await layoutAtWidth(app, page, 1550, 890)
    await app.evaluate(({ ipcMain }) => {
      const events: string[] = []
      ;(globalThis as Record<string, unknown>).journeyEvents = events
      for (const op of ['respond', 'respond-pending', 'interrupt']) {
        ipcMain.removeHandler('thread:' + op)
        ipcMain.handle('thread:' + op, () => { events.push(op); return { ok: true } })
      }
    })
    const events = () => app.evaluate(() => (globalThis as Record<string, unknown>).journeyEvents)
    if (process.env.OXE_WAVE_RECORD === '1') {
      recording = true
      mkdirSync(info.outputPath('frames'), { recursive: true })
      recorder = (async () => {
        for (let i = 0; recording && i < 500; i++) {
          const start = Date.now()
          const frame = await app.evaluate(async ({ BrowserWindow }) => {
            const bitmap = await BrowserWindow.getAllWindows()[0].webContents.capturePage()
            return bitmap.resize({ width: 1080 }).toJPEG(88).toString('base64')
          })
          writeFileSync(info.outputPath('frames', String(i).padStart(4, '0') + '.jpg'), Buffer.from(frame, 'base64'))
          await new Promise(resolve => setTimeout(resolve, Math.max(0, 167 + start - Date.now())))
        }
      })()
    }
    const pause = async () => { if (recording) await page.waitForTimeout(800) }
    await modeButton(page, 'thread').press('Enter')
    await page.getByRole('button', { name: 'New conversation in repo' }).press('Enter')
    const composer = page.locator('[data-ui="composer"]:visible')
    const message = composer.locator('textarea')
    await expect(message).toBeVisible()
    await pause()
    await composer.locator('input[type="file"]').setInputFiles({
      name: 'example.png', mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    })
    await expect(composer.getByRole('button', { name: /example\.png/i }).first()).toBeVisible()
    const prompt = 'How should sessions be stored?'
    await message.fill(prompt)
    await pause()
    await message.press('Enter')
    await expect.poll(() => app.evaluate(() => (globalThis as Record<string, unknown>).e2eThreadSends)).toEqual([prompt])
    await setThreadState(app, workspaceRoot, 'conversation')
    await expect(page.locator('.thread-timeline')).toContainText('HttpOnly')
    await pause()
    const plan = composer.locator('[data-mode="plan"]')
    await plan.press('Enter')
    await expect(plan).toHaveAttribute('aria-pressed', 'true')
    const followup = 'Update the Thread guide'
    await message.fill(followup)
    await pause()
    await message.press('Enter')
    await expect.poll(() => app.evaluate(() => (globalThis as Record<string, unknown>).e2eThreadSends)).toEqual([prompt, followup])
    const startedAt = Date.now()
    const eventsFor = (state: 'conversation' | 'approval') => {
      const source = THREAD_STATES[state].events
      return typeof source === 'function' ? source({ root: workspaceRoot }) : source
    }
    const history = [...eventsFor('conversation'), { type: 'message', role: 'user', id: 'u2', text: followup }]
    const advance = async (status: 'approval' | 'running') => {
      await app.evaluate((_ctx, payload) => {
        ;(globalThis as unknown as { applyThreadState: (value: unknown) => void }).applyThreadState(payload)
      }, { status, title: followup, provider: 'claude', events: status === 'approval' ? [...history, ...eventsFor('approval').slice(1)] : history,
        deliveries: { u2: { state: 'delivered', updatedAt: Date.now() } },
        turns: [{ id: 'u2', sequence: 2, startedAt, status: 'running', configuration: {} }] })
    }
    await advance('approval')
    const allow = page.getByRole('button', { name: /Allow once/ })
    await expect(allow).toBeEnabled()
    await pause()
    await expect(page.locator('.thread-message-user').filter({ hasText: followup })).toHaveCount(1)
    await allow.press('Enter')
    await expect.poll(events).toEqual([expect.stringMatching(/^respond/)])
    await advance('running')
    await expect(allow).toHaveCount(0)
    await pause()
    await composer.getByRole('button', { name: /Stop turn/i }).press('Enter')
    await expect.poll(events).toEqual([expect.stringMatching(/^respond/), 'interrupt'])
    await setThreadState(app, workspaceRoot, 'workbench')
    await page.locator('.thread-header-panel').and(page.getByRole('button', { name: /Browser|Preview/i })).first().press('Enter')
    const panel = page.locator('.thread-review-host:visible')
    const address = panel.locator('.web-preview-address-input')
    await expect(address).toBeVisible()
    const before = await address.inputValue()
    await address.fill('unsubmitted.invalid')
    await address.press('Escape')
    await expect(address).toHaveValue(before)
    const menu = async (name: string) => {
      await panel.locator('.thread-review-menu button').first().press('Enter')
      await page.getByRole('menuitem', { name, exact: true }).press('Enter')
    }
    await pause()
    await menu('Dock on the left')
    await expect(panel).toHaveAttribute('data-dock', 'left')
    const feedback = page.getByText('Project layout updated', { exact: true })
    await expect(feedback).toHaveCount(1)
    await expect(feedback.locator('..')).toHaveAttribute('role', 'status')
    await expect(feedback.locator('..')).toHaveClass(/sr-only/)
    const tabs = panel.locator('.thread-aux-tab')
    const order = await tabs.allTextContents()
    await menu('Move tab left')
    await expect.poll(() => tabs.allTextContents()).not.toEqual(order)
    await pause()
    await page.screenshot({ path: info.outputPath('left.png') })
    await panel.getByRole('tab', { name: /Terminal/ }).press('Enter')
    const session = panel.locator('.thread-terminal-surface')
    await expect(session).toBeVisible()
    await session.evaluate(el => el.setAttribute('data-identity', 'retained'))
    await panel.getByRole('button', { name: 'Minimize terminal' }).press('Enter')
    await expect(panel).toHaveCount(0)
    await pause()
    await page.getByRole('button', { name: 'Restore terminal' }).press('Enter')
    await expect(session).toHaveAttribute('data-identity', 'retained')
    await menu('Reset project panel layout')
    await expect(panel).toHaveAttribute('data-dock', 'right')
    await panel.getByRole('tab', { name: /Changes/ }).press('Enter')
    await expect(panel).toHaveAttribute('data-panel', 'changes')
    await pause()
    await page.screenshot({ path: info.outputPath('review.png') })
    await message.fill('Review the remaining changes')
    await message.focus()
    await pause()
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' })
    await page.keyboard.press('Tab')
    await expect(message).toHaveValue('Review the remaining changes')
    await expect.poll(() => page.evaluate(() => document.activeElement?.matches(':focus-visible'))).toBe(true)
    await page.screenshot({ path: info.outputPath('contrast.png') })
    await expect.poll(() => app.evaluate(() => (globalThis as Record<string, unknown>).e2eThreadSends)).toEqual([prompt, followup])
  } finally {
    recording = false
    try { await recorder } finally { await app.close() }
  }
})

test('Long titles and keyboard search with 1,000 sessions', async ({ browserName }, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(90_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'light', locale: 'pt-BR', density: 'comfortable' })
  try {
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await layoutAtWidth(app, page, 1050, 820)
    await openThreadWithState(app, page, workspaceRoot, 'conversation')
    const nav = page.locator('.thread-navigation:visible')
    const start = Date.now()
    await app.evaluate(({ BrowserWindow }, root) => {
      const g = globalThis as Record<string, unknown>
      const base = { workspaceId: g.e2eWorkspaceId, projectId: 'e2e-project', rootPath: root, provider: 'claude',
        nativeSessionId: null, pinned: false, createdAt: 1, status: 'idle', lastTurnStatus: 'completed' }
      g.e2eExtraThreads = Array.from({ length: 998 }, (_, index) => ({
        ...base, id: 'load-' + index, updatedAt: Date.now() - index, title: ('Sessão ' + index + ' • ' + (index < 99 ? 'Caju ' : '') + 'Mandacaru '.repeat(12)).slice(0, 120),
        ...(index === 0 ? { ownedWorktree: { path: root + '-wt', branch: 'fix/contraste', projectRoot: root, baseSha: '0'.repeat(40), createdAt: 1 } } : {}),
        ...(index === 1 || index === 2 ? { parentThreadId: 'load-' + (index - 1) } : {})
      }))
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('thread:changed', { threadId: 'load-0' })
    }, workspaceRoot)
    const head = nav.locator('[data-thread-row="load-0"]')
    await expect(head).toBeVisible({ timeout: 15000 })
    const loaded = Date.now() - start
    const title = head.locator('[data-ui="row-title"]')
    expect((await title.textContent())?.trim()).toHaveLength(120)
    await expect(head.locator('[data-ui="row-meta"]')).toHaveCount(0)
    await expect(head.locator('[data-ui="row-state"]')).toContainText('fix/contraste')
    const nested = nav.locator('[data-thread-branch="load-0"] [data-thread-branch="load-1"] [data-thread-row="load-2"]')
    await expect(nested).toHaveCount(1)
    await expect(nested).toBeVisible()
    await expect(nav.locator('[data-thread-row="load-2"]')).toHaveCount(1)
    const bounds = await nav.boundingBox()
    expect(await head.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: info.outputPath('tree.png'), clip: bounds! })
    const search = nav.getByRole('searchbox')
    await search.focus()
    await search.fill('Caju')
    const matches = nav.locator('[data-thread-row^="load-"]')
    await expect(matches).toHaveCount(96)
    await nav.locator('.thread-show-more').press('Enter')
    await expect(matches).toHaveCount(99)
    expect(await matches.evaluateAll(rows => new Set(rows.map(row => row.getAttribute('data-thread-row'))).size)).toBe(99)
    await search.focus()
    const timings: number[] = []
    for (const id of [997, 991, 987, 9999, 995]) {
      const then = Date.now()
      await search.fill('Sessão ' + id)
      if (id === 9999) await expect(nav.locator('[data-thread-row]')).toHaveCount(0)
      else await expect(nav.locator('[data-thread-row="load-' + id + '"]')).toBeVisible()
      timings.push(Date.now() - then)
    }
    await expect(search).toBeFocused()
    await page.screenshot({ path: info.outputPath('filter.png'), clip: bounds! })
    const field = page.locator('.thread-composer-shell:visible textarea:visible')
    await field.focus()
    await field.pressSequentially('Orla do Atalaia')
    await field.press('Backspace')
    await expect(field).toHaveValue('Orla do Atalai')
    console.log('[W9]', JSON.stringify({ loaded, timings }))
  } finally { await app.close() }
})
