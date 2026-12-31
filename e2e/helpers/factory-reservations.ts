import { expect, type Page } from '@playwright/test'
import { dirname, join, resolve } from 'node:path'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import type { FactoryPlan, FactorySnapshot } from '../../shared/types/factory'

type Git = (...args: string[]) => string
export const inputs = ['README.md', 'package.json', 'cli.mjs', 'acceptance.mjs']

function verifyApplication(git: Git, base: string, sha: string, output: string, root: string) {
  expect(git('diff', '--name-only', base, sha)).toBe('stock.ts')
  expect(git('ls-tree', sha, 'stock.ts')).toMatch(/^100644 blob /)
  const dir = join(output, sha)
  mkdirSync(dir)
  for (const file of [...inputs, 'stock.ts']) writeFileSync(join(dir, file), execFileSync('git', ['cat-file', 'blob', sha + ':' + file], { cwd: root, windowsHide: true }))
  const log = execFileSync(process.execPath, ['acceptance.mjs'], {
    cwd: dir, timeout: 120000, encoding: 'utf8', windowsHide: true, stdio: 'pipe',
    env: { SystemRoot: process.env.SystemRoot, TMP: process.env.TMP, TEMP: process.env.TEMP }
  })
  expect(log.match(/^PASS /gm)).toHaveLength(3)
  console.log('Verified application', sha, log.trim())
}

export async function exerciseReservations(page: Page, id: string, draft: FactorySnapshot, plan: FactoryPlan,
  git: Git, root: string, output: string) {
  const { workspaceId, runId, planRevision } = draft
  const read = () => page.evaluate(key => window.oxe.factory.get(key), { workspaceId, runId })
  expect(draft).toMatchObject({ ...plan, state: 'awaiting_approval' })
  expect(draft.nodes).toHaveLength(plan.nodes.length)
  expect(draft.roles).toHaveLength(plan.roles.length)
  expect(git('remote')).toBe('')
  const panel = page.getByRole('dialog', { name: 'Factory', exact: true })
  await panel.getByRole('button', { name: 'Approve plan', exact: true }).click()
  await expect(page.getByText('Plan approval grants no push, PR or merge rights.')).toBeVisible()
  await page.getByRole('button', { name: 'Approve plan', exact: true }).last().click()
  await expect.poll(async () => (await read()).queue.reasonCode).toBe('APPROVED')
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  const control = async (run: FactorySnapshot, action: string, args = {}) => {
    const call = { action, runId, planRevision, expectedRevision: run.revision, requestId: 'stock-' + action, ...args }
    const prompt = 'Call only oxespace_factory_control once with these exact arguments. No other actions. Reply DONE or error code. ' + JSON.stringify(call)
    await page.evaluate(({ id, prompt }) => window.oxe.thread!.send(id, prompt), { id, prompt })
  }
  await control(await read(), 'start')
  let status = ''
  let corrected = false
  const approved = new Set<string>()
  const verified = new Set<string>()
  const threads = new Map([[id, '']])
  const completed = new Set<string>()
  const end = Date.now() + 1_080_000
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
        expect(git('merge-base', '--is-ancestor', task.baseSha!, sha)).toBe('')
        verifyApplication(git, plan.baseSha, sha, output, root)
        verified.add(sha)
      } else {
        expect(sha).toBe(run.candidateSha)
        expect(verified.has(sha)).toBe(true)
        expect(task.lastReport?.trim().split(/\s/)[0]).toMatch(/^(PASS|FAIL)$/)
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
          const exact = ['git add stock.ts', 'git commit -m stock', 'git add stock.ts && git commit -m stock']
            .flatMap(cmd => [cmd, ...[shell, shell.replaceAll('\\\\', '\\')].flatMap(prefix =>
              [prefix + "'" + cmd + "'", prefix + '"' + cmd + '"'])])
          if (!exact.includes(request.command)) {
            await page.evaluate(({ thread, requestId }) => window.oxe.thread!.respond!(thread, requestId,
              { decision: 'cancel' }), { thread, requestId: request.id })
            throw Error('Command outside the test allowlist')
          }
          expect(dirname(realpathSync(path))).toBe(realpathSync(root + '-worktrees'))
          expect(realpathSync(resolve(path, git('-C', path, 'rev-parse', '--git-common-dir')))).toBe(realpathSync(join(root, '.git')))
          expect(git('-C', path, 'diff', '--cached', '--name-only').split('\n').every(f => !f || f === 'stock.ts')).toBe(true)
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
    if (run.state === 'blocked' && !corrected && run.queue.reasonCode === 'REQUIREMENT_FAILED') {
      const failure = run.evidence?.find(e => e.candidateSha === run.candidateSha && e.result === 'failed')
      if (!failure) throw Error('No failure evidence')
      corrected = true
      await control(run, 'request_correction', { nodeId: failure.nodeId, evidenceId: failure.id, candidateSha: run.candidateSha })
    } else if (run.state === 'awaiting_merge') {
      if (completed.size !== approved.size) continue
      expect(approved.size).toBe(corrected ? 6 : 3)
      expect(run.gates[0]).toMatchObject({ state: 'passed', approved: 3, required: 3 })
      expect(verified.has(run.candidateSha!)).toBe(true)
      expect(git('rev-parse', 'HEAD')).toBe(plan.baseSha)
      expect(git('remote')).toBe('')
      writeFileSync(join(output, 'receipt.json'), JSON.stringify({ baseSha: plan.baseSha, candidateSha: run.candidateSha,
        revision: run.revision, state: run.state, gates: run.gates, workersCompleted: completed.size,
        nodes: run.nodes.map(n => ({ id: n.id, state: n.state, attempt: n.attempt })) }, null, 2))
      return
    } else if (['failed', 'interrupted', 'cancelled'].includes(run.state) ||
      (run.state === 'blocked' && run.queue.reasonCode !== 'REQUIREMENT_FAILED')) throw Error(summary)
  }
  throw Error('Reservation worker deadline exceeded')
}
