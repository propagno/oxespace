import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import type Catalog from '../shared/locales/en/thread.json'
import type { ThreadCommandResult } from '../shared/types/thread'
import { captureProviderWindow, launchApp, layoutAtWidth, openDemoWorkspace } from './helpers/launch'
import { installThreadFixtures, openThreadWithState, registerThreadProject } from './helpers/thread-fixtures'

type Reply = [command: string, result: ThreadCommandResult | null]
type FixtureLog = { codexPanelCommands: string[]; e2eThreadSends: string[] }

// The fixture owns the disposable thread. Only its empty command handler needs native replies.
// An unexpected command fails the test and never falls through to a provider.
async function installReplies(app: ElectronApplication, replies: Reply[]) {
  await app.evaluate(({ ipcMain }, script) => {
    const calls: string[] = []
    const log = globalThis as unknown as FixtureLog
    log.codexPanelCommands = calls
    ipcMain.removeHandler('thread:command')
    ipcMain.handle('thread:command', (_event, id: string, text: string) => {
      const step = script[calls.length]
      calls.push(text.trim())
      if (id !== 'e2e-thread' || !step || step[0] !== text.trim()) throw Error('Unexpected fixture command')
      if (!step[1]) throw Error('Synthetic catalog temporarily offline')
      return step[1]
    })
  }, replies)
}

function commandLog(app: ElectronApplication) {
  return app.evaluate(() => {
    const { codexPanelCommands, e2eThreadSends } = globalThis as unknown as FixtureLog
    return { calls: codexPanelCommands, sends: e2eThreadSends }
  })
}

function nativeReplies(objective: string): Reply[] {
  const applied: ThreadCommandResult = { kind: 'applied' }
  const empty: ThreadCommandResult = { kind: 'panel', codexGoal: null }
  const goal = (tokenBudget: number | null, status = 'active'): ThreadCommandResult => ({
    kind: 'panel', codexGoal: { objective, status, tokenBudget, tokensUsed: 125, timeUsedSeconds: 90 }
  })
  const plugins = (installed: boolean): ThreadCommandResult => ({
    kind: 'panel', codexPlugins: [
      { name: 'demo-notes', id: 'notes@local', marketplace: 'Demo', version: '1.0', installed, enabled: installed, canInstall: !installed },
      { name: 'restricted', id: 'locked@local', marketplace: 'Demo', installed: false, enabled: false, canInstall: false, reason: 'Check provider requirements' }
    ]
  })
  const fast = (tier: string): ThreadCommandResult => ({ kind: 'panel', codexFast: { tier, offered: true, effort: 'high' } })
  return [
    ['/goal', empty],
    [`/goal set ${objective}`, applied], ['/goal', goal(null)],
    ['/goal budget 500', applied], ['/goal', goal(500)],
    ['/goal pause', applied], ['/goal', goal(500, 'paused')],
    ['/goal resume', applied], ['/goal', goal(500)],
    ['/goal budget clear', applied], ['/goal', goal(null)],
    ['/goal clear', applied], ['/goal', empty],
    ['/plugins', plugins(false)],
    ['/plugins install demo-notes', { kind: 'panel', title: 'Plugin installed · sign-in required', text: 'Demo Calendar' }],
    ['/plugins', plugins(true)],
    ['/plugins reconcile', { kind: 'panel', title: 'Plugin reconciliation incomplete', text: 'notes@local' }],
    ['/plugins', null], ['/plugins', plugins(true)],
    ['/plugins uninstall notes@local', applied], ['/plugins', plugins(false)],
    ['/fast', fast('flex')],
    ['/fast on', applied], ['/fast', fast('priority')],
    ['/fast off', applied], ['/fast', fast('flex')]
  ]
}

const button = (root: Locator, name: string) => root.getByRole('button', { name, exact: true })
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true })

async function confirmByKeyboard(page: Page, question: string, cancel: string, label: string) {
  const prompt = dialog(page, question)
  await expect(button(prompt, cancel)).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(button(prompt, label)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(prompt).toBeHidden()
}

async function evidence(app: ElectronApplication, page: Page, panel: Locator, file: string) {
  await expect(panel).toBeInViewport({ ratio: 0.99 })
  await page.evaluate(async () => { await document.fonts.ready })
  await captureProviderWindow(app, page, `codexui-${file}`)
  const body = panel.locator('[data-dialog-body]')
  expect(await body.evaluate(node => node.scrollWidth <= node.clientWidth + 1), file).toBe(true)
}

for (const locale of ['pt-BR', 'en'] as const) {
  for (const appearance of ['light', 'dark'] as const) {
    test(`Chat Codex panels · ${locale} · ${appearance}`, async () => {
      test.setTimeout(180_000)
      const catalog = JSON.parse(readFileSync(join(process.cwd(), 'shared', 'locales', locale, 'thread.json'), 'utf8')) as typeof Catalog
      const t = catalog.codexui
      const objective = locale === 'pt-BR' ? 'Revisar os testes do Chat' : 'Review the Chat tests'
      const replies = nativeReplies(objective)
      const suffix = `${locale}-${appearance}`
      const { app, page, workspaceRoot } = await launchApp({ locale, appearance })
      try {
        await expect(page.locator('html')).toHaveAttribute('lang', locale)
        await expect(page.locator('html')).toHaveAttribute('data-mode', appearance)
        await installThreadFixtures(app, workspaceRoot)
        await installReplies(app, replies)
        await openDemoWorkspace(page, workspaceRoot)
        await registerThreadProject(app, page, workspaceRoot)
        await layoutAtWidth(app, page, 1280, 850)
        await openThreadWithState(app, page, workspaceRoot, 'workbench')
        await expect(page.locator('.thread-timeline').getByText('Show the files updated in this conversation.', { exact: true })).toBeVisible()

        const composer = page.locator('.thread-composer textarea')
        const goal = dialog(page, t.goal)
        const plugins = dialog(page, t.plugins)
        const fast = dialog(page, t.fast)
        const confirm = (question: string, label: string) => confirmByKeyboard(page, question, catalog.common.cancel, label)
        const ready = async (panel: Locator) => {
          await expect(button(panel, t.menu)).toBeEnabled()
          await expect(button(panel, t.refresh)).not.toHaveAttribute('aria-busy', 'true')
        }

        await test.step('Selecting a Chat command only edits the draft until Enter', async () => {
          await composer.fill('/goa')
          await expect(page.getByRole('option').filter({ hasText: '/goal' })).toHaveAttribute('aria-selected', 'true')
          await composer.press('Tab')
          await expect(composer).toHaveValue('/goal ')
          await expect(goal).toBeHidden()
          expect(await commandLog(app)).toEqual({ calls: [], sends: ['Start'] })
          await composer.press('Enter')
          await expect(goal.getByText(t.noGoal, { exact: true })).toBeVisible()
          await ready(goal)
        })

        await test.step('Set a goal, validate its budget, pause and resume', async () => {
          await goal.getByRole('textbox', { name: t.objective, exact: true }).fill(objective)
          await button(goal, t.set).click()
          await expect(goal.getByText(t.active, { exact: true })).toBeVisible()
          await ready(goal)
          const field = goal.getByRole('textbox', { name: t.budget, exact: true })
          await field.fill('2.5')
          await expect(field).toHaveAttribute('aria-invalid', 'true')
          await expect(goal.getByRole('alert')).toHaveText(t.invalid)
          await expect(button(goal, t.save)).toBeDisabled()
          await field.fill('500')
          await button(goal, t.save).click()
          const meter = goal.getByRole('meter', { name: t.used })
          await expect(meter).toHaveAttribute('aria-valuenow', '125')
          await expect(meter).toHaveAttribute('aria-valuemax', '500')
          await button(goal, t.pause).click()
          await expect(goal.getByText(t.paused, { exact: true })).toBeVisible()
          await ready(goal)
          await evidence(app, page, goal, `goal-${suffix}-1280`)
          await button(goal, t.resume).click()
          await expect(goal.getByText(t.active, { exact: true })).toBeVisible()
          await button(goal, t.remove).click()
          await confirm(t.confirmRemove, t.remove)
          await expect(goal.getByText(t.noLimit, { exact: true })).toBeVisible()
          await expect(meter).toHaveCount(0)
          await button(goal, t.clear).click()
          await expect(button(dialog(page, t.confirmClear), catalog.common.cancel)).toBeFocused()
          await page.keyboard.press('Escape')
          await expect(dialog(page, t.confirmClear)).toBeHidden()
          await expect(goal.getByText(t.active, { exact: true })).toBeVisible()
          await button(goal, t.clear).click()
          await confirm(t.confirmClear, t.clear)
          await expect(goal.getByText(t.noGoal, { exact: true })).toBeVisible()
          await ready(goal)
        })

        await layoutAtWidth(app, page, 900, 780)
        await test.step('Navigate the Codex menu by keyboard and manage the synthetic catalog', async () => {
          await button(goal, t.menu).press('Enter')
          const item = page.getByRole('menuitem').filter({ hasText: t.plugins })
          await expect(item).toBeVisible()
          await page.keyboard.press('Home')
          await expect(item).toBeFocused()
          await page.keyboard.press('Enter')
          await ready(plugins)
          const install = button(plugins, `${t.install} demo-notes · Demo · notes@local`)
          const uninstall = button(plugins, `${t.uninstall} demo-notes · Demo · notes@local`)
          const restricted = button(plugins, `${t.install} restricted · Demo · locked@local`)
          await expect(restricted).toBeDisabled()
          await expect(plugins.getByText(t.requirements, { exact: true })).toBeVisible()
          const search = plugins.getByRole('searchbox', { name: t.search })
          await search.fill('notes')
          await expect(restricted).toHaveCount(0)
          await install.click()
          await confirm(t.confirmInstall, t.install)
          await expect(plugins.getByRole('alert')).toContainText(t.auth)
          await expect(plugins.getByRole('alert')).toContainText('Demo Calendar')
          await expect(uninstall).toBeEnabled()
          await evidence(app, page, plugins, `plugins-${suffix}-900`)

          await button(plugins, t.reconcile).click()
          await confirm(t.confirmReconcile, t.reconcile)
          await expect(plugins.getByText(t.stale, { exact: true })).toBeVisible()
          const warning = plugins.getByRole('alert').filter({ hasText: t.partial })
          await expect(warning).toContainText('notes@local')
          await expect(uninstall).toHaveCount(0)
          await ready(plugins)
          await evidence(app, page, plugins, `retry-${suffix}-900`)
          await button(plugins, t.refresh).click()
          await expect(uninstall).toBeEnabled()
          await expect(plugins.getByText(t.stale, { exact: true })).toHaveCount(0)
          await expect(warning).toContainText('notes@local')
          await uninstall.click()
          await confirm(t.confirmUninstall, t.uninstall)
          await expect(install).toBeEnabled()
        })

        await test.step('Toggle priority independently of effort and return to the empty composer', async () => {
          await button(plugins, t.menu).press('Enter')
          const item = page.getByRole('menuitem').filter({ hasText: t.fast })
          await expect(item).toBeVisible()
          await page.keyboard.press('End')
          await expect(item).toBeFocused()
          await page.keyboard.press('Enter')
          await ready(fast)
          const high = fast.getByText(catalog.config.effortLevel.high, { exact: true })
          await expect(fast.getByText(t.off, { exact: true })).toBeVisible()
          await expect(high).toBeVisible()
          await button(fast, t.enable).click()
          await confirm(t.confirmFast, t.enable)
          await expect(fast.getByText(t.on, { exact: true })).toBeVisible()
          await expect(high).toBeVisible()
          await ready(fast)
          await evidence(app, page, fast, `fast-${suffix}-900`)
          await button(fast, t.disable).click()
          await expect(fast.getByText(t.off, { exact: true })).toBeVisible()
          await expect(high).toBeVisible()
          await ready(fast)
          await page.keyboard.press('Escape')
          await expect(fast).toBeHidden()
          await expect(composer).toBeFocused()
          await expect(composer).toHaveValue('')
          // Only the thread fixture's opening message may have reached thread:send.
          expect(await commandLog(app)).toEqual({ calls: replies.map(([command]) => command), sends: ['Start'] })
        })
      } finally {
        await app.close()
      }
    })
  }
}
