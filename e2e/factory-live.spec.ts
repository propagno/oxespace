import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { launchApp } from './helpers/launch'
import { factoryPlan } from '../tests/fixtures/factory'
import { removeTempDir } from '../tests/helpers/removeTempDir'
import { exerciseWorkers } from './helpers/factory-workers'
import { modeButton } from './helpers/modes'

test('signed-in Codex discovers Factory and submits a draft through MCP', async () => {
  test.skip(process.env.OXE_FACTORY_LIVE !== 'codex', 'Requires opt-in to Codex inference')
  const workers = process.env.OXE_FACTORY_WORKERS === '1'
  test.setTimeout(workers ? 1_500_000 : 300_000)
  const profile = await launchApp({
    liveAccount: true, realClock: true, env: { OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DISABLE_AUTO_UPDATE: '1' }
  })
  const { app, page, root, workspaceRoot } = profile
  let active = profile
  let closing = false
  try {
    expect(await app.evaluate(({ app }) => [app.getPath('userData'), process.env.OXESPACE_DB_PATH]))
      .toEqual([join(root, 'user-data'), join(root, 'oxespace.sqlite3')])
    const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=NUL', ...args],
      { cwd: workspaceRoot, encoding: 'utf8' }).trim()
    git('init', '-q', '-b', 'main')
    git('config', 'user.email', 'test@example.invalid')
    git('config', 'user.name', 'Fixture')
    git('config', 'commit.gpgSign', 'false')
    git('config', 'core.hooksPath', join(root, 'disabled-hooks'))
    git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '--allow-empty', '-qm', 'base')
    const baseSha = git('rev-parse', 'HEAD')
    const before = git('status', '--porcelain')
    const { id, workspaceId, plan } = await page.evaluate(async ({ rootPath, draft, workers }) => {
      const api = window.oxe
      const ws = await api.workspace.create({ rootPath, layoutPreset: 1, autoStart: false })
      if (!('id' in ws)) throw Error('Missing test workspace')
      const project = await api.thread!.addProject(rootPath)
      await api.delegation.configure(ws.id, true)
      const { thread } = await api.thread!.create({ projectId: project.projectId, rootPath, provider: 'codex', access: 'workspace-write' })
      if (thread.rootPath !== rootPath || thread.provider !== 'codex') throw Error('Invalid test scope')
      const profiles = await api.agent.list()
      const codex = profiles.find(p => p.provider === 'codex')!
      const reviewer = workers && await api.agent.create({ name: 'Independent review', provider: 'custom', parentProvider: 'codex',
        command: codex.command, commandTemplate: codex.commandTemplate })
      if (workers) {
        draft.nodes.find(n => n.kind === 'check')!.check = 'git-diff'
        draft.roles[0].acceptance = ['Only orders.json committed, git status clean. Read the JSON directly. Do not run scripts, Node, Python or tests. The independent harness verifies the contents. Submit review via delegation_update immediately after git status.']
        draft.roles[0].responsibility = 'Commit only orders.json containing ["A"] initially. If correction exists replace it with ["A","B"]. Use exactly this single command for both attempts: git add orders.json && git commit -m orders. Never append or prepend commands, flags or verification. Run git status separately.'
        for (const role of draft.roles.slice(2)) role.responsibility = 'Read orders.json. Report PASS on first line only if ' +
          ({ code: 'it contains A', security: 'there are no duplicates', architecture: 'it contains B' } as Record<string, string>)[role.id] + ', otherwise FAIL on first line. No edits.'
      }
      for (const role of draft.roles) {
        if (role.executor !== 'agent') continue
        const provider = workers || role.id === 'author' ? 'codex' : 'claude'
        const profile = reviewer && role.id !== 'author' ? reviewer : profiles.find(p => p.provider === provider)
        if (!profile) throw Error('Missing built-in profile')
        Object.assign(role, { provider, agentProfileId: profile.agentProfileId, model: profile.model || 'default' })
      }
      return { id: thread.id, workspaceId: ws.id, plan: draft }
    }, { rootPath: workspaceRoot, draft: { ...factoryPlan, baseSha }, workers })
    const initial = workers ? await page.evaluate(async plan => {
      const reviewer = (await window.oxe.agent.list()).find(p => p.provider === 'claude')!
      for (const role of plan.roles.slice(2)) Object.assign(role, { provider: 'claude', agentProfileId: reviewer.agentProfileId, model: reviewer.model || 'default' })
      return plan
    }, { ...factoryPlan, baseSha, roles: factoryPlan.roles.map((r, i) => i ? r : { ...plan.roles[0], responsibility: r.responsibility }) }) : plan
    const prompt = 'Synthetic MCP contract test. Only use internal OXESpace MCP. No shell, files, delegation or execution. ' +
      'Call oxespace_tools_search with query factory and includeExternal false. Call oxespace_factory actions capabilities and recommendations ' +
      'with objective "Offline orders without duplication" for recommendations. Call oxespace_factory_plan validate then propose ' +
      'with requestId live-001 for propose only. Use this exact plan object for both: ' + JSON.stringify(initial) +
      '. Then call oxespace_factory_control request_decision with requestId live-002 and returned runId, expectedRevision and planRevision. Stop there. Reply only DONE or error code.'
    await page.reload()
    await modeButton(page, 'thread').click()
    await page.locator('[data-thread-row="' + id + '"] [data-list-item]').first().click()
    await page.locator('[data-ui="composer"] textarea:visible').last().waitFor()
    await page.evaluate(({ id, prompt }) => window.oxe.thread!.send(id, prompt), { id, prompt })
    const state = () => page.evaluate(async id => {
      const snapshot = await window.oxe.thread!.read(id)
      for (const request of snapshot.pendingRequests ?? []) {
        // This disposable workspace has no approved plan. Only answer the provider's
        // exact single-call prompts for discovery, planning and requesting a decision.
        if (request.kind !== 'elicitation' || request.nativeMethod !== 'mcpServer/elicitation/request' ||
          !/^mcp__oxespace-delegation__oxespace_factory(?:_plan|_control)?$/.test(request.toolName ?? '')) {
          await window.oxe.thread!.interrupt(id)
          throw Error('Unexpected provider prompt')
        }
        await window.oxe.thread!.respond!(id, request.id, { decision: 'accept', content: {} })
      }
      const tools = snapshot.events.flatMap(event => event.type === 'tool'
        ? [{ name: event.detail?.match(/oxespace_(?:factory\w*|tools_search)/)?.[0], state: event.state,
          code: event.output?.match(/"code"\s*:\s*"([A-Z_]+)"/)?.[1] }] : [])
      return { turn: snapshot.turns?.at(-1)?.status, tools, pending: snapshot.pendingRequests?.length ?? 0 }
    }, id)
    await expect.poll(async () => {
      const result = await state()
      return ['completed', 'failed', 'interrupted'].includes(result.turn ?? '')
    }, { timeout: 245_000, intervals: [1000] }).toBe(true)
    const result = await state()
    console.log('Factory live', JSON.stringify(result))
    expect(result.turn).toBe('completed')
    for (const name of ['oxespace_tools_search', 'oxespace_factory', 'oxespace_factory_plan', 'oxespace_factory_control'])
      expect(result.tools).toContainEqual(expect.objectContaining({ name, state: 'completed' }))
    const runs = await page.evaluate(workspaceId => window.oxe.factory.list({ workspaceId }), workspaceId)
    expect(runs.items.map(r => r.state)).toEqual(['awaiting_approval'])
    await page.getByRole('button', { name: 'Review plan', exact: true }).click({ timeout: 15000 })
    await expect(page.getByRole('dialog', { name: 'Factory' }).getByRole('heading', { name: plan.title })).toBeVisible()
    expect(git('rev-parse', 'HEAD')).toBe(baseSha)
    expect(git('status', '--porcelain')).toBe(before)
    expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1)
    if (workers) {
      const completed = await exerciseWorkers(page, id, runs.items[0], plan, git, workspaceRoot)
      const trees = git('worktree', 'list', '--porcelain')
      closing = true
      await app.close()
      active = await launchApp({ reopen: profile, realClock: true, env: { OXESPACE_E2E_MOCK_NATIVE: '0', OXESPACE_DISABLE_AUTO_UPDATE: '1' } })
      closing = false
      const recovered = await active.page.evaluate(key => window.oxe.factory.get(key), { workspaceId, runId: completed.runId })
      expect(recovered.state).toBe('interrupted')
      expect(recovered.queue.reasonCode).toBe('AUTHORITY_REQUIRED')
      expect(recovered.nodes.map(n => n.taskId)).toEqual(completed.nodes.map(n => n.taskId))
      expect(recovered.candidateSha).toBe(completed.candidateSha)
      expect(git('worktree', 'list', '--porcelain')).toBe(trees)
    }
  } catch (error) {
    console.log('Factory test failure', error instanceof Error ? error.message.split('\n')[0].slice(0, 160) : 'unknown')
    throw error
  } finally {
    if (!closing && active.app.process().exitCode === null) await active.app.close()
    removeTempDir(root)
  }
})
