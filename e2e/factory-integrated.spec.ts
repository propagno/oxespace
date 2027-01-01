import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { factoryTestEnv } from './helpers/factory-test-env'
import { launchApp } from './helpers/launch'
import { modeButton } from './helpers/modes'
import { removeTempDir } from '../tests/helpers/removeTempDir'
import { factoryPlan } from '../tests/fixtures/factory'

for (const locale of ['en', 'pt-BR']) test('Factory decisions through Chat and native IPC ' + locale, async () => {
  test.setTimeout(180_000)
  const pt = locale === 'pt-BR'
  const { app, page, root, workspaceRoot } = await launchApp({
    locale, realClock: true, appearance: pt ? 'dark' : 'light',
    env: factoryTestEnv
  })
  try {
    const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=NUL', ...args],
      { cwd: workspaceRoot, encoding: 'utf8' }).trim()
    git('init', '-q', '-b', 'main')
    git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '--allow-empty', '-qm', 'base')
    const baseSha = git('rev-parse', 'HEAD')
    const { workspaceId, id, name } = await page.evaluate(async ({ rootPath, chatOnly }) => {
      const api = window.oxe
      const ws = chatOnly ? undefined : await api.workspace.create({ rootPath, layoutPreset: 1, autoStart: false })
      if (ws && !('id' in ws)) throw Error('Expected isolated workspace')
      const { projectId } = await api.thread!.addProject(rootPath)
      const current = (await api.factory.projects!()).find(item => item.chatWorkspaceId === 'thread:' + projectId)
      if (!current || current.codeId !== ws?.id) throw Error('Unexpected Code binding')
      const { thread } = await api.thread!.create({ projectId, rootPath, provider: 'codex', access: 'workspace-write' })
      return { workspaceId: ws?.id ?? 'thread:' + projectId, id: thread.id, name: current.name }
    }, { rootPath: workspaceRoot, chatOnly: pt })
    await page.reload()
    await modeButton(page, 'thread').click()
    await page.getByRole('button', { name: (pt ? 'Nova conversa em ' : 'New conversation in ') + name, exact: true }).click()
    const opening = page.getByTestId('new-conversation')
    await opening.getByRole('button', { name: 'Factory', exact: true }).click()
    const initialPicker = page.getByRole('dialog', { name: 'Factory', exact: true }).locator('select').first()
    await expect(initialPicker).toHaveValue(workspaceId)
    await page.keyboard.press('Escape')
    await expect(initialPicker).toHaveCount(0)
    await page.locator('[data-thread-row="' + id + '"] [data-list-item]').first().click()
    const composer = page.locator('[data-ui="composer"] textarea:visible').last()
    await composer.fill('Offline orders')
    await page.getByRole('button', { name: 'Factory', exact: true }).click()
    const picker = page.getByRole('dialog', { name: 'Factory', exact: true }).locator('select').first()
    await expect(picker).toHaveValue(workspaceId)
    await expect(picker.locator('option:checked')).toHaveText(name)
    await page.keyboard.press('Escape')
    await expect(picker).toHaveCount(0)
    const { runId } = await page.evaluate(async ({ workspaceId, plan }) => {
      const profiles = await window.oxe.agent.list()
      for (const role of plan.roles) {
        if (role.executor !== 'agent') continue
        const provider = role.id === 'author' ? 'codex' : 'claude'
        const p = profiles.find(item => item.provider === provider)!
        Object.assign(role, { provider, agentProfileId: p.agentProfileId, model: p.model || 'default' })
      }
      return window.oxe.factory.command({ workspaceId, action: 'propose', requestId: 'test-proposal', plan })
    }, { workspaceId, plan: { ...factoryPlan, baseSha } })
    const key = { workspaceId, runId }
    const read = () => page.evaluate(key => window.oxe.factory.get(key), key)
    const review = page.getByRole('button', { name: pt ? 'Revisar plano' : 'Review plan', exact: true })
    await review.press('Enter', { timeout: 15000 })
    const panel = page.getByRole('dialog', { name: 'Factory', exact: true })
    await expect(panel.getByText(factoryPlan.title).first()).toBeVisible()
    await panel.getByRole('button', { name: pt ? 'Fluxo' : 'Flow', exact: true }).click()
    await panel.locator('[data-node="write"]').press('Space')
    await page.keyboard.press('Escape')
    await expect(panel.locator('[data-node="write"]')).toBeFocused()
    await page.screenshot({ path: test.info().outputPath('factory-flow.png') })
    await panel.getByRole('button', { name: pt ? 'Solicitar aprovação' : 'Request approval', exact: true }).click()
    await expect.poll(async () => (await read()).state).toBe('awaiting_approval')
    const approve = pt ? 'Aprovar plano' : 'Approve plan'
    await panel.getByRole('button', { name: approve, exact: true }).click()
    await expect(page.getByText(/push, PR (ou|or) merge/).last()).toBeVisible()
    await page.getByRole('button', { name: approve, exact: true }).last().click()
    await expect.poll(async () => (await read()).state).toBe('paused')
    expect((await read()).queue.reasonCode).toBe('APPROVED')
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(composer).toHaveValue('Offline orders')
    await page.reload()
    await page.waitForFunction(() => !!window.oxe?.factory)
    if (pt) {
      const matching = await page.evaluate(async rootPath => {
        const ws = await window.oxe.workspace.create({ rootPath, layoutPreset: 1, autoStart: false })
        if (!('id' in ws)) throw Error('Expected Code workspace')
        return (await window.oxe.factory.projects!()).filter(p => p.codeId === ws.id)
      }, workspaceRoot)
      expect(matching).toMatchObject([{ workspaceId, name }])
    }
    expect((await read()).revision).toBe(3)
    const events = await page.evaluate(key => window.oxe.factory.events(key), key)
    expect(events.items.map(e => e.kind)).toEqual(['plan.proposed', 'approval.requested', 'plan.approved'])
    expect(git('rev-parse', 'HEAD')).toBe(baseSha)
    expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1)
  } finally {
    try { await app.close() } finally { removeTempDir(root) }
  }
})
