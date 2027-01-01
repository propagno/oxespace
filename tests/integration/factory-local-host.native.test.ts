// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { BackgroundManager } from '../../electron/main/services/background.service'
import { WorkspaceService } from '../../electron/main/services/workspace.service'
import { ExecutionRegistry } from '../../electron/main/services/execution-registry'
import { localHost } from '../../electron/main/services/factory/host'
import { digest } from '../../electron/main/services/factory/policy'
import { factoryFixtures } from '../fixtures/factory'
import { removeTempDir } from '../helpers/removeTempDir'

test.each([false, true])('Factory verifies the job checkout and preserves conflicted authors (conflict=%s)', async conflict => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'factory-local-')))
  const root = join(dir, 'repo')
  const integration = join(dir, 'candidate')
  const db = openInMemoryDatabase()
  const background = new BackgroundManager(db)
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args,
    { cwd, encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim()
  try {
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(dir, 'empty'))
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    vi.stubEnv('GIT_ALLOW_PROTOCOL', 'file')
    git(dir, 'init', '-b', 'main', root)
    git(root, 'config', 'user.email', 'fixture@example.invalid')
    git(root, 'config', 'user.name', 'Factory')
    git(root, 'config', 'core.hooksPath', join(dir, 'empty-hooks'))
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node check.cjs' } }))
    writeFileSync(join(root, 'check.cjs'), "process.exit(require('node:fs').readFileSync('result', 'utf8') === 'left' ? 0 : 1)")
    writeFileSync(join(root, 'result'), 'base')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'base')
    const workspaceServ = new WorkspaceService(db)
    const workspace = (rootPath: string) => workspaceServ.create({ rootPath, layout: '1x1', autoStart: false })
    const ws = workspace(root)
    const executions = new ExecutionRegistry({ db })
    const owner = { kind: 'thread' as const, id: 'fixture' }
    executions.register({ owner, workspaceId: ws.id, cwd: root, access: 'full-access' })
    const origin = executions.forOwner(owner)!
    const run = structuredClone(factoryFixtures.ciPending)
    run.workspaceId = ws.id
    run.baseSha = git(root, 'rev-parse', 'HEAD')
    const writer = run.nodes.find(n => n.kind === 'implement')!
    const tasks = new Map<string, object>()
    run.nodes = (conflict ? ['left', 'right'] : ['left']).map(id => {
      const path = join(dir, id)
      git(root, 'worktree', 'add', '-b', id, path, run.baseSha)
      writeFileSync(join(path, 'result'), id)
      git(path, 'commit', '-am', id)
      const candidateSha = git(path, 'rev-parse', 'HEAD')
      tasks.set(id, { path, key: 'factory-' + id, state: 'approved', approvedSha: candidateSha,
        originExecutionId: origin.id, workspaceId: ws.id, surface: 'thread', cwd: root })
      return { ...writer, id, taskId: id, candidateSha }
    })
    run.candidateSha = conflict ? undefined : run.nodes[0].candidateSha
    db.prepare('INSERT INTO factory_runs VALUES (?,?,?,?,?,?)')
      .run(run.runId, ws.id, digest(root), 'fixture', JSON.stringify(run), 'now')
    const confirm = vi.fn(async (_actor: unknown, _input: unknown, execute: () => Promise<boolean>) => execute())
    const host = localHost({ workspaceServ, executions, db, background, workspaceId: ws.id,
      executionId: origin.id, executionToken: origin.token, agentActions: { run: confirm },
      delegation: { authorize: async (_auth: unknown, id: string) => tasks.get(id) },
      fileSystem: { createIntegrationDirectory: async () => integration }
    } as unknown as Parameters<typeof localHost>[0], { owner, effectiveAccess: 'full-access' } as Parameters<typeof localHost>[1], ws.id)
    if (conflict) {
      await expect(host.integrate(run)).rejects.toThrow()
      expect(git(integration, 'diff', '--name-only', '--diff-filter=U')).toBe('result')
      expect(db.prepare('SELECT path FROM factory_integrations WHERE run=?').get(run.runId)).toEqual({ path: integration })
      for (const n of run.nodes) expect(git(join(dir, n.id), 'rev-parse', 'HEAD')).toBe(n.candidateSha)
      expect(confirm).not.toHaveBeenCalled()
    } else {
      const check = factoryFixtures.ciPending.nodes.find(n => n.check === 'npm-test')!
      const node = structuredClone(check)
      await expect(host.check(run, node)).rejects.toThrow('JOB_SCOPE_REQUIRED')
      expect(confirm).not.toHaveBeenCalled()
      const checkout = workspace(join(dir, 'left'))
      confirm.mockImplementationOnce(async (_actor, _input, execute) => {
        db.prepare("UPDATE workspaces SET access_ceiling = 'read-only' WHERE id = ?").run(checkout.id)
        return execute()
      })
      await expect(host.check(run, node)).rejects.toThrow('JOB_ACCESS_REQUIRED')
      expect(background.list(checkout.id)).toHaveLength(0)
      db.prepare("UPDATE workspaces SET access_ceiling = 'full-access' WHERE id = ?").run(checkout.id)
      await expect(host.check(run, node)).resolves.toBe(true)
      expect(confirm).toHaveBeenCalledTimes(2)
      expect(background.list(checkout.id)).toMatchObject([{ id: node.jobId, command: 'npm test', exitCode: 0 }])
    }
    expect(git(root, 'rev-parse', 'HEAD')).toBe(run.baseSha)
    expect(git(root, 'status', '--porcelain')).toBe('')
  } finally {
    vi.unstubAllEnvs()
    background.shutdown()
    db.close()
    removeTempDir(dir)
  }
}, 60000)
