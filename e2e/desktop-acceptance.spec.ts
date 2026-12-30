import { writeFileSync } from 'node:fs'
import { expect, test, type ElectronApplication } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { connectFromContainer } from './helpers/oxepod'
import { modeButton } from './helpers/modes'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

// A zoomed Electron window can be larger than Playwright's default screenshot clip.
async function captureWindow(app: ElectronApplication, path: string): Promise<void> {
  const image = await app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
  writeFileSync(path, Buffer.from(image, 'base64'))
}

for (const variant of [
  { appearance: 'dark', locale: 'en-US', density: 'compact' },
  { appearance: 'light', locale: 'pt-BR', density: 'comfortable' }
] as const) test('Desktop acceptance · repeated editing and wide evidence ' + variant.locale, async ({ browserName }, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(100_000)
  const { app, page, workspaceRoot } = await launchApp(variant)
  try {
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await layoutAtWidth(app, page, 1280, 800)
    await openThreadWithState(app, page, workspaceRoot, 'conversation')
    const field = page.locator('.thread-composer-shell:visible textarea:visible')
    await expect(page.locator('.thread-timeline')).toContainText('HttpOnly')
    await page.evaluate(async () => { await document.fonts.ready })
    const modeBoxes = await page.locator('button[data-app-mode]:visible').evaluateAll(nodes => nodes.map(node => {
      const box = node.getBoundingClientRect()
      return { mode: node.getAttribute('data-app-mode'), y: box.y + box.height / 2, clipped: node.scrollWidth > node.clientWidth + 1 }
    }))
    expect(modeBoxes.map(item => item.mode)).toEqual(expect.arrayContaining(['code', 'thread', 'data']))
    expect(modeBoxes.every(item => !item.clipped && Math.abs(item.y - modeBoxes[0].y) <= 1)).toBe(true)
    const timing: number[] = []
    const memory = async () => app.evaluate(({ app, BrowserWindow }) => {
      const pid = BrowserWindow.getAllWindows()[0].webContents.getOSProcessId()
      return app.getAppMetrics().find(metric => metric.pid === pid)?.memory.workingSetSize
    })
    await field.fill('Draft')
    for (let round = 0; round < 25; round++) {
      const start = performance.now()
      await field.press('x')
      await field.press('Backspace')
      await expect(field).toHaveValue('Draft')
      if (round >= 5) timing.push(performance.now() - start)
    }
    const samples = timing.slice().sort((a, b) => a - b)
    const metrics = { modeBoxes, timing, median: (samples[9] + samples[10]) / 2, p95: samples[18], rendererKiB: await memory() }
    writeFileSync(info.outputPath('metrics.json'), JSON.stringify(metrics))
    console.log('[desktop]', JSON.stringify({ median: metrics.median, p95: metrics.p95, rendererKiB: metrics.rendererKiB }))
    const path = 'src/' + 'nested/'.repeat(48) + 'long-name.ts'
    const table = '| file | change |\n| --- | --- |\n| ' + path + ' | ' + 'abcdef'.repeat(60) + ' |'
    await app.evaluate((_ctx, text) => {
      ;(globalThis as unknown as { applyThreadState: (payload: unknown) => void }).applyThreadState({
        title: 'Mandacaru '.repeat(12), status: 'idle',
        events: [{ type: 'message', role: 'user', id: 'long', text: 'Check the change' },
          { type: 'message', role: 'assistant', id: 'answer', text }, { type: 'completed', status: 'completed' }]
      })
    }, table + '\n\n```ts\nconst path = "' + path + '"\n```')
    await expect(page.locator('.thread-timeline table').first()).toBeVisible()
    for (const width of [1440, 960, 800]) {
      await layoutAtWidth(app, page, width, width === 800 ? 600 : 800)
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      const timeline = page.locator('.thread-timeline:visible')
      await expect.poll(() => timeline.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
      await expect(field).toHaveValue('Draft')
      await expect(field).toBeInViewport()
      await expect(timeline.getByRole('button', { name: /copy code|copiar código/i }).first()).toBeInViewport()
      await captureWindow(app, info.outputPath('wide-' + width + '.png'))
    }
    const copy = page.locator('.thread-timeline').getByRole('button', { name: /copy code|copiar código/i }).first()
    await copy.focus()
    await expect(copy).toBeFocused()
    const snippet = page.locator('.thread-timeline pre code').first()
    const selection = await snippet.evaluate(node => {
      const range = document.createRange()
      range.selectNodeContents(node)
      const selected = getSelection()!
      selected.removeAllRanges()
      selected.addRange(range)
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: async (value: string) => { document.body.dataset.copied = value }
      } })
      return selected.toString()
    })
    expect(selection).toContain(path)
    await copy.press('Enter')
    await expect(page.locator('body')).toHaveAttribute('data-copied', selection.trimEnd())
  } finally { await app.close() }
})

test('Desktop acceptance · first message protects image limits and IME', async ({ browserName }, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(90_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'light', locale: 'en-US' })
  try {
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await app.evaluate(({ ipcMain }) => {
      const fixture = globalThis as Record<string, unknown>
      fixture.accessReadable = false
      ipcMain.removeHandler('thread:new-conversation-access')
      ipcMain.handle('thread:new-conversation-access', () => fixture.accessReadable ? 'read-only' : undefined)
    })
    await modeButton(page, 'thread').press('Enter')
    await page.getByRole('button', { name: 'New conversation in repo' }).press('Enter')
    const access = page.locator('button[data-access="unreadable"]')
    await expect(access).toHaveText('Access unavailable')
    await app.evaluate(() => { (globalThis as Record<string, unknown>).accessReadable = true })
    await access.press('Enter')
    await page.getByRole('menuitem', { name: 'Try again' }).press('Enter')
    await expect(page.locator('button[data-access="read-only"]')).toBeVisible()
    const form = page.locator('[data-testid="new-conversation"] [data-ui="composer"]')
    const input = form.locator('input[type="file"]')
    const attached = form.locator('li')
    const field = form.locator('textarea')
    await field.fill('Rascunho São Cristóvão')
    await expect(attached).toHaveCount(0)
    const image = (name: string) => ({ name, mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') })
    await input.setInputFiles(image('first.png'))
    await expect(attached).toHaveCount(1)
    await input.setInputFiles({ name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from('abc') })
    await expect(form).toContainText('invalid.txt is not a supported image')
    await expect(attached).toHaveCount(1)
    for (const delta of [1, 0]) {
      await input.evaluate((element, size) => {
        const data = new DataTransfer()
        data.items.add(new File([new Uint8Array(size)], 'limit.png', { type: 'image/png' }))
        ;(element as HTMLInputElement).files = data.files
        element.dispatchEvent(new Event('change', { bubbles: true }))
      }, 10 * 1024 * 1024 + delta)
      if (delta) await expect(form).toContainText('limit.png must be a nonempty image')
      await expect(attached).toHaveCount(delta ? 1 : 2)
    }
    await attached.last().getByRole('button').press('Enter')
    await input.setInputFiles(Array.from({ length: 7 }, (_, i) => image('extra-' + i + '.png')))
    await expect(attached).toHaveCount(8)
    await input.setInputFiles(image('ninth.png'))
    await expect(form).toContainText('Attach up to 8 images')
    await expect(attached).toHaveCount(8)
    await expect(field).toHaveValue('Rascunho São Cristóvão')
    await page.screenshot({ path: info.outputPath('images.png') })
    await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    await expect(field).toHaveValue('Rascunho São Cristóvão')
    const sends = () => app.evaluate(() => (globalThis as Record<string, unknown>).e2eThreadSends)
    expect(await sends()).toEqual([])
    await form.evaluate(node => {
      for (let i = 0; i < 2; i++) node.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
    })
    await expect.poll(sends, { timeout: 12000 }).toEqual(['Rascunho São Cristóvão'])
    await expect(page.locator('.thread-timeline')).toBeVisible()
    await expect.poll(sends).toEqual(['Rascunho São Cristóvão'])
  } finally { await app.close() }
})

test('Desktop acceptance · dock persistence, drag order and focus', async ({ browserName }, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(90_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'light', locale: 'en-US' })
  try {
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await layoutAtWidth(app, page, 1550, 890)
    await openThreadWithState(app, page, workspaceRoot, 'workbench')
    const launcher = page.locator('.thread-header-panel').and(page.getByRole('button', { name: /Browser|Preview/i })).first()
    const panel = page.locator('.thread-review-host:visible')
    const address = panel.locator('.web-preview-address-input')
    const menu = async (name: string) => {
      await panel.locator('.thread-review-menu button').first().press('Enter')
      await page.getByRole('menuitem', { name, exact: true }).press('Enter')
    }
    await launcher.press('Enter')
    await expect(address).toBeEnabled()
    const initial = await address.inputValue()
    const longURL = 'https://example.invalid/' + 'a'.repeat(2048)
    await address.fill(longURL)
    await expect(address).toHaveValue(longURL)
    await address.press('Escape')
    await expect(address).toHaveValue(initial)
    await expect(address).toBeFocused()
    const tabs = panel.locator('.thread-aux-tab')
    const labels = () => tabs.evaluateAll(elements => elements.map(el => el.getAttribute('data-panel')))
    const before = await labels()
    await panel.locator('[role="tab"][data-panel="preview"]').dragTo(tabs.first())
    await expect.poll(labels).toEqual(['preview', ...before.filter(id => id !== 'preview')])
    await menu('Dock on the left')
    await menu('Use this width for new chats in this project')
    const key = 'oxe.tools.v1.' + JSON.stringify(['local', 'e2e-project'])
    const saved = await page.evaluate(id => JSON.parse(localStorage.getItem(id) || '{}'), key)
    expect(saved.order[0]).toBe('preview')
    expect(saved.left).toBe(true)
    expect(saved.browserRatio).toBeGreaterThan(0)
    expect(saved.browserRatio).toBeLessThan(1)
    expect(Object.keys(saved).sort()).toEqual(['browserRatio', 'left', 'order', 'version'])
    const width = await panel.evaluate(el => el.clientWidth)
    await panel.getByRole('button', { name: 'Close workbench panel' }).press('Enter')
    await expect(panel).toHaveCount(0)
    await expect(launcher).toBeFocused()
    await launcher.click()
    await expect(panel).toHaveAttribute('data-dock', 'left')
    await expect.poll(() => panel.evaluate(el => el.clientWidth)).toBe(width)
    await expect(tabs.first()).toHaveAttribute('data-panel', 'preview')
    await page.screenshot({ path: info.outputPath('restored.png') })
    await menu('Reset project panel layout')
    await expect.poll(labels).toEqual(before)
    expect(await page.evaluate(id => localStorage.getItem(id), key)).toBeNull()
  } finally { await app.close() }
})

test('Desktop acceptance · model without efforts and a pending turn', async ({ browserName }, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(80_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'dark', locale: 'en-US' })
  try {
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('thread:models')
      ipcMain.handle('thread:models', () => ({ defaultModel: 'fast', models: [
        { id: 'fast', label: 'Fast', description: 'Fast model', efforts: [] },
        { id: 'deep', label: 'Deep', description: 'Deep model', efforts: ['low', 'high'], defaultEffort: 'high' }
      ] }))
    })
    await layoutAtWidth(app, page, 1440, 900)
    await openThreadWithState(app, page, workspaceRoot, 'conversation')
    const model = page.locator('.thread-model-group .is-model')
    const effort = page.locator('.thread-model-group .is-effort')
    await expect(model).toContainText(/fast/i)
    await expect(effort).toHaveCount(0)
    await model.press('Enter')
    await expect(page.getByTestId('unified-effort-footer')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(model).toBeFocused()
    await app.evaluate(() => {
      ;(globalThis as unknown as { applyThreadState: (s: unknown) => void }).applyThreadState({
        title: 'Plan', status: 'running', events: [{ type: 'message', id: 'u', role: 'user', text: 'Review' }],
        extra: { model: 'fast', pendingConfiguration: { model: 'deep', reasoningEffort: 'high' } }
      })
    })
    await expect(model).toContainText(/deep/i)
    await expect(effort).toContainText(/high/i)
    await expect(page.locator('.thread-config-pending')).toBeVisible()
    await page.screenshot({ path: info.outputPath('next-turn.png') })
  } finally { await app.close() }
})

test('Desktop acceptance · Query grid keeps scrolling within the result at narrow widths', async ({ browserName }, info) => {
  expect(browserName).toBe('chromium')
  test.setTimeout(120_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'light', locale: 'en-US' })
  try {
    await openDemoWorkspace(page, workspaceRoot)
    await page.getByRole('tab', { name: 'Query', exact: true }).click()
    await connectFromContainer(page, 'pg-dev')
    await page.locator('.oq-editor .monaco-editor').click()
    await expect(page.locator('.oq-editor .monaco-editor.focused')).toBeVisible()
    await page.keyboard.press('Control+A')
    await page.keyboard.insertText('SELECT n, label FROM big')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Control+Enter')
    const more = page.getByRole('button', { name: 'Load 500 more' })
    await more.click()
    await expect(page.getByText('1,000 rows · more available')).toBeVisible()
    await more.click()
    const grid = page.locator('.oq-grid:visible')
    await expect(grid).toHaveAttribute('aria-rowcount', '1201')
    for (const width of [960, 880, 800]) {
      await layoutAtWidth(app, page, width, 700)
      await expect(page.getByRole('tab', { name: 'pg-dev' })).toBeVisible()
      await grid.evaluate(el => { el.scrollTop = 0 })
      await expect(grid.getByText('row 1', { exact: true })).toBeInViewport()
      await grid.evaluate(el => { el.scrollTop = el.scrollHeight })
      const end = grid.getByText('row 1200', { exact: true })
      await end.waitFor({ state: 'attached' })
      await captureWindow(app, info.outputPath('query-' + width + '.png'))
      await expect(end).toBeInViewport({ ratio: 0.95 })
      expect(await grid.evaluate(el => el.scrollTop > 0 && window.scrollY === 0 && document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
  } finally { await app.close() }
})
