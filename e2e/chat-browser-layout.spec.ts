import { writeFileSync } from 'node:fs'
import { expect, test, type Locator } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace, resizeWindow } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

async function checkSearchAlignment(search: Locator) {
  const field = (await search.boundingBox())!
  const center = field.y + field.height / 2
  for (const part of [search.locator('svg').first(), search.getByRole('searchbox')]) {
    const box = (await part.boundingBox())!
    expect(box.y + box.height / 2).toBeCloseTo(center, 0)
  }
  return { top: field.y, center }
}

for (const appearance of ['dark', 'light'] as const) {
  test('Browser preserves its own width and keyboard controls ' + appearance, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(90000)
    const { app, page, workspaceRoot } = await launchApp({ appearance, locale: appearance === 'dark' ? 'pt-BR' : 'en-US' })
    try {
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      await layoutAtWidth(app, page, 1500, 850)
      await page.locator('.thread-header-panel').and(page.getByRole('button', { name: /Browser|Preview|Navegador|Prévia/i })).first().click()
      const panel = page.locator('.thread-review-host[data-panel=preview]:visible')
      await expect(panel.locator('.web-preview-address-input')).toBeVisible()
      const width = () => panel.evaluate(element => Math.round(element.getBoundingClientRect().width))
      await expect.poll(width).toBeGreaterThan(600)
      const initial = await width()
      const splitter = page.locator('[role=separator]:has(+ .thread-review-host[data-panel=preview])')
      await splitter.press('ArrowRight')
      await expect.poll(width).toBeLessThan(initial)
      const chosen = await width()
      const maximize = panel.locator('.thread-aux-actions button[aria-pressed]')
      await maximize.press('Enter')
      await expect.poll(width).toBeGreaterThan(initial)
      await maximize.press('Enter')
      await expect.poll(width).toBe(chosen)
      await page.screenshot({ path: info.outputPath(appearance + '-browser-wide.png') })
      await layoutAtWidth(app, page, 940, 850)
      await expect.poll(width).toBeLessThan(chosen)
      await expect(panel.locator('.web-preview-address-input')).toBeVisible()
      await expect.poll(() => panel.evaluate(node => Math.round(node.getBoundingClientRect().right) <= innerWidth)).toBe(true)
      await page.screenshot({ animations: 'disabled', path: info.outputPath(appearance + '-browser-small.png') })
      // The panel can fit while controls at its trailing edge are still clipped.
      const controls = panel.locator('.thread-aux-actions button:visible, .agent-browser-footer button:visible, summary:visible')
      await expect(controls.first()).toBeVisible()
      await expect.poll(() => controls.evaluateAll(nodes => nodes.filter(node => {
        const rect = node.getBoundingClientRect()
        return rect.left < -1 || rect.right > window.innerWidth + 1
      }).length)).toBe(0)
      // Electron zooms when the CSS viewport is below the window minimum.
      const image = await app.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(info.outputPath(appearance + '-browser-window.png'), Buffer.from(image, 'base64'))
      await layoutAtWidth(app, page, 1500, 850)
      await expect.poll(width).toBe(chosen)
    } finally { await app.close() }
  })

  for (const legacy of [false, true]) test('Chat navigation and composer ' + appearance + (legacy ? ' with Agent disabled' : ''), async ({browserName}, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(90000)
    const {app, page, workspaceRoot} = await launchApp({appearance, locale: appearance === 'dark' ? 'pt-BR' : 'en-US'})
    try {
      if (legacy) {
        await page.evaluate(() => localStorage.setItem('oxe.agent-mode', 'off'))
        await page.reload()
      }
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      for (const width of [1400, 940]) {
        await resizeWindow(app, width, 850)
        // Keep native zoom for the minimum target-size checks. Xvfb can clamp the requested width.
        await expect.poll(async () => {
          const viewport = await app.evaluate(({ BrowserWindow }) => {
            const win = BrowserWindow.getAllWindows()[0]
            return win.getContentBounds().width / win.webContents.getZoomFactor()
          })
          return Math.abs(await page.evaluate(() => window.innerWidth) - viewport)
        }).toBeLessThanOrEqual(1)
        const nav = page.locator('.thread-navigation:visible')
        const shell = page.locator('.thread-composer-shell:visible')
        await expect(shell).toBeVisible()
        await expect(nav.locator('.agent-provider-icon').first()).toBeVisible()
        await expect(shell.locator('textarea:visible')).toHaveCSS('font-size', '15px')
        const fold = page.locator('.thread-turn-fold:visible').first()
        await expect(fold).toBeVisible()
        // A native resize can land between two separate boundingBox calls.
        const { composer, turn } = await shell.or(fold).evaluateAll(nodes => {
          const rect = (selector: string) => {
            const matches = nodes.filter(node => node.matches(selector))
            if (matches.length !== 1) throw Error(`Expected one visible ${selector}`)
            const { x, width } = matches[0].getBoundingClientRect()
            return { x, width }
          }
          return { composer: rect('.thread-composer-shell'), turn: rect('.thread-turn-fold') }
        })
        expect(turn.x).toBeCloseTo(composer.x, 0)
        expect(turn.width).toBeCloseTo(composer.width, 0)
        await page.screenshot({path: info.outputPath(appearance + width + '.png')})
        const filters = nav.locator('.sidebar-state-filter [role=radio]')
        const divider = nav.locator(':scope > [role=separator]')
        if (width === 940) {
          await divider.press('Home')
          await expect(divider).toHaveAttribute('aria-valuenow', (await divider.getAttribute('aria-valuemin'))!)
        }
        await page.mouse.move(500, 400)
        await page.evaluate(async () => { await document.fonts.ready })
        const bounds = (await nav.boundingBox())!
        await page.screenshot({ path: info.outputPath(appearance + '-sidebar-' + width + '.png'), clip: { ...bounds, height: 310 } })
        const header = nav.locator('[data-ui=sidebar-header]')
        const create = header.locator('[data-sidebar-action="new-conversation"]')
        await expect(create).toBeEnabled()
        await expect(create).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
        const tabs = header.getByRole('radio')
        const search = nav.locator('[data-ui=sidebar-filter]')
        const { top, center } = await checkSearchAlignment(search)
        if (legacy) {
          await expect(tabs).toHaveCount(2)
          const active = tabs.first()
          const tab = (await active.boundingBox())!
          const inset = await active.evaluate(button => {
            const indicator = getComputedStyle(button, '::after')
            return { start: parseFloat(indicator.left), end: parseFloat(indicator.right) }
          })
          const label = (await active.locator(':scope > svg:visible, :scope > span').first().boundingBox())!
          expect(top - tab.y - tab.height).toBeGreaterThanOrEqual(8)
          expect(tab.x + inset.start).toBeCloseTo(label.x, 0)
          expect(tab.x + tab.width - inset.end).toBeCloseTo(label.x + label.width, 0)
          const spaces = await tabs.evaluateAll(items => items.map(item => item.clientWidth - item.scrollWidth))
          expect(spaces.every(space => space >= 0)).toBe(true)
        } else {
          await expect(tabs).toHaveCount(0)
          await expect(header.getByText(/^(Conversations|Conversas)$/)).toBeVisible()
          await expect(page.locator('[data-app-mode="agent"]:visible')).toHaveCount(1)
        }
        const toggle = nav.getByRole('button', { name: /^(Filter by state|Filtrar por estado)$/ })
        const filterIcon = (await toggle.locator('svg').boundingBox())!
        expect(filterIcon.y + filterIcon.height / 2).toBeCloseTo(center, 0)
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        await expect(filters).toHaveCount(0)
        await toggle.click()
        await expect(filters).toHaveCount(3)
        await expect(filters.nth(1).locator('.sidebar-state-count')).toHaveClass(/sr-only/)
        const rows = await filters.evaluateAll(buttons => buttons.map(button => {
          const box = button.getBoundingClientRect()
          return { top: box.top, height: box.height, overflow: button.scrollWidth > button.clientWidth }
        }))
        expect(new Set(rows.map(row => row.top)).size).toBe(1)
        for (const row of rows) {
          expect(row.height).toBeGreaterThanOrEqual(24)
          expect(row.overflow).toBe(false)
        }
        await expect(filters.nth(1)).toHaveAccessibleName(/^(Needs you|Precisa de você) 0$/)
        await filters.first().focus()
        await page.keyboard.press('ArrowRight')
        await expect(filters.nth(1)).toHaveAttribute('aria-checked','true')
        await expect(filters.nth(1)).toBeFocused()
        await page.keyboard.press('ArrowLeft')
        await expect(filters.first()).toHaveAttribute('aria-checked','true')
        await expect(filters.first()).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(toggle).toBeFocused()
        await expect(filters).toHaveCount(0)
        await page.keyboard.press('/')
        await expect(nav.getByRole('searchbox')).toBeFocused()
        await expect(filters).toHaveCount(3)
        await page.keyboard.press('Escape')
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        if (legacy) {
          await tabs.last().click()
          await expect(tabs.last()).toHaveAttribute('aria-checked', 'true')
          await checkSearchAlignment(search)
          await tabs.first().click()
          await expect(tabs.first()).toHaveAttribute('aria-checked', 'true')
        }
        const recent = nav.getByTestId('resume-recent')
        await recent.press('Enter')
        const recentMenu = page.getByRole('menu').filter({ hasText: 'Try another approach' })
        await expect(recentMenu).toBeVisible()
        await expect(recentMenu).not.toContainText('Authentication flow')
        await page.screenshot({ animations: 'disabled', path: info.outputPath(appearance + '-recent-' + width + '.png') })
        await page.keyboard.press('Escape')
        await expect(recent).toBeFocused()
        const effort = shell.locator('.thread-model-group .is-effort')
        await effort.press('Enter')
        await expect(page.getByTestId('unified-effort-footer')).toBeVisible()
        await page.screenshot({ animations: 'disabled', path: info.outputPath(appearance + '-model-' + width + '.png') })
        await page.keyboard.press('Escape')
        await expect(effort).toBeFocused()
      }

      // The shared fixture normally returns the parent snapshot for every ID.
      // Supply the actual second session before testing the switch and draft isolation.
      const sessions = await page.evaluate(async () => ({
        current: await window.oxe.thread!.read('e2e-thread'),
        child: (await window.oxe.thread!.list()).find(item => item.id === 'e2e-thread-chat')
      }))
      expect(sessions.child).toBeDefined()
      await app.evaluate(({ ipcMain }, { current, child }) => {
        ipcMain.removeHandler('thread:read')
        ipcMain.handle('thread:read', (_event, id: string) => {
          if (id === child?.id) return { thread: child, events: [] }
          if (id === current.thread.id) return current
          throw new Error('Unexpected session in recent menu')
        })
      }, sessions)
      const recordedSends = () => app.evaluate(() => [...((globalThis as Record<string, unknown>).e2eThreadSends as string[])])
      const sentBefore = await recordedSends()
      const editor = page.locator('textarea[data-thread-composer]:visible')
      await editor.fill('Local draft for authentication')
      const resume = async (name: string) => {
        await page.getByTestId('resume-recent').press('Enter')
        await page.getByRole('menuitem').filter({ hasText: name }).press('Enter')
        await expect(page.locator('.thread-heading:visible')).toContainText(name)
      }
      await resume('Try another approach')
      await expect(editor).toHaveValue('')
      await editor.fill('Local draft for the second chat')
      await resume('Authentication flow')
      await expect(editor).toHaveValue('Local draft for authentication')
      await resume('Try another approach')
      await expect(editor).toHaveValue('Local draft for the second chat')
      expect(await recordedSends()).toEqual(sentBefore)
    } finally { await app.close() }
  })
}
