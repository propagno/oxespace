import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp } from './helpers/launch'
import { factoryPlan } from '../tests/fixtures/factory'
import { removeTempDir } from '../tests/helpers/removeTempDir'
import { exerciseReservations, inputs } from './helpers/factory-reservations'
import { modeButton } from './helpers/modes'
import { factoryTestEnv } from './helpers/factory-test-env'

test('signed-in Chat-only Factory builds and reviews a local reservation application', async () => {
  test.skip(process.env.OXE_FACTORY_LIVE !== 'codex' || process.env.OXE_FACTORY_RESERVATIONS !== '1',
    'Explicit opt-in required for Codex coordinator and up to six worker sessions')
  test.setTimeout(1_500_000)
  const output = mkdtempSync(join(tmpdir(), 'factory-reservations-'))
  console.log('Reservation artifact', output)
  const { app, page, root, workspaceRoot } = await launchApp({ liveAccount: true, realClock: true, locale: 'en', env: factoryTestEnv })
  let coordinator: string | undefined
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
    for (const file of inputs) copyFileSync(join('tests', 'fixtures', 'factory-reservations', file), join(workspaceRoot, file))
    git('add', '--', ...inputs)
    git('commit', '-qm', 'acceptance tests for stock reservations')
    const baseSha = git('rev-parse', 'HEAD')
    const before = git('status', '--porcelain')
    const draft = structuredClone(factoryPlan)
    draft.baseSha = baseSha
    draft.title = 'Offline inventory reservations'
    draft.roles = draft.roles.filter(r => r.id !== 'security')
    draft.nodes = draft.nodes.filter(n => n.id !== 'security')
    const check = draft.nodes.find(n => n.kind === 'check')!
    check.id = 'diff'
    check.label = 'git diff --check'
    check.check = 'git-diff'
    draft.nodes.find(n => n.kind === 'gate')!.dependsOn = [check.id, 'code', 'architecture']
    for (const role of draft.roles) {
      role.inputs = ['README.md', 'acceptance.mjs']
      role.rationale = 'Independent stock reservation implementation and review'
      role.acceptance = ['Respect README.md. The external harness runs acceptance.mjs against the exact commit. Do not execute scripts, Node, tests or install packages. Submit a review report with delegation_update.']
      if (role.id === 'author') {
        role.responsibility = 'Read README.md and acceptance.mjs. Implement stock.ts only with apply_patch. Commit with exactly git add stock.ts && git commit -m stock without flags or additional commands. Check status separately. Submit for review. For correction repair the reported issue.'
        role.deliverable = 'Committed stock.ts'
      } else if (role.executor === 'agent') {
        role.responsibility = 'Read README.md, stock.ts and acceptance.mjs. No edits or script execution. Report PASS or FAIL alone on first line then concise reasoning. Focus on ' +
          (role.id === 'code' ? 'validation, contract, state transitions and exact replay.' : 'SQLite transaction safety, concurrency and durability.')
        role.deliverable = 'Independent verdict'
      }
    }
    const { id, workspaceId, plan } = await page.evaluate(async ({ rootPath, draft }) => {
      const api = window.oxe
      const project = await api.thread!.addProject(rootPath)
      const workspaceId = 'thread:' + project.projectId
      const entry = (await api.factory.projects!()).find(p => p.workspaceId === workspaceId)
      if (!entry || entry.codeId) throw Error('Expected Chat-only project')
      await api.delegation.configure(workspaceId, true)
      const { thread } = await api.thread!.create({ projectId: project.projectId, rootPath, provider: 'codex', access: 'workspace-write' })
      if (thread.workspaceId !== workspaceId || thread.rootPath !== rootPath) throw Error('Invalid coordinator root')
      const codex = (await api.agent.list()).find(p => p.provider === 'codex')!
      const reviewer = await api.agent.create({ name: 'Inventory reviewer', provider: 'custom', parentProvider: 'codex',
        command: codex.command, commandTemplate: codex.commandTemplate })
      for (const role of draft.roles) {
        if (role.executor !== 'agent') continue
        const profile = role.id === 'author' ? codex : reviewer
        Object.assign(role, { provider: 'codex', agentProfileId: profile.agentProfileId, model: profile.model || 'default' })
      }
      return { id: thread.id, workspaceId, plan: draft }
    }, { rootPath: workspaceRoot, draft })
    coordinator = id
    expect(plan.baseSha).toBe(git('rev-parse', '--verify', 'refs/heads/main^{commit}'))
    const prompt = 'Use only internal OXESpace MCP. No shell, files, delegation or execution. ' +
      'Call oxespace_tools_search with query factory and includeExternal false. Call oxespace_factory actions capabilities and recommendations ' +
      'with objective "Offline inventory reservations" for recommendations. Call oxespace_factory_plan validate then propose ' +
      'with requestId stock-001 for propose only. Use this exact plan object unchanged for both: ' + JSON.stringify(plan) +
      '. Then call oxespace_factory_control request_decision with requestId stock-002 and returned runId, expectedRevision and planRevision. Stop there. Reply only DONE or error code.'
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
    }, { timeout: 320_000, intervals: [1000] }).toBe(true)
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
    await exerciseReservations(page, id, runs.items[0], plan, git, workspaceRoot, output)
  } catch (error) {
    console.log('Reservation failure', error instanceof Error ? error.message.split('\n')[0].slice(0,120) : 'unknown')
    if (coordinator) await page.evaluate(async id => {
      if ((await window.oxe.thread!.read(id)).turns?.at(-1)?.status === 'running') await window.oxe.thread!.interrupt(id)
    }, coordinator).catch(() => undefined)
    throw error
  } finally {
    try { await app.close() } finally { removeTempDir(root) }
  }
})
