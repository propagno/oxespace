import { test, expect, type Page } from '@playwright/test'
import { CHANNEL_IPC, type Channel } from '../../shared/types/channel'
import { launchApp, openDemoWorkspace, resizeWindow } from '../helpers/launch'
import { connectFromContainer } from '../helpers/oxepod'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from '../helpers/thread-fixtures'

async function viewport(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  return async (width: number, height = 760) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  }
}

async function capture(page: Page, name: string) {
  await page.mouse.move(0, 0)
  const path = test.info().outputPath(name + '.png')
  await page.screenshot({ path })
  await test.info().attach(name, { path, contentType: 'image/png' })
}

for (const [locale, appearance, name] of [['pt-BR', 'dark', 'Nova conexão'], ['en', 'light', 'New connection']] as const) {
  test('connection form and settings reflow with keyboard access in ' + locale, async () => {
    test.setTimeout(120_000)
    const { app, page, workspaceRoot } = await launchApp({ appearance, locale, realClock: true })
    try {
      await resizeWindow(app, 1280, 800)
      await openDemoWorkspace(page, workspaceRoot)
      const size = await viewport(page)
      await page.getByRole('tab', { name: 'Query', exact: true }).click()
      await page.getByRole('button', { name, exact: true }).first().click()
      const dialog = page.getByRole('dialog', { name })
      await expect(dialog).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      for (const [width, height] of [[768, 720], [320, 680], [640, 360]]) {
        await size(width, height)
        await capture(page, 'form-' + locale + '-' + width)
        const overflow = await dialog.evaluate(el => [...el.querySelectorAll('[data-dialog-body], [data-dialog-footer], .oq-form, .oq-safety, .oq-dialog-form')]
          .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => [node.className, node.scrollWidth, node.clientWidth]))
        expect.soft(overflow, name + ' at ' + width).toEqual([])
        await expect.soft(dialog.locator('[data-dialog-primary]')).toBeInViewport({ ratio: 1, timeout: 1500 })
      }
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await size(320, 680)
      await page.keyboard.press('Control+,')
      const settings = page.locator('.settings-center')
      await expect(settings).toBeVisible()
      const category = settings.locator('.settings-compact-category select')
      // A compact entry identifies both its section and its landing page.
      await category.selectOption('app-data-privacy')
      await expect(category).toHaveValue('app-data-privacy')
      const rows = settings.locator('[data-ui="setting-row"]:visible')
      await expect(rows.first()).toBeVisible()
      await capture(page, 'settings-' + locale)
      expect(await rows.evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth + 1).length)).toBe(0)
      await page.keyboard.press('Escape')
      await expect(settings).toBeHidden()
    } finally { await app.close() }
  })
}

test('pane menu keyboard navigation stays reachable at 320px', async () => {
  test.setTimeout(120_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'dark', locale: 'pt-BR', realClock: true })
  try {
    await resizeWindow(app, 1280, 800)
    await openDemoWorkspace(page, workspaceRoot)
    const size = await viewport(page)
    await size(320, 680)
    const more = page.getByRole('button', { name: 'Mais ações do painel', exact: true }).first()
    await more.focus()
    await page.keyboard.press('ArrowDown')
    const menu = page.getByTestId('pane-actions-menu')
    await expect(menu).toBeInViewport({ ratio: 0.99 })
    await page.keyboard.press('End')
    await expect(menu.locator(':scope > [role^="menuitem"]:enabled').last()).toBeFocused()
    await page.keyboard.press('Home')
    await expect(menu.locator(':scope > [role^="menuitem"]:enabled').first()).toBeFocused()
    const group = menu.locator('[aria-haspopup="menu"]').first()
    await group.focus()
    await page.keyboard.press('ArrowRight')
    await expect(menu.getByRole('menu').locator('[role^="menuitem"]:enabled').first()).toBeFocused()
    await capture(page, 'menu-code-320')
    await page.keyboard.press('Escape')
    await expect(group).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(more).toBeFocused()
  } finally { await app.close() }
})

test('channel setup defaults to ask and keeps the conversation reachable', async () => {
  test.setTimeout(120_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'dark', locale: 'pt-BR', realClock: true })
  try {
    // The default visual harness answers channel:state with null. Install a per-app fixture before the host mounts.
    await app.evaluate(({ ipcMain }, channels) => {
      const records: Channel[] = []
      for (const key of [channels.state, channels.listAll, channels.create, channels.read]) ipcMain.removeHandler(key)
      ipcMain.handle(channels.state, () => ({ enabled: true }))
      ipcMain.handle(channels.listAll, () => records)
      ipcMain.handle(channels.create, (_event, input) => {
        const channel = { ...input, id: 'review', purpose: '', members: [], leadMemberId: null, createdAt: 1 }
        records.push(channel)
        return channel
      })
      ipcMain.handle(channels.read, () => ({ channel: records[0], tasks: [], events: [] }))
    }, CHANNEL_IPC)
    await page.reload()
    await resizeWindow(app, 1280, 800)
    await openDemoWorkspace(page, workspaceRoot)
    const size = await viewport(page)
    await size(320, 680)
    await page.evaluate(() => { window.dispatchEvent(new CustomEvent('oxe:open-channels', { detail: { focusCreate: true } })) })
    const channels = page.getByTestId('channels-dialog')
    const form = channels.locator('form')
    await form.locator('input').first().fill('design-review')
    await capture(page, 'channel-setup-320')
    await expect(form.locator('select')).toHaveValue('ask')
    await form.locator('button[type="submit"]').click()
    await expect(channels.getByTestId('channel-panel')).toBeVisible()
    for (const width of [320, 768, 1280]) {
      await size(width)
      await capture(page, 'channel-active-' + width)
      expect(await channels.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    }
  } finally { await app.close() }
})

test('the design system remains navigable at 320px and after a density change', async () => {
  test.setTimeout(120_000)
  const { app, page } = await launchApp({ appearance: 'light', realClock: true })
  try {
    await resizeWindow(app, 1280, 900)
    const size = await viewport(page)
    await page.keyboard.press('Control+Shift+P')
    await expect(page.locator('[cmdk-root]')).toBeVisible()
    await page.keyboard.insertText('Design System')
    await page.locator('[cmdk-item]', { hasText: 'View: Open the design system viewer' }).click()
    const viewer = page.getByRole('dialog', { name: 'Design system' })
    await expect(viewer).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    const picker = viewer.getByRole('combobox', { name: 'Design system section', exact: true })
    const main = viewer.locator('main')
    for (const width of [1280, 768, 390, 320]) {
      await size(width)
      await capture(page, 'components-' + width)
      await expect.soft.poll(() => main.evaluate(el => el.scrollWidth - el.clientWidth), { timeout: 1500, message: 'Components at ' + width }).toBeLessThanOrEqual(1)
    }
    await viewer.getByRole('radio', { name: 'Comfortable', exact: true }).first().click()
    const sections = await picker.locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value))
    expect(sections.length).toBeGreaterThanOrEqual(8)
    for (const value of sections) {
      await picker.selectOption(value)
      await expect(picker).toHaveValue(value)
      await capture(page, 'gallery-' + value)
      await expect.soft.poll(() => main.evaluate(el => el.scrollWidth - el.clientWidth), { timeout: 1500, message: value }).toBeLessThanOrEqual(1)
      await expect(viewer.getByRole('button', { name: 'Close design system' })).toBeInViewport({ ratio: 1 })
    }
    await viewer.getByRole('button', { name: 'Close design system' }).click()
    await expect(viewer).toBeHidden()
  } finally { await app.close() }
})

test('the conversation header returns keyboard focus after cancelling rename', async () => {
  test.setTimeout(120_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'dark', realClock: true })
  try {
    await resizeWindow(app, 1280, 800)
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await openThreadWithState(app, page, workspaceRoot, 'conversation')
    const size = await viewport(page)
    const rename = page.locator('button.thread-heading-edit-hint')
    await expect(rename).toHaveAccessibleName(/.+/)
    for (const width of [1280, 390, 320]) {
      await size(width)
      await rename.focus()
      await expect(rename).toBeInViewport({ ratio: 1 })
      await capture(page, 'rename-' + width)
      await page.keyboard.press('Enter')
      await expect(page.locator('.thread-heading-rename-input')).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(rename).toBeFocused()
    }
  } finally { await app.close() }
})

test('connection tabs stay reachable by keyboard when the toolbar narrows', async () => {
  test.setTimeout(120_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'dark', realClock: true })
  try {
    await resizeWindow(app, 1280, 800)
    await openDemoWorkspace(page, workspaceRoot)
    await connectFromContainer(page, 'pg-dev')
    await connectFromContainer(page, 'mongo-dev')
    const size = await viewport(page)
    const tabs = page.locator('.oq-tabs')
    const active = tabs.locator('[role="tab"][aria-selected="true"]')
    await active.focus()
    for (const width of [1280, 768, 390, 320]) {
      await size(width)
      await expect(tabs.locator('[role="tab"][tabindex="0"]')).toHaveCount(1)
      await page.keyboard.press('Home')
      await expect(active).toHaveText('pg-dev')
      await expect(active).toBeFocused()
      const workbench = page.locator('.oq-panel:visible .oq-workbench')
      await expect(workbench).toBeVisible()
      if (width <= 390) {
        await expect.poll(() => workbench.evaluate(el => el.clientWidth - el.querySelector('.oq-workbench-main')!.clientWidth)).toBeLessThanOrEqual(1)
      }
      await capture(page, 'query-' + width)
      await page.keyboard.press('End')
      await expect(active).toHaveText('mongo-dev')
      await expect(active).toBeFocused()
    }
  } finally { await app.close() }
})
