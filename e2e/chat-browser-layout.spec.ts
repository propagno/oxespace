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
      await layoutAtWidth(app, page, 1500, 850)
      await expect.poll(width).toBe(chosen)
    } finally { await app.close() }
  })

  test('Chat navigation and composer ' + appearance, async ({browserName}, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(90000)
    const {app, page, workspaceRoot} = await launchApp({appearance, locale: appearance === 'dark' ? 'pt-BR' : 'en-US'})
    try {
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      for (const width of [1400, 940]) {
        await resizeWindow(app, width, 850)
        const nav = page.locator('.thread-navigation:visible')
        const shell = page.locator('.thread-composer-shell:visible')
        await expect(shell).toBeVisible()
        await expect(nav.locator('.agent-provider-icon').first()).toBeVisible()
        const composer = await shell.boundingBox()
        const turn = await page.locator('.thread-turn-fold:visible').first().boundingBox()
        expect(turn?.x).toBeCloseTo(composer!.x,0)
        expect(turn?.width).toBeCloseTo(composer!.width,0)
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
        const tabs = header.getByRole('radio')
        await expect(tabs).toHaveCount(2)
        const active = tabs.first()
        const tab = (await active.boundingBox())!
        const search = nav.locator('[data-ui=sidebar-filter]')
        const { top, center } = await checkSearchAlignment(search)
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
        await tabs.last().click()
        await expect(tabs.last()).toHaveAttribute('aria-checked', 'true')
        await checkSearchAlignment(search)
        await tabs.first().click()
        await expect(tabs.first()).toHaveAttribute('aria-checked', 'true')
      }
    } finally { await app.close() }
  })
}
