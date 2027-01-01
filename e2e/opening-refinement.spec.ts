import { readFileSync, writeFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace, resizeWindow } from './helpers/launch'
import { modeButton } from './helpers/modes'
import { installThreadFixtures, registerThreadProject } from './helpers/thread-fixtures'

for (const appearance of ['light', 'dark'] as const) {
  const locale = appearance === 'light' ? 'pt-BR' : 'en-US'
  const density = appearance === 'light' ? 'comfortable' : 'compact'
  test('New conversation keyboard and zoom · ' + locale, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(90000)
    const messages = JSON.parse(readFileSync('shared/locales/' + (locale === 'pt-BR' ? locale : 'en') + '/thread.json', 'utf8'))
    const { app, page, workspaceRoot } = await launchApp({ appearance, density, locale })
    try {
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await resizeWindow(app, 1440, 900)
      await modeButton(page, 'thread').click()
      await page.getByRole('button', { name: locale === 'pt-BR' ? 'Nova conversa em repo' : 'New conversation in repo' }).click()
      await expect(page.locator('[data-ui="new-conversation-title"]')).toBeVisible()
      const field = page.locator('[data-thread-composer]:visible')
      await expect(field).toHaveCSS('font-size', '15px')
      const starters = page.locator('[data-ui="starter"]:visible')
      await expect(starters).toHaveCount(4)
      for (const zoom of [1, 1.5, 2]) {
        // A physical CI screen may clamp setSize below the desktop breakpoint.
        // Assert the full 1440 CSS px layout, then exercise actual 150% and 200% zoom.
        if (zoom === 1) await layoutAtWidth(app, page, 1440, 900)
        else await app.evaluate(({ BrowserWindow }, factor) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor), zoom)
        await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(Math.ceil(1440 / zoom) + 2)
        await field.fill('')
        await expect(field).toBeFocused()
        // At a webContents zoom above 1, a Playwright viewport screenshot
        // crops the native window. Capture the full Electron surface instead.
        const capture = async (name: string) => {
          await page.evaluate(async () => {
            await document.fonts.ready
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          })
          const png = await app.evaluate(async ({ BrowserWindow }) =>
            (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
          writeFileSync(info.outputPath(name + '-' + zoom + '.png'), Buffer.from(png, 'base64'))
        }
        await capture('opening')
        const cockpit = page.locator('[data-ui="composer-cockpit"]')
        expect(await cockpit.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
        // Attachment, history, model and send remain a single reachable group at high zoom.
        const inline = await cockpit.locator('[data-ui="new-conversation-resume"]').evaluate(el => {
          const controls = [...el.parentElement!.children].filter(button => button.tagName === 'BUTTON')
          const centers = controls.map(button => {
            const rect = button.getBoundingClientRect()
            return rect.top + rect.height / 2
          })
          return { count: controls.length, spread: Math.max(...centers) - Math.min(...centers) }
        })
        expect(inline.count).toBe(4)
        expect(inline.spread).toBeLessThanOrEqual(1)
        if (zoom === 1) {
          expect(await cockpit.evaluate(el => el.parentElement!.clientWidth)).toBeGreaterThan(800)
          // A toolbar can fit its container and still lose the project, persona or provider name.
          const clipped = await cockpit.locator('[data-ui="context-picker"], [data-ui="persona-picker"], [data-ui="new-conversation-model"]').evaluateAll(items =>
            items.flatMap(item => Array.from(item.querySelectorAll('span')))
              .filter(span => span.clientWidth > 0 && getComputedStyle(span).textOverflow === 'ellipsis' && span.scrollWidth > span.clientWidth + 1)
              .map(span => span.textContent))
          expect(clipped).toEqual([])
          const controls = await cockpit.locator('[data-ui="context-picker"], [data-ui="new-conversation-resume"], button[type=submit]').evaluateAll(elements =>
            elements.map(element => {
              const rect = element.getBoundingClientRect()
              return rect.top + rect.height / 2
            }))
          expect(controls.length).toBeGreaterThanOrEqual(6)
          expect(Math.max(...controls) - Math.min(...controls)).toBeLessThanOrEqual(1)
        }
        for (let index = 0; index < 4; index++) {
          const starter = starters.nth(index)
          for (let tab = 0; tab < 10 && !await starter.evaluate(el => el === document.activeElement); tab++) await page.keyboard.press('Tab')
          await expect(starter).toBeFocused()
          expect(await starter.evaluate(el => {
            const box = el.getBoundingClientRect()
            return box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1
          })).toBe(true)
        }
        await capture('suggestions')
        const prompt = messages.opening.starter.next.prompt as string
        await expect(starters.last()).toHaveAttribute('aria-description', prompt)
        await page.keyboard.press('Enter')
        await expect(field).toHaveValue(prompt)
        await expect(field).toBeFocused()
        // Verify the opening attachment flow on the real surface, without
        // creating a thread or asking an agent to process the image.
        const form = page.locator('[data-testid="new-conversation"] [data-ui="composer"]')
        const name = 'example-'.repeat(15) + '.png'
        const input = form.locator('input[type="file"]')
        await input.setInputFiles({
          name, mimeType: 'image/png',
          buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
        })
        const remove = form.getByRole('button', { name: messages.composer.remove.replace('{{name}}', name), exact: true })
        await expect(remove).toBeVisible()
        await expect(form.locator('[data-ui="new-conversation-resume"]')).toBeDisabled()
        await remove.focus()
        expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
        await capture('image')
        await page.keyboard.press('Enter')
        await expect(remove).toHaveCount(0)
        await expect(field).toHaveValue(prompt)
        await expect(field).toBeFocused()
      }
    } finally { await app.close() }
  })
}
