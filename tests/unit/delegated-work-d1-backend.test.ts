import { afterEach, describe, expect, test, vi } from 'vitest'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { openInMemoryDatabase } from '../../electron/main/db'
import { WorkspaceService } from '../../electron/main/services/workspace.service'
import { ExecutionRegistry } from '../../electron/main/services/execution-registry'
import { DelegationService, type DelegationDependencies } from '../../electron/main/services/delegation.service'
import { DelegationRepository } from '../../electron/main/services/delegation/delegation.repository'
import { ThreadDelegationHost } from '../../electron/main/services/delegation/thread-delegation-host'
import { branchSlug, checkoutDirectoryName, renderDelegationBranch, validateExplicitBranchName } from '../../electron/main/services/delegation/delegation-branch'
import { ThreadPermissionStore } from '../../electron/main/services/conversation/thread-permissions'
import { ThreadPolicy } from '../../electron/main/services/conversation/thread-policy'
import { antigravityMcpServers, threadMcpArguments, threadToolList } from '../../electron/main/services/conversation/thread-mcp'
import { OXESPACE_BRIDGE_KEY, THREAD_READ_ONLY_MCP_TOOLS } from '../../electron/main/services/conversation/read-only-mcp-tools'
import { mainMessage, messageFromError } from '../../shared/messages'
import { MainMessageError } from '../../electron/main/ipc/main-message-error'
import { humanizeError } from '../../src/utils/humanizeError'
import { changeLanguage, i18n, initI18n } from '../../src/i18n'
import { loadDelegationPanel } from '../../src/components/Threads/threadCommandPanels'
import ptThread from '../../shared/locales/pt-BR/thread.json'
import type { DelegationTask } from '../../shared/types/delegation'
import type { GitHubWorktreeApi } from '../../shared/types/github'
import type { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import type { ConversationThread, ThreadRequest } from '../../shared/types/thread'
import { removeTempDir } from '../helpers/removeTempDir'

const exec = promisify(execFile)
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn()
}, 30000)

async function createGitRepo(dir: string, name: string): Promise<string> {
  const root = join(dir, name)
  await mkdir(root, { recursive: true })
  const git = async (...args: string[]) => (await exec('git', args, { cwd: root, windowsHide: true })).stdout.trim()
  await git('init')
  await writeFile(join(root, 'README.md'), `# ${name}\n`)
  await git('add', 'README.md')
  await git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'init')
  return root
}

async function createServiceFixture() {
  const dir = await mkdtemp(join(tmpdir(), 'oxe-d1-'))
  const repoA = await createGitRepo(dir, 'repo-a')
  const repoB = await createGitRepo(dir, 'repo-b')
  const db = openInMemoryDatabase()
  const workspace = new WorkspaceService(db)
  const wsA = workspace.create({ rootPath: repoA, layout: '1x1', autoStart: false })
  const wsB = workspace.create({ rootPath: repoB, layout: '1x1', autoStart: false })
  db.prepare('INSERT INTO thread_projects (id, identity, root_path, display_name, hidden, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 1, 1)')
    .run('proj-a', repoA, repoA, 'Repo A Chat')
  db.prepare('INSERT INTO thread_projects (id, identity, root_path, display_name, hidden, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 1, 1)')
    .run('proj-b', repoB, repoB, 'Repo B Chat')
  const executions = new ExecutionRegistry()
  executions.register({ paneId: wsA.panes[0].id, workspaceId: wsA.id, cwd: repoA })
  const originA = executions.forPane(wsA.panes[0].id)!
  const createWorktree = vi.fn(async (input: { rootPath: string; path: string; branch: string; createBranch?: boolean; baseRef?: string }) => {
    await exec('git', ['worktree', 'add', ...(input.createBranch ? ['-b', input.branch, input.path, input.baseRef!] : [input.path, input.branch])], { cwd: input.rootPath, windowsHide: true })
    return {} as never
  })
  const changed = vi.fn()
  const sendMessage = vi.fn(async () => {})
  const deps: DelegationDependencies = {
    workspace,
    executions,
    git: { createWorktree } as unknown as GitHubWorktreeApi,
    launch: vi.fn(async task => { executions.register({ paneId: task.paneId!, workspaceId: task.workspaceId, cwd: task.path }) }),
    stop: paneId => executions.end(paneId),
    changed,
    validateAgent: () => {},
    threadHost: {
      start: vi.fn(async (task: DelegationTask, persist?: (id: string) => void) => {
        persist?.('dest-thread-1')
        const env = executions.register({ owner: { kind: 'thread', id: 'dest-thread-1' }, workspaceId: task.workspaceId, cwd: task.path })
        return { threadId: 'dest-thread-1', executionId: env.OXESPACE_EXECUTION_ID, nativeSessionId: 'native-1', provider: 'codex' as const, generation: 1 }
      }),
      resume: vi.fn(),
      stop: vi.fn(async () => {}),
      sendMessage
    } as unknown as ThreadDelegationHost
  }
  const service = new DelegationService(db, deps)
  cleanup.push(async () => { await service.stop(); db.close(); removeTempDir(dir) })
  await service.configure(wsA.id, true)
  await service.configure(wsB.id, true)
  return { dir, repoA, repoB, db, workspace, wsA, wsB, executions, originA, changed, sendMessage, service }
}

describe('D1.1 — Unified OxeCode <-> OxeChat visibility & control via projectIdentity', () => {
  test('OxeCode and OxeChat on the same Git repository see and control the same delegations while unrelated projects are rejected', async () => {
    const f = await createServiceFixture()
    const created = await f.service.create(f.originA, {
      key: 'k1', agentProfileId: 'codex', objective: 'Add search filters',
      handoff: 'Keep filter state in URL', acceptance: 'Unit tests pass'
    })
    await vi.waitFor(() => expect(f.service.get(created.id).state).toBe('starting'), { timeout: 10000 })

    const codeStatus = await f.service.status(f.wsA.id)
    const chatStatus = await f.service.status('thread:proj-a')
    const unrelatedStatus = await f.service.status(f.wsB.id)

    expect(codeStatus.tasks.map(t => t.id)).toEqual([created.id])
    expect(chatStatus.tasks.map(t => t.id)).toEqual([created.id])
    expect(unrelatedStatus.tasks).toEqual([])

    // Unrelated workspace/project cannot control the task
    await expect(f.service.control(f.wsB.id, created.id, 'cancel')).rejects.toThrow('Only the origin workspace can control this task')
    await expect(f.service.control('thread:proj-b', created.id, 'cancel')).rejects.toThrow('Only the origin workspace can control this task')

    // OxeChat surface sharing the same Git projectIdentity CAN control the task
    await f.service.control('thread:proj-a', created.id, 'cancel')
    expect(f.service.get(created.id).state).toBe('cancelled')
  }, 20000)

  test('DelegationRepository.byProject deduplicates and paginates across project, originProjectId, and workspaceId', () => {
    const db = openInMemoryDatabase()
    cleanup.push(async () => { db.close() })
    const repo = new DelegationRepository(db)
    const mk = (id: string, overrides: Partial<DelegationTask> = {}): DelegationTask => ({
      id, schemaVersion: 2, key: `k-${id}`, agentProfileId: 'codex', objective: `Obj ${id}`,
      handoff: 'h', acceptance: 'a', mode: 'isolated-change', surface: 'thread',
      branchIntent: { strategy: 'generated' }, workspaceId: 'ws-code', originWorkspaceId: 'ws-code',
      project: 'git-proj-a', originProjectId: 'git-proj-a', originPaneId: 'pane-1',
      originExecutionId: `exec-${id}`, cwd: '/repo', path: `/wt/${id}`, branch: `oxe/${id}`,
      baseSha: 'abc', localChanges: '', state: 'starting', createdAt: 10, updatedAt: 10, ...overrides
    })
    repo.save(mk('t1'))
    repo.save(mk('t2', { workspaceId: 'ws-b', project: 'git-proj-b', originWorkspaceId: 'ws-code', originProjectId: 'git-proj-a' }))
    repo.save(mk('t3', { workspaceId: 'ws-other', originWorkspaceId: 'ws-other', project: 'git-proj-c', originProjectId: 'git-proj-c' }))

    const page1 = repo.byProject('git-proj-a', 'thread:proj-a', 1)
    expect(page1.tasks).toHaveLength(1)
    expect(page1.nextCursor).not.toBeNull()
    const page2 = repo.byProject('git-proj-a', 'thread:proj-a', 1, page1.nextCursor!)
    expect(page2.tasks).toHaveLength(1)
    expect(page2.nextCursor).toBeNull()
    expect(new Set([...page1.tasks, ...page2.tasks].map(t => t.id))).toEqual(new Set(['t1', 't2']))
  })
})

describe('D1.2 — Worker coordination auto-approval without loosening generic threads', () => {
  const WORKER_TOOLS = [
    'oxespace_delegation_context',
    'oxespace_delegation_update',
    'oxespace_delegation_checkpoint',
    'oxespace_delegation_inbox',
    'oxespace_delegation_acknowledge',
    'oxespace_delegation_message'
  ]

  test('ThreadPolicy auto-approves worker coordination tools only for active delegated worker threads and respects deny rules', () => {
    const db = openInMemoryDatabase()
    cleanup.push(async () => { db.close() })
    const workerThreadId = 'worker-thread-1'
    const genericThreadId = 'generic-thread-1'
    db.prepare('INSERT INTO delegations (id, origin_execution, request_key, workspace_id, payload) VALUES (?, ?, ?, ?, ?)')
      .run('task-w1', 'origin-1', 'k-w1', 'ws-1', JSON.stringify({
        id: 'task-w1', workspaceId: 'ws-1', project: 'p1', originPaneId: 'p', originExecutionId: 'origin-1',
        destinationThreadId: workerThreadId, cwd: '/repo', path: '/wt', branch: 'oxe/w1', baseSha: 'abc',
        localChanges: '', state: 'starting', createdAt: 1, updatedAt: 1
      }))
    const permissions = new ThreadPermissionStore(db)
    const rootPath = process.platform === 'win32' ? 'C:\\repo' : '/repo'
    const policy = new ThreadPolicy(permissions, () => rootPath, async () => {})

    for (const tool of WORKER_TOOLS) {
      const req: ThreadRequest = {
        id: `req-${tool}`, kind: 'approval', title: tool, toolName: `mcp__${OXESPACE_BRIDGE_KEY}__${tool}`, generation: 1
      }
      // Delegated worker thread -> auto-allowed
      expect(policy.evaluate(rootPath, req, 'workspace-write', workerThreadId)?.decision, tool).toBe('allow')
      // Generic thread -> still asks
      expect(policy.evaluate(rootPath, req, 'workspace-write', genericThreadId)?.decision, tool).toBe('ask')
      // Unrelated server with same tool name -> still asks even for worker thread
      const spoof: ThreadRequest = { ...req, toolName: `mcp__evil__${tool}` }
      expect(policy.evaluate(rootPath, spoof, 'workspace-write', workerThreadId)?.decision, tool).toBe('ask')
    }

    // Explicit user deny rule still blocks even for the delegated worker
    permissions.add({ projectRoot: rootPath, kind: 'tool', pattern: `${OXESPACE_BRIDGE_KEY}/oxespace_delegation_update`, decision: 'deny' })
    const deniedReq: ThreadRequest = {
      id: 'req-deny', kind: 'approval', title: 'update', toolName: `mcp__${OXESPACE_BRIDGE_KEY}__oxespace_delegation_update`, generation: 1
    }
    expect(policy.evaluate(rootPath, deniedReq, 'workspace-write', workerThreadId)?.decision).toBe('deny')
  })

  test('thread-mcp allows worker coordination tools in read-only mode without altering THREAD_READ_ONLY_MCP_TOOLS', () => {
    expect(THREAD_READ_ONLY_MCP_TOOLS).not.toContain('oxespace_delegation_update')
    expect(THREAD_READ_ONLY_MCP_TOOLS).not.toContain('oxespace_delegation_context')

    const workerTools = threadToolList({ worker: true })
    const genericTools = threadToolList({ worker: false })
    const strictArgs = ['--tools', 'Read,Glob,Grep', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}']

    const claudeWorker = threadMcpArguments('claude', strictArgs, '/bridge.cjs', undefined, [], workerTools)
    const claudeWorkerAllowed = JSON.parse(JSON.parse(claudeWorker[4]).mcpServers['oxespace-delegation'].args[2]) as string[]
    for (const tool of WORKER_TOOLS) expect(claudeWorkerAllowed).toContain(tool)

    const claudeGeneric = threadMcpArguments('claude', strictArgs, '/bridge.cjs', undefined, [], genericTools)
    const claudeGenericAllowed = JSON.parse(JSON.parse(claudeGeneric[4]).mcpServers['oxespace-delegation'].args[2]) as string[]
    expect(claudeGenericAllowed).not.toContain('oxespace_delegation_update')
    expect(claudeGenericAllowed).not.toContain('oxespace_delegation_context')

    const agyWorker = antigravityMcpServers('/bridge.cjs', { OXESPACE_MCP_PORT: '1' }, 'read-only', undefined, [], workerTools)
    const agyWorkerAllowed = JSON.parse(agyWorker[0].args[2]) as string[]
    for (const tool of WORKER_TOOLS) expect(agyWorkerAllowed).toContain(tool)

    const agyGeneric = antigravityMcpServers('/bridge.cjs', { OXESPACE_MCP_PORT: '1' }, 'read-only', undefined, [], genericTools)
    const agyGenericAllowed = JSON.parse(agyGeneric[0].args[2]) as string[]
    expect(agyGenericAllowed).not.toContain('oxespace_delegation_update')
  })
})

describe('D1.3 — Real conversation title and ownedWorktree on delegated conversations', () => {
  test('ThreadDelegationHost passes ownedWorktree and renames thread to task.objective before send', async () => {
    const executions = new ExecutionRegistry()
    const callOrder: string[] = []
    const current = {
      id: 'thread-owned-1', workspaceId: 'ws-1', projectId: 'proj-1', rootPath: 'C:/repo-wt/card-1',
      provider: 'codex' as const, nativeSessionId: null as string | null, title: '', pinned: false,
      status: 'idle' as const, createdAt: 100, updatedAt: 100, generation: 1, queue: []
    }
    const create = vi.fn((ctx: Record<string, unknown>) => {
      callOrder.push('create')
      return { thread: { ...current, ...ctx }, events: [] }
    })
    const command = vi.fn(async (_id: string, text: string) => {
      callOrder.push(`command:${text}`)
      current.title = text.replace(/^\/rename\s+/, '')
      return { kind: 'applied' as const }
    })
    const configure = vi.fn(async () => {
      callOrder.push('configure')
      return { thread: current, events: [] }
    })
    const send = vi.fn(async () => {
      callOrder.push('send')
      executions.register({ owner: { kind: 'thread', id: current.id }, workspaceId: current.workspaceId, cwd: current.rootPath })
      current.nativeSessionId = 'native-sess-1'
    })
    const manager = { create, command, configure, read: () => ({ thread: current, events: [] }), send } as unknown as ThreadManager
    const host = new ThreadDelegationHost(Promise.resolve(manager), executions, () => 'codex')
    const task: DelegationTask = {
      id: 'task-title-1', schemaVersion: 2, key: 'k', agentProfileId: 'codex',
      objective: '  Refactor   billing\n   invoice export  ', handoff: 'h', acceptance: 'a',
      mode: 'isolated-change', surface: 'thread', branchIntent: { strategy: 'create', name: 'feature/billing' },
      workspaceId: 'ws-1', project: 'proj-1', originPaneId: 'pane-1', originExecutionId: 'orig-1',
      cwd: 'C:/repo', path: 'C:/repo-wt/card-1', branch: 'feature/billing', baseSha: 'sha123',
      localChanges: '', state: 'starting', createdAt: 42, updatedAt: 42
    }

    await host.start(task)
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      ownedWorktree: {
        path: 'C:/repo-wt/card-1',
        branch: 'feature/billing',
        projectRoot: 'C:/repo',
        baseSha: 'sha123',
        createdAt: 42
      }
    }))
    expect(command).toHaveBeenCalledWith('thread-owned-1', '/rename Refactor billing invoice export')
    expect(current.title).toBe('Refactor billing invoice export')
    expect(callOrder.indexOf('command:/rename Refactor billing invoice export')).toBeLessThan(callOrder.indexOf('send'))
  })
})

describe('D1.4 — Branch slug trailing hyphen, no duplicate shortId, and {reference} inclusion', () => {
  test('never produces trailing hyphens or double hyphens when slicing long objectives', () => {
    const objective = 'implement-comprehensive-audit-logging-and-alerting-pipeline'
    expect(branchSlug(objective, 48).endsWith('-')).toBe(false)
    const rendered = renderDelegationBranch({ strategy: 'generated' }, { objective, taskId: 'abcdef123456' })
    expect(rendered.branch).not.toContain('--')
  })

  test('checkoutDirectoryName avoids duplicating -shortId while keeping non-suffixed branches intact', () => {
    expect(checkoutDirectoryName('feature/CARD-142', 'ABCDEF1234')).toBe('feature-card-142-abcdef12')
    expect(checkoutDirectoryName('oxe/fix-auth-abcdef12', 'ABCDEF1234')).toBe('oxe-fix-auth-abcdef12')
  })

  test('renderDelegationBranch honors {reference} when no custom template or default template is used', () => {
    const withRef = renderDelegationBranch(
      { strategy: 'generated', reference: 'OXE-420' },
      { objective: 'Fix login redirect', taskId: '112233445566' }
    )
    expect(withRef.branch).toBe('oxe/oxe-420-fix-login-redirect-11223344')
    const withDefaultTpl = renderDelegationBranch(
      { strategy: 'generated', reference: 'OXE-420', template: 'oxe/{slug}-{shortId}' },
      { objective: 'Fix login redirect', taskId: '112233445566' }
    )
    expect(withDefaultTpl.branch).toBe('oxe/oxe-420-fix-login-redirect-11223344')
    const custom = renderDelegationBranch(
      { strategy: 'generated', reference: 'OXE-420', template: 'custom/{slug}-{shortId}' },
      { objective: 'Fix login redirect', taskId: '112233445566' }
    )
    expect(custom.branch).toBe('custom/fix-login-redirect-11223344')
  })
})

describe('D1.5 — configureTarget no false toast, sendUserMessage and readDetails', () => {
  test('configureTarget does not emit changed; sendUserMessage and readDetails work end-to-end', async () => {
    const f = await createServiceFixture()
    f.changed.mockClear()
    await f.service.configureTarget(f.wsA.id, f.repoB, true, false)
    expect(f.changed).not.toHaveBeenCalled()

    const created = await f.service.create(f.originA, {
      key: 'thread-msg', agentProfileId: 'codex', objective: 'Update README',
      handoff: 'Add a section', acceptance: 'README updated', surface: 'thread'
    })
    await vi.waitFor(() => expect(f.service.get(created.id).destinationThreadId).toBe('dest-thread-1'), { timeout: 10000 })
    const task = f.service.get(created.id)
    await writeFile(join(task.path, 'README.md'), '# repo-a\n\nUpdated by worker\n')

    // Unrelated workspace cannot message or read details
    await expect(f.service.sendUserMessage(f.wsB.id, task.id, 'Please rebase')).rejects.toThrow('Only the origin workspace')
    await expect(f.service.readDetails(f.wsB.id, task.id)).rejects.toThrow('outside this workspace scope')

    // Origin OxeChat surface can message and forward to threadHost
    await f.service.sendUserMessage('thread:proj-a', task.id, 'Please include examples')
    expect(f.service.get(task.id).lastMessage).toBe('Please include examples')
    expect(f.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ id: task.id }), 'Please include examples')

    // Details include events, receipts and git diffSummary
    const details = await f.service.readDetails('thread:proj-a', task.id)
    expect(details.task.id).toBe(task.id)
    expect(details.events.some(e => e.kind === 'origin-message' && e.text === 'Please include examples')).toBe(true)
    expect(details.receipts.length).toBeGreaterThan(0)
    expect(details.diffSummary).toMatchObject({ filesChanged: 1, insertions: 2 })
  }, 20000)
})

describe('D1.6 — C3 error & state localization in en and pt-BR', () => {
  test('MainMessageError errors localize through humanizeError in pt-BR and en while preserving raw English tokens', async () => {
    await initI18n('pt-BR')
    await changeLanguage('pt-BR')

    let invalidRefErr: unknown
    try { validateExplicitBranchName('bad branch') } catch (e) { invalidRefErr = e }
    expect((invalidRefErr as Error).message).toContain('INVALID_BRANCH_REF')
    expect(messageFromError(invalidRefErr)).toEqual(mainMessage('delegation.invalidBranchRef', { branch: 'bad branch' }))
    expect(humanizeError(invalidRefErr)).toBe('“bad branch” não é um nome de branch Git válido.')

    const ipcWrapped = new Error(`Error invoking remote method 'delegation:create': ${new MainMessageError(mainMessage('delegation.crossProjectConsentRequired', {}), 'CROSS_PROJECT_CONSENT_REQUIRED').message}`)
    expect(humanizeError(ipcWrapped)).toContain('Autorize o repositório de destino')

    const restartMsg = new MainMessageError(mainMessage('delegation.appRestarted', {}), 'Application restarted. Inspect the preserved worktree before retrying.').message
    expect(humanizeError(restartMsg)).toContain('O aplicativo foi reiniciado')

    await changeLanguage('en')
    expect(humanizeError(invalidRefErr)).toBe('“bad branch” is not a valid Git branch name.')
    expect(humanizeError(ipcWrapped)).toContain('Authorize the destination repository')

    // Verify pt-BR thread.json handoffRevision wording
    expect(ptThread.delegations.handoffRevision).toBe('Revisão da passagem')

    // Verify loadDelegationPanel localizes task.state
    await changeLanguage('pt-BR')
    const sampleTask: DelegationTask = {
      id: 'task-loc-1', key: 'k', agentProfileId: 'codex', objective: 'Revisar PR',
      handoff: 'h', acceptance: 'a', workspaceId: 'ws-1', project: 'p1', originPaneId: 'p',
      originExecutionId: 'e1', cwd: '/repo', path: '/wt', branch: 'oxe/pr', baseSha: 'abc',
      localChanges: '', state: 'review', createdAt: 1, updatedAt: 1
    }
    ;(globalThis as unknown as { window: unknown }).window = {
      oxe: { delegation: { status: vi.fn(async () => ({ enabled: true, tasks: [sampleTask], nextCursor: null })) } }
    }
    const thread = { id: 'th-1', workspaceId: 'ws-1', provider: 'codex', rootPath: '/repo' } as ConversationThread
    const listPanel = await loadDelegationPanel(thread, { kind: 'panel', surface: 'delegations', title: 'delegations' })
    expect(listPanel.rows?.[0].detail).toContain(i18n.t('code:delegated.states.review'))
    const detailPanel = await loadDelegationPanel(thread, { kind: 'panel', surface: 'delegations', title: 'delegations', text: 'task-loc-1' })
    expect(detailPanel.rows?.find(r => r.label === i18n.t('thread:delegations.state'))?.detail).toBe(i18n.t('code:delegated.states.review'))
    await changeLanguage('en')
  })
})
