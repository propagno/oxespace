import { expect, test, type Locator, type Page } from '@playwright/test'
import { join, resolve } from 'node:path'
import { launchApp, openDemoWorkspace, type LaunchedApp } from '../helpers/launch'
import { modeButton } from '../helpers/modes'

const locales = [
  { lang: 'pt-BR', menu: 'Menu do aplicativo', window: 'Janela', view: 'Exibir',
    label: 'Buscar nas configurações', short: 'Buscar', full: 'Encontrar uma configuração' },
  { lang: 'en', menu: 'Application menu', window: 'Window', view: 'View',
    label: 'Search settings', short: 'Search', full: 'Find a setting' }
] as const

// Keep the narrow viewport tall enough to exercise the menus and Settings.
// Only the throwaway window's minimum changes. Measure the resulting CSS width.
async function resize({ app, page }: LaunchedApp, width: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, w) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win.isMaximized()) win.unmaximize()
    win.setMinimumSize(300, 360)
    win.setContentSize(w, 680)
  }, width)
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
}

async function submenu(page: Page, button: Locator, name: string): Promise<Locator> {
  await button.press('Enter')
  const trigger = page.getByRole('menuitem', { name, exact: true })
  await trigger.press('ArrowRight')
  const child = page.getByRole('menu', { name, exact: true })
  await expect(child).toBeVisible()
  return child
}

async function bounds(menu: Locator) {
  return menu.evaluate(node => {
    const box = node.getBoundingClientRect()
    return {
      x: box.x, width: box.width, viewport: window.innerWidth,
      margin: Math.min(box.left, box.top, innerWidth - box.right, innerHeight - box.bottom),
      overflow: node.scrollWidth - node.clientWidth
    }
  })
}

for (const locale of locales) for (const appearance of ['light', 'dark'] as const) {
  test(`compact navigation · ${locale.lang} · ${appearance}`, async () => {
    const info = test.info()
    test.setTimeout(120_000)
    const session = await launchApp({ locale: locale.lang, appearance })
    const { app, page, root, workspaceRoot } = session
    const capture = async (name: string, target: Locator): Promise<void> => {
      const path = info.outputPath(name)
      await target.screenshot({ path, animations: 'disabled' })
      await info.attach(name, { path, contentType: 'image/png' })
    }
    try {
      const profile = await app.evaluate(({ app }) => app.getPath('userData'))
      expect(resolve(profile)).toBe(resolve(join(root, 'user-data')))
      await expect(page.locator('html')).toHaveAttribute('lang', locale.lang)
      await expect(page.locator('html')).toHaveAttribute('data-mode', appearance)
      await modeButton(page, 'code').click()
      await openDemoWorkspace(page, workspaceRoot)
      // Keep the last input transitions for diagnosing platform-specific focus loss.
      // The fixture has no user data. Record only roles, node names and geometry.
      await page.evaluate(() => {
        const trail: string[] = []
        for (const type of ['focusin', 'focusout', 'keydown', 'pointermove', 'blur', 'focus']) {
          window.addEventListener(type, event => {
            const el = event.target
            const target = el instanceof HTMLElement ? [el.tagName, el.role, el.tabIndex, el.getAttribute('aria-checked')] : ['window']
            const key = event instanceof KeyboardEvent ? event.key : undefined
            trail.push(JSON.stringify([Math.round(performance.now()), innerWidth, type, key, document.hasFocus(), ...target]))
            if (trail.length > 25) trail.shift()
          }, true)
        }
        Object.assign(window, { compactFocusTrail: trail })
      })
      const button = page.getByRole('button', { name: locale.menu, exact: true })
      await page.mouse.move(2, 2)
      await resize(session, 601)

      await test.step('GAP-UX-020 · Window stays inside the viewport while open', async () => {
        const menu = await submenu(page, button, locale.window)
        await expect(menu.locator('kbd').first()).toBeVisible()
        for (const width of [601, 630, 320, 390, 610, 620, 650, 601]) {
          await resize(session, width)
          // Radix rounds to device pixels. Allow one CSS pixel of rounding on the 4px inset.
          await expect.poll(async () => (await bounds(menu)).margin).toBeGreaterThanOrEqual(3)
          await expect.poll(async () => (await bounds(menu)).overflow).toBe(0)
          await info.attach(`window-${width}.json`, { body: JSON.stringify(await bounds(menu)), contentType: 'application/json' })
          if ([320, 630, 601].includes(width)) await capture(`window-${width}.png`, menu)
        }
        await page.keyboard.press('ArrowLeft')
        await expect(page.getByRole('menuitem', { name: locale.window, exact: true })).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(button).toBeFocused()
      })

      await test.step('GAP-UX-021 · keyboard selection moves the only checked radio', async () => {
        for (const width of [601, 630, 320]) {
          await resize(session, width)
          const menu = await submenu(page, button, locale.view)
          const radios = menu.getByRole('menuitemradio')
          await expect(radios).toHaveCount(4)
          await expect(radios.last()).toHaveAccessibleName(/^Agent/)
          await expect(menu.getByRole('menuitemcheckbox')).toHaveCount(0)
          await expect(menu.getByRole('menuitemradio', { checked: true })).toHaveCount(1)
          await expect(radios.first()).toHaveAccessibleName(/^Code/)
          await expect(radios.first()).toHaveAttribute('aria-checked', 'true')
          await radios.first().press('ArrowDown')
          await expect(radios.nth(1)).toBeFocused()
          await expect(radios.nth(1)).toHaveAccessibleName(/^Chat/)
          await page.keyboard.press('Enter')
          await expect(modeButton(page, 'thread')).toHaveAttribute('aria-selected', 'true')
          await expect(modeButton(page, 'thread')).toHaveAttribute('aria-busy', 'false')
          // Selected mode and the lazy-loaded content settle independently.
          // Reopen after the destination has mounted, with the pointer away
          // from the menu so hover does not compete with keyboard navigation.
          await expect(page.locator('.thread-welcome')).toBeVisible()
          await page.mouse.move(2, 2)
          const reopened = await submenu(page, button, locale.view)
          await expect(reopened.getByRole('menuitemradio', { checked: true })).toHaveAccessibleName(/^Chat/)
          // Traverse the real menu from the first enabled item. Wait for each
          // roving focus change before sending the next key.
          const code = reopened.getByRole('menuitemradio', { name: /^Code/ })
          const chat = reopened.getByRole('menuitemradio', { name: /^Chat/ })
          const items = reopened.locator('[role^="menuitem"]:not([aria-disabled="true"])')
          await page.keyboard.press('Home')
          for (let i = 0; i < await items.count(); i++) {
            const item = items.nth(i)
            await expect(item).toBeFocused()
            if (await item.getAttribute('role') === 'menuitemradio') break
            await page.keyboard.press('ArrowDown')
          }
          await expect(code).toBeFocused()
          await page.keyboard.press('ArrowDown')
          await expect(chat).toBeFocused()
          await page.keyboard.press('ArrowUp')
          await expect(code).toBeFocused()
          await page.keyboard.press('Enter')
          await expect(modeButton(page, 'code')).toHaveAttribute('aria-selected', 'true')
          await expect(modeButton(page, 'code')).toHaveAttribute('aria-busy', 'false')

          // Closing the radio menu restores trigger focus before Code moves focus to its
          // panel on the next frame. Do not send Enter during that handoff.
          await expect(reopened).toHaveCount(0)
          await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
          await button.focus()
          await expect(button).toBeFocused()

          // On Windows a locator screenshot can dispatch pointermove over a
          // different Radix item. Collect evidence outside the key sequence.
          const selected = await submenu(page, button, locale.view)
          await expect(selected.getByRole('menuitemradio', { checked: true })).toHaveAccessibleName(/^Code/)
          await capture('view-' + width + '.png', selected)
          await page.keyboard.press('Escape')
          await expect(button).toBeFocused()
        }
      })

      await test.step('GAP-UX-022 · the visible hint fits and resize preserves typing', async () => {
        await page.keyboard.press('ControlOrMeta+Comma')
        const input = page.getByRole('searchbox', { name: locale.label, exact: true })
        await expect(input).toBeVisible()
        await page.keyboard.press('ControlOrMeta+f')
        await expect(input).toBeFocused()
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        for (const width of [320, 390, 601, 630, 960]) {
          await resize(session, width)
          await expect(input).toBeFocused()
          await expect(input).toHaveValue('')
          const measure = () => input.evaluate((node: HTMLInputElement) => {
            const style = getComputedStyle(node, '::placeholder')
            const canvas = document.createElement('canvas').getContext('2d')!
            canvas.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(' ')
            const field = getComputedStyle(node)
            const available = node.clientWidth - parseFloat(field.paddingLeft) - parseFloat(field.paddingRight)
            return { available, text: node.placeholder, required: canvas.measureText(node.placeholder).width,
              em: available / parseFloat(getComputedStyle(node).fontSize) }
          })
          await expect.poll(async () => {
            const { available, text, required, em } = await measure()
            return text === (em < 16 ? locale.short : locale.full) && required <= available
          }).toBe(true)
          await info.attach(`search-${width}.json`, { body: JSON.stringify(await measure()), contentType: 'application/json' })
          await capture(`search-${width}.png`, page.locator('.settings-search'))
          await page.keyboard.type('terminal')
          await expect(input).toHaveValue('terminal')
          await resize(session, width === 320 ? 630 : 320)
          await expect(input).toBeFocused()
          await expect(input).toHaveValue('terminal')
          await input.fill('')
        }
      })
    } catch (error) {
      const trail = await page.evaluate(() => Reflect.get(window, 'compactFocusTrail')).catch(() => undefined)
      if (trail) console.log('Compact navigation focus', trail)
      throw error
    } finally {
      await app.close()
    }
  })
}
