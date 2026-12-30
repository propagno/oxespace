import { writeFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

for (const appearance of ['dark', 'light'] as const) {
  for (const density of ['compact', 'comfortable'] as const) {
    for (const locale of ['en-US', 'pt-BR'] as const) {
      test('W10 desktop · ' + [appearance, density, locale].join(' · '), async ({ browserName }, info) => {
        expect(browserName).toBe('chromium')
        test.setTimeout(120_000)
        const { app, page, workspaceRoot } = await launchApp({ appearance, density, locale })
        try {
          await installThreadFixtures(app, workspaceRoot)
          await openDemoWorkspace(page, workspaceRoot)
          await registerThreadProject(app, page, workspaceRoot)
          await openThreadWithState(app, page, workspaceRoot, 'conversation')
          await expect(page.locator('.thread-timeline')).toContainText('HttpOnly')
          await app.evaluate(() => {
            const apply = (globalThis as unknown as { applyThreadState: (s: unknown) => void }).applyThreadState
            apply({ title: 'Mandacaru '.repeat(12), status: 'idle', events: [
              { type: 'message', role: 'user', id: 'request', text: 'Review' },
              { type: 'message', role: 'assistant', id: 'reply', text: 'Reviewed' }
            ] })
          })
          await expect(page.locator('.thread-timeline')).toContainText('Reviewed')
          const field = page.locator('.thread-composer-shell:visible textarea:visible')
          const bar = page.locator('.workbench-titlebar')
          const platform = await app.evaluate(() => process.platform)
          for (const width of [800, 1440]) {
            await layoutAtWidth(app, page, width, width === 800 ? 650 : 900)
            await page.evaluate(async () => { await document.fonts.ready })
            if (platform !== 'darwin') {
              const menu = bar.locator('.app-menu-button:visible, .app-menubar-trigger:visible').first()
              await field.focus()
              await page.keyboard.press('Alt')
              await expect(menu).toBeFocused()
              await page.keyboard.press('Escape')
              await expect(field).toBeFocused()
            }
            await field.evaluate(element => { if (element instanceof HTMLElement) element.blur() })
            await page.evaluate(async () => { await Promise.allSettled(document.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished)) })
            const metrics = await field.evaluate(input => {
              const shell = input.closest('.thread-composer-shell')!
              const form = shell.closest('[data-ui="composer"]')!
              const header = document.querySelector('.workbench-titlebar')!
              const dimensions = (node: Element) => {
                const { x, y, width, height } = node.getBoundingClientRect()
                return { x, y, width, height }
              }
              // Native zoom snaps a 1 CSS px stroke to integral device pixels.
              // Measure an independent 1px reference in the same CSS coordinate space.
              const sample = document.createElement('span')
              sample.style.cssText = 'position:fixed;visibility:hidden;border-top:1px solid'
              document.body.appendChild(sample)
              const singleLine = getComputedStyle(sample).borderTopWidth
              sample.remove()
              const controls = [...header.querySelectorAll('button')].filter(node => node.getClientRects().length)
              return {
                width: innerWidth, height: innerHeight, zoom: devicePixelRatio,
                header: dimensions(header), zones: [...header.children].map(dimensions),
                controls: controls.map(node => ({ ...dimensions(node), region: getComputedStyle(node).getPropertyValue('-webkit-app-region') })),
                region: getComputedStyle(header).getPropertyValue('-webkit-app-region'),
                composer: dimensions(shell), field: dimensions(input),
                singleLine, radius: getComputedStyle(shell).borderTopLeftRadius, token: getComputedStyle(shell).getPropertyValue('--radius-xl').trim(),
                font: getComputedStyle(input).fontSize, border: getComputedStyle(shell).borderTopWidth, outer: getComputedStyle(form).borderTopWidth
              }
            })
            const image = await app.evaluate(async ({ BrowserWindow }) =>
              (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
            writeFileSync(info.outputPath(width + '.png'), Buffer.from(image, 'base64'))
            writeFileSync(info.outputPath(width + '.json'), JSON.stringify({ appearance, density, locale, platform, metrics }))
            expect(metrics.region).toBe('drag')
            expect(metrics.controls.length).toBeGreaterThanOrEqual(3)
            for (const control of metrics.controls) expect(control.region).toBe('no-drag')
            const [brand, modes, trailing] = metrics.zones
            expect(brand.x + brand.width).toBeLessThanOrEqual(modes.x + 1)
            expect(modes.x + modes.width).toBeLessThanOrEqual(trailing.x + 1)
            expect(metrics.font).toBe('15px')
            expect(metrics.radius).toBe(metrics.token)
            expect(parseFloat(metrics.singleLine)).toBeGreaterThan(0)
            expect(metrics.border).toBe(metrics.singleLine)
            expect(metrics.outer).toBe('0px')
          }
        } finally { await app.close() }
      })
    }
  }
}
