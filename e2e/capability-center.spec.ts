import { expect, test, type ElectronApplication, type Locator } from '@playwright/test'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { FIXED_NOW, captureProviderWindow, launchApp, layoutAtWidth, openDemoWorkspace, setAppearance } from './helpers/launch'
import { modeButton } from './helpers/modes'
import { openSettings } from './helpers/settings'
import { registerThreadProject } from './helpers/thread-fixtures'
import type { ConversationThread, ThreadCapability } from '../shared/types/thread'

type Checks = { blocked: string[]; catalogs: string[]; auth: string[] }

// No opening message. The two conversations already exist in the disposable
// project's native responses. The preload, stores and settings UI are real.
async function installResponses(app: ElectronApplication, rootPath: string) {
  await app.evaluate(({ ipcMain }, { rootPath, now }) => {
    const fixture = globalThis as typeof globalThis & {
      e2eWorkspaceId: string
      capabilityChecks?: Checks
    }
    const checks: Checks = { blocked: [], catalogs: [], auth: [] }
    fixture.capabilityChecks = checks
    const supported: ThreadCapability = {
      availability: 'supported', authorized: true, enabled: true, implemented: true, verified: 'fixture'
    }
    const codexFeatures: Record<string, ThreadCapability> = { conversation: supported }
    const threads: ConversationThread[] = (['claude', 'codex'] as const).map<ConversationThread>((provider, index) => ({
      id: 'sample-' + provider, workspaceId: fixture.e2eWorkspaceId, projectId: 'e2e-project',
      rootPath, provider, nativeSessionId: 'private-session-' + provider, title: 'Atelier ' + provider,
      status: 'idle', pinned: false, createdAt: now - 120_000, updatedAt: now - (index + 1) * 30_000,
      capabilities: {
        provider, platform: process.platform, authentication: 'subscription', protocolVersion: '2',
        providerVersion: index ? '0.99.0' : '2.1.3',
        features: index ? codexFeatures : {
          conversation: { ...supported, verified: 'native' },
          resume: { ...supported, verified: 'none' },
          localQueue: supported,
          hooks: { ...supported, authorized: false, enabled: false, reason: 'private-policy' },
          appsAndPlugins: { ...supported, availability: 'experimental' },
          steering: { ...supported, availability: 'unavailable', enabled: false, authorized: false, implemented: false }
        }
      }
    }))
    const readiness = threads.map(({ provider }) => ({
      provider, command: provider, status: 'ready', version: provider === 'claude' ? '2.1.4' : '0.99.0'
    }))
    const forbidden = ['thread:create', 'thread:send', 'thread:steer', 'thread:side-open', 'thread:side-send',
      'thread:command', 'thread:chat-create', 'agent-account:login', 'agent-account:logout']
    for (const channel of forbidden) {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, () => {
        checks.blocked.push(channel)
        throw Error('Unexpected write in read-only capability check')
      })
    }
    for (const channel of ['thread:list', 'thread:read', 'thread:models', 'thread:commands', 'thread:provider-models',
      'agent:get-readiness', 'agent:discover', 'agent:list', 'agent-account:read']) ipcMain.removeHandler(channel)
    ipcMain.handle('agent:list', () => readiness.map(({ provider }) => ({
      provider, agentProfileId: 'builtin-' + provider, name: provider === 'claude' ? 'Claude Code' : 'Codex',
      command: provider, commandTemplate: '{{task}}', isBuiltin: true
    })))
    ipcMain.handle('agent:get-readiness', () => readiness)
    ipcMain.handle('agent:discover', () => readiness)
    ipcMain.handle('thread:list', () => threads)
    ipcMain.handle('thread:read', (_event, id) => {
      const thread = threads.find(item => item.id === id)
      if (!thread) throw Error('Unknown sample')
      return { thread, events: [], turns: [] }
    })
    ipcMain.handle('agent-account:read', (_event, context) => {
      if (context.threadId) checks.auth.push(context.threadId)
      return { provider: context.provider, scopeId: 'sample-scope-' + context.provider,
        state: 'connected', method: 'subscription', accountLabel: 'private-account', checkedAt: now - 15_000 }
    })
    const models = (id: string) => ({ models: [{ id, label: id, description: 'private-description', efforts: [] }] })
    ipcMain.handle('thread:models', (_event, id, refresh) => {
      if (refresh) checks.catalogs.push('models/' + id)
      return models(id === 'sample-claude' ? 'sonnet-sample' : 'codex-sample')
    })
    ipcMain.handle('thread:provider-models', (_event, provider, _root, refresh) => {
      if (refresh) checks.catalogs.push('general/' + provider)
      return models('general-sample')
    })
    let failOnce = true
    ipcMain.handle('thread:commands', (_event, id, refresh) => {
      if (refresh) checks.catalogs.push('commands/' + id)
      if (refresh && id === 'sample-codex' && failOnce) {
        failOnce = false
        throw Error('private-catalog-error')
      }
      return { commands: [{ name: id === 'sample-claude' ? 'compact' : 'review',
        source: id === 'sample-claude' ? 'claude' : 'codex', execution: 'conversation', description: 'private-description' }] }
    })
  }, { rootPath, now: FIXED_NOW })
}

function checks(app: ElectronApplication) {
  return app.evaluate(() => (globalThis as typeof globalThis & {
    capabilityChecks: Checks
  }).capabilityChecks)
}

test.describe('Settings › Agents · capability center', () => {
  test.describe.configure({ mode: 'default' })
  for (const locale of ['pt-BR', 'en-US'] as const) for (const appearance of ['light', 'dark'] as const) {
    test(`${locale} · ${appearance} · desktop and narrow window`, async () => {
      test.setTimeout(120_000)
      const pt = locale === 'pt-BR'
      const { app, page, root, workspaceRoot } = await launchApp({
        locale, env: { OXESPACE_E2E_MOCK_NATIVE: '1', OXESPACE_DISABLE_AUTO_UPDATE: '1' }
      })
      try {
        expect(await app.evaluate(({ app }) => [app.getPath('userData'), process.env.OXESPACE_DB_PATH,
          process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME, process.env.OXESPACE_E2E_MOCK_NATIVE]))
          .toEqual([join(root, 'user-data'), join(root, 'oxespace.sqlite3'), join(realpathSync.native(root), 'claude-config'), join(realpathSync.native(root), 'codex-home'), '1'])
        await openDemoWorkspace(page, workspaceRoot)
        await registerThreadProject(app, page, workspaceRoot)
        await installResponses(app, workspaceRoot)
        // Reload through the fixture after registration so startup reads the seeded catalog.
        await setAppearance(page, appearance)
        await layoutAtWidth(app, page, 1280, 900)
        await expect(page.locator('html')).toHaveAttribute('lang', pt ? 'pt-BR' : 'en')
        await expect(page.locator('html')).toHaveAttribute('data-mode', appearance)
        await modeButton(page, 'thread').click()
        await expect.poll(async () => (await checks(app)).auth).toContain('sample-claude')
        const initial = await checks(app)
        await openSettings(page, pt ? 'Abrir configurações' : 'Open settings')
        const settings = page.getByRole('dialog', { name: pt ? 'Configurações' : 'Settings', exact: true })
        const categories = settings.getByRole('navigation', { name: pt ? 'Categorias das configurações' : 'Settings categories' })
        await categories.getByRole('button', { name: pt ? /^Agentes/ : /^Agents/ }).first().press('Enter')
        const center = settings.getByRole('region', { name: pt ? 'Central de capacidades' : 'Capability center', exact: true })
        const provider = center.getByRole('combobox', { name: pt ? 'Provedor do OxeChat' : 'OxeChat provider' })
        const refresh = center.getByRole('button', { name: pt ? 'Atualizar catálogos' : 'Refresh catalogs', exact: true })
        const evidence = center.getByRole('button', { name: pt ? /^Capacidades e evidências/ : /^Capabilities and evidence/ })
        const models = center.getByRole('button', { name: pt ? /^Modelos ·/ : /^Models ·/ })
        const commands = center.getByRole('button', { name: pt ? /^Comandos ·/ : /^Commands ·/ })
        const capture = async (target: Locator, name: string) => {
          await page.mouse.move(0, 0)
          await page.evaluate(async () => { await document.fonts.ready })
          await target.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
          await expect(target).toBeInViewport()
          await expect(center).not.toContainText(/private-|capcenter\./)
          for (const area of [center, settings.locator('.settings-center-content')]) {
            expect(await area.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
          }
          await captureProviderWindow(app, page, `capcenter-${locale}-${appearance}-${name}`)
        }

        await expect(provider).toHaveValue('claude')
        await expect(center.getByText('2.1.4', { exact: true })).toBeVisible()
        await expect(center.getByText(pt ? 'Conta conectada · Assinatura' : 'Signed in · Subscription')).toBeVisible()
        await expect(models).toContainText(pt ? 'Não verificado' : 'Not verified')
        await provider.press('Tab')
        await expect(evidence).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(evidence).toHaveAttribute('aria-expanded', 'true')
        for (const state of pt
          ? ['Nativo / verificado', 'Implementado no app', 'Experimental', 'Requer configuração', 'Indisponível', 'Não verificado']
          : ['Native / verified', 'Implemented in the app', 'Experimental', 'Requires configuration', 'Unavailable', 'Not verified']) {
          await expect(center.getByRole('listitem').getByText(state, { exact: true })).toBeVisible()
        }
        await capture(evidence, 'evidence')
        await evidence.press('Space')
        await expect(evidence).toHaveAttribute('aria-expanded', 'false')
        const before = await checks(app)
        expect(before.catalogs).toEqual(initial.catalogs)
        await page.keyboard.press('Tab')
        await expect(refresh).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(center.getByRole('status')).toHaveText(pt ? 'Catálogos atualizados' : 'Catalogs updated')
        await expect(refresh).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(models).toBeFocused()
        await page.keyboard.press('Space')
        await page.keyboard.press('Tab')
        await expect(commands).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(center.getByText('sonnet-sample', { exact: true })).toBeVisible()
        await expect(center.getByText('/compact', { exact: true })).toBeVisible()
        await expect(center.locator('time').last()).toHaveAttribute('datetime', new Date(FIXED_NOW).toISOString())
        await capture(refresh, 'catalogs')

        await layoutAtWidth(app, page, 640, 840)
        await expect(provider).toHaveValue('claude')
        await capture(models, 'narrow')
        await provider.press('ArrowDown')
        await expect(provider).toHaveValue('codex')
        await expect(center).not.toContainText(/sonnet-sample|\/compact|2\.1\.4/)
        await refresh.press('Enter')
        await expect(commands).toContainText(pt ? 'Falha na consulta' : 'Check failed')
        await models.press('Space')
        await expect(center.getByText('codex-sample', { exact: true })).toBeVisible()
        await capture(refresh, 'partial')
        await refresh.press('Enter')
        await expect(commands).toContainText('· 1')
        await commands.press('Space')
        await expect(center.getByText('/review', { exact: true })).toBeVisible()
        await provider.press('ArrowDown')
        await expect(provider).toHaveValue('antigravity')
        await expect(center.getByText(pt ? 'Nenhuma conversa visível' : 'No visible conversation')).toBeVisible()
        await refresh.press('Enter')
        await expect(models).toContainText('· 1')
        await expect(commands).toContainText(pt ? 'Indisponível' : 'Unavailable')
        await models.press('Enter')
        await expect(center.getByText('general-sample', { exact: true })).toBeVisible()
        await expect(center).not.toContainText(/codex-sample|\/review|private-/)
        const after = await checks(app)
        expect(after.blocked).toEqual([])
        expect(after.auth).toEqual(initial.auth)
        expect(after.catalogs.slice(before.catalogs.length).sort()).toEqual([
          'models/sample-claude', 'commands/sample-claude',
          'models/sample-codex', 'commands/sample-codex',
          'models/sample-codex', 'commands/sample-codex', 'general/antigravity'
        ].sort())
      } finally {
        await app.close()
      }
    })
  }
})
