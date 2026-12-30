import { expect, type Page } from '@playwright/test'
import { dirname, join, resolve } from 'node:path'
import { realpathSync } from 'node:fs'
import type { FactoryPlan, FactorySnapshot } from '../../shared/types/factory'

export async function exerciseWorkers(page: Page, id: string, draft: FactorySnapshot, plan: FactoryPlan,
  git: (...args: string[]) => string, root: string) {
  const { workspaceId, runId } = draft
  const key = { workspaceId, runId }
  const read = () => page.evaluate(key => window.oxe.factory.get(key), key)
  const revised = await page.evaluate(input => window.oxe.factory.command({ ...input, action: 'revise' }),
    { ...key, plan, expectedRevision: draft.revision, planRevision: draft.planRevision, requestId: 'test-revise' })
  const planRevision = revised.planRevision
  await page.evaluate(input => window.oxe.factory.command({ ...input, action: 'request_approval' }),
    { ...key, expectedRevision: revised.revision, planRevision, requestId: 'test-decision' })
  draft = await read()
  expect(draft).toMatchObject({ ...plan })
  expect(draft.nodes).toHaveLength(plan.nodes.length)
  expect(draft.roles).toHaveLength(plan.roles.length)
  expect(git('remote')).toBe('')
  const panel = page.getByRole('dialog', { name: 'Factory', exact: true })
  await expect(panel.getByText('Plan v' + planRevision, { exact: true })).toBeVisible()
  await panel.getByRole('button', { name: 'Approve plan', exact: true }).click()
  await expect(page.getByText('Plan approval grants no push, PR or merge rights.')).toBeVisible()
  await page.getByRole('button', { name: 'Approve plan', exact: true }).last().click()
  await expect.poll(async () => (await read()).queue.reasonCode).toBe('APPROVED')
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  const inspectGate = async (run: FactorySnapshot, score: number) => {
    await page.getByRole('button', { name: 'Factory', exact: true }).last().click({ timeout: 15000 })
    await panel.getByRole('button', { name: 'Track', exact: true }).click({ timeout: 15000 })
    await panel.getByRole('button', { name: 'Evidence', exact: true }).click()
    const gate = panel.getByText('local · ' + score + '/4')
    await expect(gate).toContainText(run.candidateSha!.slice(0, 9))
    await expect(panel.locator('[data-tone="' + run.state + '"]').first()).toBeVisible()
    await panel.screenshot({ path: 'test-results/factory-gate-' + score + '.png' })
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
  }
  const command = async (run: FactorySnapshot, action: string, args = {}) => {
    const call = { action, runId, planRevision, expectedRevision: run.revision, requestId: 'test-' + action, ...args }
    const prompt = 'Call only oxespace_factory_control once with these exact arguments. No other actions. Reply DONE or error code. ' + JSON.stringify(call)
    await page.evaluate(({ id, prompt }) => window.oxe.thread!.send(id, prompt), { id, prompt })
  }
  await command(await read(), 'start')
  let failedSha = ''
  let status = ''
  const end = Date.now() + 1_050_000
  const approved = new Set<string>()
  // A report may reach review before the worker finishes its final inbox read.
  const threads = new Map([[id, '']])
  const completed = new Set<string>()
  while (Date.now() < end) {
    await page.waitForTimeout(1500)
    const run = await read()
    const summary = [run.revision, run.state, run.queue.reasonCode, run.gates[0].approved,
      ...run.nodes.filter(n => n.taskId).map(n => n.id + '-' + n.state)].join(' ')
    if (summary !== status) console.log('Factory', status = summary)
    for (const node of run.nodes) {
      if (!node.taskId || approved.has(node.taskId)) continue
      const taskId = node.taskId
      const task = await page.evaluate(async input => (await window.oxe.delegation.details(input.workspaceId, input.taskId)).task,
        { workspaceId, taskId })
      if (task.destinationThreadId) threads.set(task.destinationThreadId, node.kind === 'implement' ? task.path : '')
      if (task.state !== 'review') continue
      const sha = git('-C', task.path, 'rev-parse', 'HEAD')
      expect(git('-C', task.path, 'status', '--porcelain')).toBe('')
      if (node.kind === 'implement') {
        expect(git('diff', '--name-only', task.baseSha, sha)).toBe('orders.json')
        expect(JSON.parse(git('show', sha + ':orders.json'))).toEqual(failedSha ? ['A', 'B'] : ['A'])
      } else {
        expect(sha).toBe(run.candidateSha)
        expect(task.lastReport?.trim().split(/\s/)[0]).toBe(node.id === 'architecture' && !failedSha ? 'FAIL' : 'PASS')
      }
      await page.evaluate(({ workspaceId, taskId }) => window.oxe.delegation.control(workspaceId, taskId, 'approve'), { workspaceId, taskId })
      approved.add(taskId)
      if (task.destinationThreadId) threads.set(task.destinationThreadId, '')
    }
    for (const [thread, path] of threads) {
      const { prompts, turn } = await page.evaluate(async thread => {
        const snapshot = await window.oxe.thread!.read(thread)
        return { prompts: snapshot.pendingRequests ?? [], turn: snapshot.turns?.at(-1)?.status }
      }, thread)
      if (thread !== id && !prompts.length && turn === 'completed') {
        completed.add(thread)
        threads.delete(thread)
      }
      if (turn === 'failed' || turn === 'interrupted') throw Error('Unexpected turn outcome ' + turn)
      for (const request of prompts) {
        const api = async () => page.evaluate(({ thread, requestId }) =>
          window.oxe.thread!.respond!(thread, requestId, { decision: 'accept' }), { thread, requestId: request.id })
        if (path && request.kind === 'approval' && request.nativeMethod === 'item/commandExecution/requestApproval' &&
          request.cwd === path && request.command && request.availableDecisions?.includes('accept')) {
          const shell = String.raw`"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command `
          const exact = ['git add orders.json', 'git commit -m orders', 'git add orders.json && git commit -m orders']
            .flatMap(cmd => [cmd, ...[shell, shell.replaceAll('\\\\', '\\')].flatMap(prefix =>
              [prefix + "'" + cmd + "'", prefix + '"' + cmd + '"'])])
          if (!exact.includes(request.command)) {
            await page.evaluate(({ thread, requestId }) => window.oxe.thread!.respond!(thread, requestId,
              { decision: 'cancel' }), { thread, requestId: request.id })
            throw Error('Command outside the test allowlist')
          }
          expect(dirname(realpathSync(path))).toBe(realpathSync(root + '-worktrees'))
          expect(realpathSync(resolve(path, git('-C', path, 'rev-parse', '--git-common-dir')))).toBe(realpathSync(join(root, '.git')))
          expect(git('-C', path, 'diff', '--cached', '--name-only').split('\n').every(f => !f || f === 'orders.json')).toBe(true)
          await api()
          continue
        }
        const allowed = thread === id ? /^oxespace_factory_control$/ : /^oxespace_delegation_(context|update|checkpoint|inbox|acknowledge)$/
        const prefix = 'mcp__oxespace-delegation__'
        if (request.kind !== 'elicitation' || !request.toolName?.startsWith(prefix) || !allowed.test(request.toolName.slice(prefix.length)))
          throw Error('Unexpected worker prompt ' + request.nativeMethod)
        await page.evaluate(({ thread, requestId }) => window.oxe.thread!.respond!(thread, requestId,
          { decision: 'accept', content: {} }), { thread, requestId: request.id })
      }
    }
    if (run.state === 'blocked' && !failedSha && run.queue.reasonCode === 'REQUIREMENT_FAILED') {
      expect(run.gates[0].approved).toBe(3)
      await inspectGate(run, 3)
      failedSha = run.candidateSha!
      const node = run.nodes.find(n => n.id === 'architecture')!
      await command(run, 'request_correction', { nodeId: node.id, evidenceId: node.evidenceIds[0], candidateSha: failedSha })
    } else if (run.state === 'awaiting_merge') {
      if (completed.size !== 8) continue
      await expect.poll(() => page.evaluate(async id => (await window.oxe.thread!.read(id)).turns?.at(-1)?.status, id)).toBe('completed')
      expect(run.gates[0].approved).toBe(4)
      await inspectGate(run, 4)
      expect(failedSha).toHaveLength(40)
      expect(run.candidateSha).not.toBe(failedSha)
      expect(git('merge-base', '--is-ancestor', failedSha, run.candidateSha!)).toBe('')
      console.log('Verified candidates', failedSha.slice(0, 10), run.candidateSha!.slice(0, 10))
      expect(approved.size).toBe(8)
      expect(git('rev-parse', 'HEAD')).toBe(plan.baseSha)
      return run
    } else if (['failed', 'interrupted', 'cancelled'].includes(run.state) ||
      (run.state === 'blocked' && run.queue.reasonCode !== 'REQUIREMENT_FAILED')) throw Error(summary)
  }
  throw Error('Worker deadline exceeded')
}
