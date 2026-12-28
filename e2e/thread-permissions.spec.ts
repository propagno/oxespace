import { expect, test } from '@playwright/test'
import { launchApp, openDemoWorkspace, resizeWindow } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

for (const options of [
  { appearance: 'dark', density: 'compact', locale: 'en-US' },
  { appearance: 'light', density: 'comfortable', locale: 'pt-BR' }
] as const) {
  test(`Composer permissions · ${options.locale}`, async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    test.setTimeout(90000)
    const { app, page, workspaceRoot } = await launchApp(options)
    try {
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      await app.evaluate(() => {
        const fixture = globalThis as unknown as { applyThreadState: (state: unknown) => void }
        fixture.applyThreadState({
          status: 'idle', title: 'Mandacaru', provider: 'codex', events: [],
          extra: { access: 'full-access', approvalPolicy: 'on-request' }
        })
      })
      const trigger = page.locator('.thread-chip.is-permissions[data-access="full-access"]')
      const menu = page.locator('.thread-config-popover.is-permissions')
      const pt = options.locale === 'pt-BR'
      const full = menu.getByRole('button', { name: pt ? /^Acesso total / : /^Full access / })
      const deny = menu.getByRole('button', { name: pt ? 'Recusar automaticamente' : 'Auto-deny requests' })
      await expect(trigger).toBeVisible()
      await page.evaluate(async () => { await document.fonts.ready })
      for (const width of [1400, 1000]) {
        await resizeWindow(app, width, 740)
        await trigger.click()
        await expect(menu.locator('[aria-pressed="true"]')).toHaveCount(2)
        await menu.screenshot({ path: info.outputPath(`permissions-${width}.png`) })
        const rows = menu.locator('button[aria-pressed]')
        await expect(rows).toHaveCount(6)
        expect(await rows.evaluateAll(buttons => buttons.every(button =>
          button.scrollWidth <= button.clientWidth && button.clientHeight === buttons[0].clientHeight
        ))).toBe(true)
        expect(await menu.locator('.thread-config-scroll').evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true)
        await expect(full).toHaveAttribute('aria-pressed', 'true')
        await expect(deny).toHaveAttribute('aria-pressed', 'false')
        await page.keyboard.press('Escape')
        await expect(trigger).toBeFocused()
      }
      await trigger.press('Enter')
      await expect(menu.getByRole('note')).toHaveAccessibleName(workspaceRoot)
      await menu.getByRole('note').press('Tab')
      await expect(page.getByRole('tooltip')).toHaveText(pt
        ? 'Explorar o projeto sem gravar arquivos.' : 'Explore the project without writing files.')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Tab')
      await expect(full).toBeFocused()
      await full.press('Enter')
      await expect(page.getByRole('dialog', { name: pt ? 'Permitir acesso ampliado?' : 'Allow expanded access?' })).toContainText(workspaceRoot)
      await page.keyboard.press('Escape')
      await expect(trigger).toBeFocused()
      await trigger.click()
      await deny.click()
      await expect(page.getByRole('dialog').locator('[data-dialog-body]')).toHaveCount(0)
      await expect(page.getByRole('dialog').getByRole('button', { name: pt ? 'Recusar automaticamente' : 'Auto-deny requests' })).toBeVisible()
      await expect(page.getByRole('dialog', { name: pt ? 'Recusar pedidos automaticamente?' : 'Automatically deny requests?' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(trigger).toBeFocused()
      await trigger.click()
      await expect(full).toHaveAttribute('aria-pressed', 'true')
      await expect(deny).toHaveAttribute('aria-pressed', 'false')
      await page.keyboard.press('Escape')

      const shell = page.locator('.thread-composer-shell:visible')
      const field = shell.locator('[data-thread-composer]')
      const edge = () => shell.evaluate(node => {
        const style = getComputedStyle(node)
        return { top: style.borderTopColor, bottom: style.borderBottomColor, shadow: style.boxShadow }
      })
      for (const mode of ['default', 'plan'] as const) {
        await app.evaluate((_context, mode) => {
          const fixture = globalThis as unknown as { applyThreadState: (state: unknown) => void }
          fixture.applyThreadState({
            status: 'running', title: 'Mandacaru', provider: 'codex', events: [],
            extra: { access: 'full-access', mode }
          })
        }, mode)
        await expect(shell.locator('.thread-stop')).toBeVisible()
        await expect(shell.locator('[data-mode="plan"]')).toHaveAttribute('aria-pressed', String(mode === 'plan'))
        await page.mouse.move(10, 10)
        await field.focus()
        await expect(field).toBeFocused()
        const box = (await shell.boundingBox())!
        await page.screenshot({
          path: info.outputPath(`composer-${mode}.png`), animations: 'disabled',
          clip: { x: box.x - 6, y: box.y - 6, width: box.width + 12, height: box.height + 12 }
        })
        const focused = await edge()
        expect(focused.top).toBe(focused.bottom)
        expect(focused.shadow).not.toContain('inset')
        await expect(shell.locator('.thread-stop')).toHaveCSS('border-top-width', '0px')
        await field.press('Tab')
        await expect(field).not.toBeFocused()
        await expect.poll(async () => (await edge()).top).not.toBe(focused.top)
        await expect(trigger).toBeVisible()
      }
    } finally { await app.close() }
  })
}
