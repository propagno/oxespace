import { expect, test } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { openSettings } from './helpers/settings'

for (const locale of ['pt-BR', 'en-US'] as const) {
  test('Settings pages retain keyboard context · ' + locale, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(160000)
    const pt = locale === 'pt-BR'
    const { app, page, workspaceRoot } = await launchApp({ appearance: pt ? 'dark' : 'light', density: pt ? 'compact' : 'comfortable', locale })
    try {
      await layoutAtWidth(app, page, pt ? 1320 : 980, 810)
      await openDemoWorkspace(page, workspaceRoot)
      await openSettings(page)
      const settings = page.locator('.settings-center')
      const nav = settings.locator('.settings-center-nav nav button')
      const body = settings.locator('.settings-center-content')
      const tabs = body.locator('.settings-section-tab')
      const trail = settings.locator('.settings-location strong')
      await expect(nav.first()).toBeVisible()
      const n = await nav.count()
      let visited = 0
      let checkedScroll = false
      let checkedTerminalHints = false
      for (let i = 0; i < n; i++) {
        const section = nav.nth(i)
        await section.click()
        await expect(section).toHaveAttribute('aria-current', 'page')
        await expect(trail).toHaveText(/\S/)
        await expect(body.locator('section, h1, h2').first()).toBeVisible()
        const count = await tabs.count()
        if (count > 1) {
          await tabs.first().press('End')
          await expect(tabs.last()).toBeFocused()
          // Compare with a real -2px reference at the same Chromium zoom and device scale.
          const inset = await page.evaluate(() => {
            const probe = document.createElement('span')
            probe.style.outline = '2px solid'
            probe.style.outlineOffset = '-2px'
            document.body.append(probe)
            try { return getComputedStyle(probe).outlineOffset } finally { probe.remove() }
          })
          expect(parseFloat(inset)).toBeLessThan(0)
          await expect(tabs.last()).toHaveCSS('outline-offset', inset)
          await expect(body.locator('.settings-section-tab[tabindex="0"]')).toHaveCount(1)
          await tabs.last().press('ArrowRight')
          await expect(tabs.first()).toBeFocused()
        }
        for (let j = 0; j < Math.max(1, count); j++) {
          if (count) {
            await tabs.nth(j).press('Enter')
            await expect(tabs.nth(j)).toHaveAttribute('aria-selected', 'true')
            await expect(trail).toHaveText((await tabs.nth(j).innerText()).trim(), { useInnerText: true })
          }
          await expect(body.locator('section, h1, h2').first()).toBeVisible()
          expect(await settings.locator('.settings-location span').textContent()).not.toBe(await trail.textContent())
          await page.evaluate(async () => { await document.fonts.ready })
          if (await body.locator('#terminal-font-size').isVisible()) {
            const titles = body.locator('.settings-toggle-row > .settings-title-row:visible')
            expect(await titles.count()).toBeGreaterThanOrEqual(2)
            for (const title of await titles.all()) {
              expect(await title.evaluate(row => {
                const label = row.querySelector('strong')!.getBoundingClientRect()
                const help = row.querySelector('[data-ui="info-hint"]')!.getBoundingClientRect()
                return help.left >= label.right && Math.abs((help.top + help.bottom) - (label.top + label.bottom)) < 3
              })).toBe(true)
            }
            checkedTerminalHints = true
            await titles.last().scrollIntoViewIfNeeded()
            await page.screenshot({ animations: 'disabled', path: info.outputPath('terminal-hints-' + locale + '.png') })
            await body.evaluate(element => { element.scrollTop = 0 })
          }
          await expect.poll(() => body.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
          await page.mouse.move(1, 1)
          await page.screenshot({ animations: 'disabled', path: info.outputPath('settings-' + locale + '-' + i + '-' + j + '.png') })
          if (!checkedScroll && await body.evaluate(el => el.scrollHeight - el.clientHeight >= Math.ceil(96 * devicePixelRatio) / devicePixelRatio)) {
            await expect(trail).toBeHidden()
            // Use the first physical pixel at or beyond 96 CSS px, even at fractional zoom.
            await body.evaluate(el => { el.scrollTop = Math.ceil(96 * devicePixelRatio) / devicePixelRatio })
            await expect.poll(() => body.evaluate(el => el.scrollTop)).toBeGreaterThanOrEqual(96)
            await expect(trail).toBeVisible()
            await body.evaluate(el => { el.scrollTop = 0 })
            await expect(trail).toBeHidden()
            checkedScroll = true
          }
          visited++
        }
      }
      expect(checkedScroll).toBe(true)
      expect(checkedTerminalHints).toBe(true)
      expect(visited).toBeGreaterThan(n)
      const search = settings.locator('.settings-search input')
      await nav.nth(1).click()
      const schemes = settings.locator('[role=radiogroup][aria-labelledby="appearance-scheme-title"]')
      await expect(schemes.getByRole('radio')).toHaveCount(13)
      await expect(schemes.locator('[tabindex="0"]')).toHaveCount(1)
      const selected = schemes.locator('[aria-checked="true"]')
      const selectedName = await selected.getAttribute('aria-label')
      await selected.press('ArrowRight')
      await expect(selected).not.toHaveAttribute('aria-label', selectedName!)
      await expect(selected).toBeFocused()
      await selected.press('ArrowLeft')
      await expect(selected).toHaveAttribute('aria-label', selectedName!)
      await search.fill(pt ? 'notificacoes' : 'notifications')
      await expect(nav.first()).toContainText(pt ? 'Notificações' : 'Notifications')
      await search.press('ArrowDown')
      await expect(nav.first()).toBeFocused()
      await nav.first().press('Enter')
      await expect(trail).toHaveText(pt ? 'Notificações' : 'Notifications')
      await search.fill('hosts')
      await expect(nav).toHaveCount(2)
      await page.screenshot({ animations: 'disabled', path: info.outputPath('matches-' + locale + '.png') })
      await search.press('Escape')
      await expect(search).toHaveValue('')
      await expect(nav).toHaveCount(n)
      // Switching scope must restore the application page, without writing any settings.
      const scope = settings.locator('[data-ui="settings-scope"]')
      const project = scope.getByRole('radio').nth(1)
      const application = scope.getByRole('radio').first()
      const pageBeforeSwitch = await trail.innerText()
      await project.press('Enter')
      await expect(project).toHaveAttribute('aria-checked', 'true')
      await expect(settings.locator('.settings-location span')).toHaveText((await project.innerText()).trim())
      await expect(settings.locator('.settings-location span')).toBeVisible()
      await expect(body).toHaveClass(/is-workspace/)
      await application.press('Enter')
      await expect(application).toHaveAttribute('aria-checked', 'true')
      await expect(trail).toHaveText(pageBeforeSwitch)
      await expect(body).not.toHaveClass(/is-workspace/)
      console.log('[settings]', locale, n, visited)
    } finally {
      await app.close()
    }
  })
}
