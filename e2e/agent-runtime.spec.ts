import { expect, test } from '@playwright/test'
import { isAbsolute, join, relative, sep } from 'node:path'
import { realpathSync, writeFileSync } from 'node:fs'
import { launchReal, quitReal, realProfile } from './acceptance/real-app'
import { removeTempDir } from '../tests/helpers/removeTempDir'

test('Agent picker changes one direct conversation through native IPC and restores it after restart', async () => {
  test.setTimeout(150_000)
  const fixture = realProfile('agent-runtime', { OXESPACE_LOCALE: 'en-US' })
  const home = fixture.root
  Object.assign(fixture.env, { HOME: home, USERPROFILE: home })
  const cli = process.execPath
  const status = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'agent@example.invalid' })
  // The native transport deliberately refuses shell scripts on Windows. Node resolves "auth" under the isolated cwd.
  const auth = "if(process.argv[2]==='status') console.log(" + JSON.stringify(status) + ")"
  writeFileSync(join(home, 'auth'), auth)
  test.info().annotations.push({ type: 'auth', description: 'Synthetic subscription, no model invocation' })
  await run().finally(() => removeTempDir(home))

  async function run() {
    const { app, page } = await launchReal(fixture)
    let id: string
    try {
      expect(await app.evaluate((_, expected) => process.getBuiltinModule('os').homedir() === expected, home)).toBe(true)
      const created = await page.evaluate(async command => {
        const api = window.oxe
        const claude = (await api.agent.list()).find(p => p.provider === 'claude' && !p.parentProvider)!
        await api.agent.update(claude.agentProfileId, { command })
        const agent = await api.oxeAgents!.create({ name: 'Continuity Fixture', provider: 'codex', brief: 'Review short introductions.' })
        const projectId = 'oxeagent:' + agent.slug
        const one = await api.thread!.create({ projectId, provider: 'codex', access: 'read-only' })
        const two = await api.thread!.create({ projectId, provider: 'codex', access: 'read-only' })
        return { id: two.thread.id, untouched: one.thread.id, root: two.thread.rootPath }
      }, cli)
      id = created.id
      // The runner's temporary directory can use an 8.3 alias. Compare resolved path components.
      const inside = relative(realpathSync.native(join(home, '.oxespace')), realpathSync.native(created.root))
      expect(inside).not.toBe('')
      expect(isAbsolute(inside)).toBe(false)
      expect(inside.split(sep)).not.toContain('..')
      writeFileSync(join(created.root, 'auth'), auth)
      await page.reload()
      await page.locator('button[data-app-mode="agent"]').click()
      await page.locator('.agent-row').filter({ hasText: 'Continuity Fixture' }).first().click()
      const picker = page.locator('button[title*="Conversation provider"]').filter({ hasText: /Codex/i })
      await picker.click()
      await page.locator('.agent-choices .agent-row').filter({ hasText: 'Claude' }).first().click()
      await page.getByRole('button', { name: 'Review switch' }).click()
      await expect(page.getByRole('dialog').last()).toContainText('Share and switch', { timeout: 12_000 })
      await page.getByRole('button', { name: 'Share and switch' }).click()
      await expect(page.locator('button[title*="Conversation provider"]').filter({ hasText: /Claude/i })).toBeVisible()
      const states = await page.evaluate(async ({ id, untouched }) => Promise.all([id, untouched].map(conversationId =>
        window.oxe.agentRuntime!.getRuntime({ kind: 'direct', conversationId }))), created)
      expect(states.map(s => s.active.provider)).toEqual(['claude', 'codex'])
      const opening = page.getByTestId('standalone-agent-empty')
      await expect(opening.getByText('Review the opening of the script')).toBeVisible()
      await expect(opening).not.toContainText('technical priorities')
      await expect(page.locator('.agent-bar')).not.toContainText('codex')
      await page.screenshot({ path: test.info().outputPath('agent-runtime.png') })
    } finally { await quitReal(app) }
    const reopened = await launchReal(fixture, 'agent')
    try {
      const state = await reopened.page.evaluate(conversationId => window.oxe.agentRuntime!.getRuntime({ kind: 'direct', conversationId }), id)
      expect(state).toMatchObject({ phase: 'ready', active: { provider: 'claude' } })
    } finally { await quitReal(reopened.app) }
  }
})
