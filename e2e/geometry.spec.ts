import { expect, test } from '@playwright/test'
import { COLOR_SCHEMES } from '../src/design/tokens/schemeIds'
import { DESKTOP_RADII } from '../src/design/tokens/scales'
import { launchApp, openDemoWorkspace, resizeWindow } from './helpers/launch'
import { modeButton } from './helpers/modes'
import { seedGitRepo } from './helpers/seed'
import { togglePanel } from './helpers/panels'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

test('geometry follows scheme and density in the live Chat and its permission menu', async () => {
  test.setTimeout(120_000)
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'dark', density: 'compact', locale: 'pt-BR' })
  try {
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await openThreadWithState(app, page, workspaceRoot, 'conversation')
    await expect(page.locator('[data-ui=prompt-card]').first()).toBeVisible()
    await app.evaluate(() => {
      const fixture = globalThis as unknown as { applyThreadState: (payload: unknown) => void }
      fixture.applyThreadState({
        status: 'idle', title: 'Geometry', provider: 'codex',
        extra: { access: 'full-access', approvalPolicy: 'on-request' },
        events: [{ type: 'message', id: 'sample', role: 'user', text: 'Workspace' }, { type: 'completed' }]
      })
    })
    const trigger = page.locator('.thread-config-trigger.is-permissions:visible').first()
    await expect(trigger).toHaveAttribute('data-access', 'full-access')
    await trigger.press('Enter')
    await expect(page.locator('.thread-permission-options:visible')).toBeVisible()
    // Keep the same mounted controls across all changes, including the return to default.
    const measure = (confirmation: boolean) => page.evaluate(({ ids, confirmation }) => {
      const root = document.documentElement
      const original = ['scheme', 'density', 'mode'].map(key => [key, root.dataset[key]] as const)
      const samples = []
      const radius = (selector: string) => {
        const node = document.querySelector(selector)
        if (!node) throw Error(selector)
        return getComputedStyle(node).borderTopLeftRadius
      }
      try {
        for (const scheme of ids) for (const mode of ['light', 'dark']) for (const density of ['compact', 'comfortable'] as const) {
          Object.assign(root.dataset, { scheme, mode, density })
          const values = confirmation ? {
            dialog: radius('[role="dialog"]:has([data-dialog-cancel]), [role="alertdialog"]:has([data-dialog-cancel])')
          } : {
            row: radius('[data-ui=sidebar-row][aria-current=page]'),
            prompt: radius('[data-ui=prompt-card]'),
            composer: radius('.thread-composer-shell'),
            menu: radius('.thread-config-popover'),
            control: radius('[data-ui=button]'),
            segment: radius('[data-app-mode]')
          }
          samples.push({ scheme, mode, density, values })
        }
        return samples
      } finally {
        for (const [key, value] of original) {
          if (value === undefined) delete root.dataset[key]
          else root.dataset[key] = value
        }
      }
    }, { ids: [...COLOR_SCHEMES, 'default'], confirmation })
    const verify = async (confirmation: boolean) => {
      for (const { scheme, density, mode, values } of await measure(confirmation)) {
        const index = Object.hasOwn(DESKTOP_RADII, scheme) ? scheme as keyof typeof DESKTOP_RADII : 'default'
        const r = DESKTOP_RADII[index][density]
        expect(values, [scheme, density, mode].join(' ')).toEqual(confirmation ? { dialog: r.dialog + 'px' } : {
          row: r.md + 'px', prompt: r.lg + 'px', composer: r.xl + 'px',
          menu: r.menu + 'px', control: r.control + 'px', segment: '999px'
        })
      }
    }
    await verify(false)
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()

    await trigger.press('Enter')
    await page.locator('.thread-permission-options:visible button[aria-pressed]').last().press('Enter')
    await expect(page.locator('[data-dialog-cancel]')).toBeFocused()
    await verify(true)
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
  } finally {
    await app.close()
  }
})

test('resizing Code across horizontal gutter breakpoints preserves the terminal height', async () => {
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'dark', locale: 'en-US' })
  try {
    await openDemoWorkspace(page, workspaceRoot)
    const terminal = page.getByTestId('terminal-pane').first().getByTestId('terminal-view')
    await expect(terminal).toBeVisible()
    const cdp = await page.context().newCDPSession(page)
    const resize = async (width: number) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 880, deviceScaleFactor: 1, mobile: false })
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
    }
    await resize(1400)
    // FitAddon uses the host height less the padding on xterm itself.
    const gridHeight = () => terminal.locator('.xterm').evaluate(el => {
      const css = getComputedStyle(el)
      return el.parentElement!.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)
    })
    const height = await gridHeight()
    expect(height).toBeGreaterThan(0)
    for (const width of [1220, 1400, 1279, 1280, 961, 960, 1400]) {
      await resize(width)
      await expect.poll(gridHeight, { message: 'Code at width ' + width }).toBe(height)
    }
  } finally {
    await app.close()
  }
})

test('the diff toggle keeps its visible name as the layout changes', async () => {
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'light', locale: 'en-US' })
  try {
    seedGitRepo(workspaceRoot, { withBranchChanges: true })
    await openDemoWorkspace(page, workspaceRoot)
    await expect(page.getByTestId('terminal-pane').first()).toBeVisible()
    await togglePanel(page, 'Changes')
    const panel = page.getByTestId('changes-panel')
    await panel.getByRole('treeitem', { name: 'app.ts' }).first().click()
    const toggle = panel.getByRole('button', { name: 'Unified', exact: true })
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    for (const pressed of [true, false]) {
      await toggle.press('Enter')
      await expect(toggle).toHaveText('Unified')
      await expect(toggle).toHaveAttribute('aria-pressed', String(pressed))
      await expect(toggle).toHaveAttribute('title', pressed ? 'Side by side' : 'Unified')
      await expect(toggle).toBeFocused()
    }
  } finally {
    await app.close()
  }
})

for (const options of [
  { appearance: 'dark', density: 'compact', locale: 'pt-BR' },
  { appearance: 'light', density: 'comfortable', locale: 'en-US' }
] as const) {
  test(`Chat keeps the draft and reading column across shell breakpoints · ${options.locale}`, async () => {
    const { app, page, workspaceRoot } = await launchApp(options)
    try {
      await installThreadFixtures(app, workspaceRoot)
      await openDemoWorkspace(page, workspaceRoot)
      await registerThreadProject(app, page, workspaceRoot)
      await openThreadWithState(app, page, workspaceRoot, 'conversation')
      const draft = page.locator('textarea[data-thread-composer]:visible')
      const permissions = page.locator('.thread-config-trigger:is(.is-permissions, .is-turn-settings)[data-access]:visible')
      const message = page.locator('.thread-turn-fold:visible').first()
      const composer = page.locator('.thread-composer-shell:visible')
      const surface = page.locator('.app-shell > .workspace-surface:visible')
      await expect(message).toBeVisible()
      await draft.fill('Preserve this draft')
      const cdp = await page.context().newCDPSession(page)
      // Exercise both sides of each media query, then return to the starting size.
      for (const [width, height, gutter] of [
        [1280, 800, 8], [1279, 800, 4], [961, 720, 4], [960, 720, 0],
        [800, 640, 0], [1280, 620, 0], [1280, 621, 8], [1280, 800, 8]
      ]) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
        await expect(surface).toHaveCSS('margin-inline-end', gutter + 'px')
        await expect(surface).toHaveCSS('margin-block-end', gutter + 'px')
        await expect(draft).toHaveValue('Preserve this draft')
        await expect(draft).toBeFocused()
        await expect(permissions).toBeInViewport({ ratio: 1 })
        await expect.poll(async () => {
          const [turn, shell] = await Promise.all([message.boundingBox(), composer.boundingBox()])
          if (!turn || !shell) return Infinity
          return Math.max(Math.abs(turn.x - shell.x), Math.abs(turn.x + turn.width - shell.x - shell.width))
        }, { message: `Reading column at ${width} × ${height}` }).toBeLessThanOrEqual(1)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
        if (width === 800 || (width === 1280 && height === 800)) {
          // Narrow windows group permissions with the rest of the turn settings.
          await expect(permissions).toHaveClass(width === 800 ? /is-turn-settings/ : /is-permissions/)
          await permissions.press('Enter')
          const choices = page.locator('.thread-permission-options:visible')
          await expect(choices).toBeVisible()
          await page.keyboard.press('Escape')
          await expect(choices).toBeHidden()
          await expect(permissions).toBeFocused()
          await draft.focus()
          await expect(draft).toHaveValue('Preserve this draft')
        }
      }
    } finally {
      await app.close()
    }
  })
}

test('desktop opening keeps short Portuguese context labels readable next to the model', async () => {
  const { app, page, workspaceRoot } = await launchApp({ appearance: 'light', density: 'comfortable', locale: 'pt-BR' })
  try {
    await installThreadFixtures(app, workspaceRoot)
    await openDemoWorkspace(page, workspaceRoot)
    await registerThreadProject(app, page, workspaceRoot)
    await resizeWindow(app, 1440, 900)
    await modeButton(page, 'thread').click()
    await page.getByRole('button', { name: 'Nova conversa em repo' }).click()
    const cockpit = page.getByTestId('new-conversation')
    await expect(cockpit.locator('[data-ui="new-conversation-model"]')).toBeVisible()
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    for (const text of ['repo', 'Agente', 'Claude']) {
      const label = cockpit.locator('button > span').filter({ hasText: new RegExp('^' + text + '$') })
      await expect(label).toBeVisible()
      await expect.poll(() => label.evaluate(el => el.scrollWidth - el.clientWidth), {
        message: 'Truncated opening label: ' + text
      }).toBeLessThanOrEqual(1)
    }
  } finally {
    await app.close()
  }
})
