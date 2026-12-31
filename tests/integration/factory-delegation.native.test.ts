// @vitest-environment node
import { expect, test, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { removeTempDir } from '../helpers/removeTempDir'
import { openInMemoryDatabase } from '../../electron/main/db'
import { WorkspaceService } from '../../electron/main/services/workspace.service'
import { ExecutionRegistry } from '../../electron/main/services/execution-registry'
import { DelegationService, type DelegationDependencies } from '../../electron/main/services/delegation.service'
import { FactoryService } from '../../electron/main/services/factory/service'
import { identityResolver, factoryBootstrap } from '../../electron/main/services/factory/identity'
import { ThreadDelegationHost } from '../../electron/main/services/delegation/thread-delegation-host'
import type { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import { factoryTools } from '../../electron/main/mcp-internal/factory-tools'
import type { ToolContext } from '../../electron/main/mcp-internal/tool-registry'
import type { FactorySnapshot } from '../../shared/types/factory'
import { factoryPlan } from '../fixtures/factory'

test.each([[false, false], [true, false], [true, true]])('MCP through Delegation launches once per role at the right SHA, reconnect=%s, chatOnly=%s', async (reconnect, chatOnly) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oxe-factory-delegate-')))
  const root = join(dir, 'repo')
  mkdirSync(root)
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Factory', '-c',
    'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=' + join(dir, 'empty-hooks'), ...args],
  { cwd, encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim()
  git(root, 'init', '-b', 'main')
  git(root, 'commit', '--allow-empty', '-m', 'base')
  const db = openInMemoryDatabase()
  const workspace = new WorkspaceService(db)
  const projectId = randomUUID()
  const ws = chatOnly ? { id: 'thread:' + projectId } : workspace.create({ rootPath: root, layout: '1x1', autoStart: false })
  const executions = new ExecutionRegistry({ db })
  const owner = { kind: 'thread' as const, id: randomUUID() }
  db.prepare('INSERT INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)')
    .run(projectId, projectId, root, 'Test')
  db.prepare('INSERT INTO thread_project_contexts(project_id, root_path) VALUES (?, ?)').run(projectId, root)
  executions.register({ owner, workspaceId: 'thread:' + projectId, cwd: root, access: 'workspace-write' })
  const origin = executions.forOwner(owner)!
  const profiles = { list: () => ['author', 'code'].map(agentProfileId => ({ agentProfileId, provider: 'codex', model: 'test-model' })) }
  const resolve = identityResolver(profiles, { get: () => ({
    slug: 'orders', mode: 'default', workspaceScope: 'active', provider: 'codex', brief: 'Preserve offline order IDs.',
    skills: [{ slug: 'dedupe', body: 'Check idempotency keys.' }], memory: { notes: ['PRIVATE_TEST_MARKER'] }
  } as never) })
  const threads = new Map<string, { id: string; rootPath: string; nativeSessionId?: string }>()
  const start = vi.fn(async (id: string, prompt: string) => {
    const current = threads.get(id)!
    executions.register({ owner: { kind: 'thread', id }, workspaceId: ws.id, cwd: current.rootPath })
    current.nativeSessionId = randomUUID()
    expect(prompt).not.toContain('PRIVATE_TEST_MARKER')
  })
  const manager = {
    create: (input: { rootPath: string }) => {
      const thread = { ...input, id: randomUUID(), status: 'idle', queue: [] }
      threads.set(thread.id, thread)
      return { thread, events: [] }
    },
    configure: async () => {}, read: (id: string) => ({ thread: threads.get(id), events: [] }), send: start
  } as unknown as ThreadManager
  const deps: DelegationDependencies = { workspace, executions, validateAgent: () => {}, stop: () => {}, changed: () => {},
    launch: async () => { throw Error('unexpected pane') },
    threadHost: new ThreadDelegationHost(Promise.resolve(manager), executions, () => 'codex', undefined, undefined,
      async task => factoryBootstrap(db, resolve, task)),
    git: { createWorktree: async (input: { path: string; branch: string; baseRef: string }) => {
      git(root, 'worktree', 'add', '-b', input.branch, input.path, input.baseRef)
      return {}
    } } as unknown as DelegationDependencies['git'] }
  const delegation = new DelegationService(db, deps)
  const factory = new FactoryService(db, () => true, () => {}, resolve)
  factory.enable()
  const ctx = { workspaceId: origin.workspaceId, workspaceServ: workspace, factory, delegation, executions, db,
    executionId: origin.id, executionToken: origin.token } as unknown as ToolContext
  const call = async (index: number, action: string, args: object) => {
    const result = await factoryTools[index].handler({ action, ...args }, ctx)
    const body = JSON.parse(String(result.content[0].text))
    expect(body.ok, body.message).toBe(true)
    return body.result
  }
  try {
    await delegation.configure(ws.id, true)
    expect((await call(0, 'capabilities', {})).workspaceId).toBe(ws.id)
    const plan = structuredClone(factoryPlan)
    plan.roles = plan.roles.filter(r => !['security', 'architecture'].includes(r.id))
    plan.roles[0].persona = 'personal:orders'
    plan.roles[0].skills = ['dedupe']
    plan.baseSha = git(root, 'rev-parse', 'HEAD')
    plan.nodes = plan.nodes.filter(n => !['security', 'architecture'].includes(n.id))
    plan.nodes.find(n => n.kind === 'gate')!.dependsOn = ['reconnect', 'code']
    plan.nodes.find(n => n.kind === 'check')!.check = 'git-diff'
    if (chatOnly) {
      const advice = await call(0, 'recommendations', { objective: 'Offline inventory' })
      expect(advice.base).toEqual({ baseRef: plan.baseRef, baseSha: plan.baseSha })
      const stale = await factoryTools[1].handler({ action: 'validate', plan: { ...plan, baseSha: 'a'.repeat(40) } }, ctx)
      expect(JSON.parse(String(stale.content[0].text))).toMatchObject({ ok: false, message: 'BASE_CHANGED' })
      expect((await call(1, 'validate', { plan })).baseStatus).toBe('verified')
      expect(db.prepare('SELECT count(*) AS n FROM factory_runs').get()).toEqual({ n: 0 })
    }
    const { runId } = await call(1, 'propose', { requestId: 'draft', plan })
    const key = { workspaceId: ws.id, runId }
    const human = { workspaceId: ws.id, root, owner: 'renderer', user: true }
    const read = () => factory.call(human, 'get', key) as FactorySnapshot
    await call(2, 'request_decision', { runId, requestId: 'ask', expectedRevision: 1, planRevision: 1 })
    factory.call(human, 'command', { ...key, action: 'approve', requestId: 'grant', expectedRevision: 2, planRevision: 1 })
    const request = { runId, requestId: 'start', expectedRevision: 3, planRevision: 1 }
    const a = await call(2, 'start', request)
    expect(await call(2, 'start', request)).toEqual(a)
    const handled = new Set<string>()
    let reconnected = false
    const deadline = Date.now() + 90000
    let commit = ''
    while (Date.now() < deadline) {
      const run = read()
      if (run.state === 'awaiting_merge') break
      expect(['blocked', 'interrupted', 'failed'], JSON.stringify(run.queue)).not.toContain(run.state)
      for (const node of run.nodes) {
        if (!node.taskId || handled.has(node.taskId)) continue
        const task = delegation.get(node.taskId)
        if (task.state === 'failed') throw Error('Delegation failed during test provisioning')
        if (!task.destinationExecutionId || !task.destinationThreadId) continue
        const child = executions.forOwner({ kind: 'thread', id: task.destinationThreadId })!
        if (task.state === 'starting') await delegation.update(child, task.id, 'accepted', 'Starting the approved assignment.')
        if (delegation.get(task.id).state !== 'accepted') continue
        if (reconnect && !reconnected) {
          executions.endOwner(owner)
          await vi.waitFor(() => expect(read().state).toBe('interrupted'), { timeout: 15000 })
          expect(read().queue.reasonCode).toBe('AUTHORITY_REQUIRED')
          expect(() => executions.authenticate(origin.id, origin.token, origin.workspaceId)).toThrow()
          executions.register({ owner, workspaceId: origin.workspaceId, cwd: root, access: 'workspace-write' })
          const session = executions.forOwner(owner)!
          expect(session.id).not.toBe(origin.id)
          Object.assign(ctx, { executionId: session.id, executionToken: session.token })
          const resume = { runId, requestId: 'resume', expectedRevision: read().revision, planRevision: 1 }
          const receipt = await call(2, 'resume', resume)
          expect(await call(2, 'resume', resume)).toEqual(receipt)
          await vi.waitFor(() => expect(delegation.get(task.id).originExecutionId).toBe(session.id), { timeout: 10000 })
          expect(start).toHaveBeenCalledTimes(1)
          reconnected = true
        }
        if (node.kind === 'implement') {
          writeFileSync(join(task.path, 'orders'), 'unique\n')
          git(task.path, 'add', 'orders')
          git(task.path, 'commit', '-m', 'orders')
          commit = git(task.path, 'rev-parse', 'HEAD')
        } else expect(git(task.path, 'rev-parse', 'HEAD')).toBe(commit)
        await delegation.update(child, task.id, 'review', 'PASS\nVerified in the isolated checkout.')
        await delegation.control(ws.id, task.id, 'approve')
        handled.add(task.id)
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    expect(read().state, read().queue.reasonCode).toBe('awaiting_merge')
    expect(read().gates[0]).toMatchObject({ state: 'passed', approved: 2, candidateSha: commit })
    expect(start).toHaveBeenCalledTimes(2)
    expect(reconnected).toBe(reconnect)
    expect(start.mock.calls[0][1]).toContain('Preserve offline order IDs.')
    expect(start.mock.calls[0][1]).toContain('Check idempotency keys.')
    expect(start.mock.calls[1][1]).not.toContain('Preserve offline order IDs.')
    expect(git(root, 'rev-parse', 'HEAD')).toBe(plan.baseSha)
    expect(git(root, 'status', '--short')).toBe('')
  } finally {
    await factory.stop()
    await delegation.stop()
    db.close()
    removeTempDir(dir)
  }
}, 120000)
