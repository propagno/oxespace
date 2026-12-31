import { expandShortRoot } from '../git-common-dir'
import { realpathNative } from '../file-system.service'
import { setTimeout as delay } from 'node:timers/promises'
import type { FactorySnapshot as Run } from '../../../../shared/types/factory'
import type { ToolContext } from '../../mcp-internal/tool-registry'
import type { ActionScope } from '../../mcp-internal/domain-tool'
import { toolCallBlocked } from '../../mcp-internal/tool-policy'
import { execGit } from '../../utils/safe-git'
import { GhExec } from '../github/gh-exec'
import { projectIdentity } from '../project-identity'
import { githubDelivery, githubTarget } from './github'
import { verifyCandidate } from './candidate'
import { factoryProjects, factoryScope } from './projects'
import { digest, ensure } from './policy'
import type { FactoryHost } from './runtime'

async function git(cwd: string, args: string[]) {
  const result = await execGit(cwd, args, { timeout: 30000, maxBuffer: 512 * 1024 })
  ensure(!result.configChanged?.length, 'CONFIG_CHANGED')
  return result.stdout.trim()
}

export function localHost(ctx: ToolContext, scope: ActionScope, workspaceId: string, reconnectRequester = false): FactoryHost {
  const { executions, delegation, db, workspaceServ, agentActions, background } = ctx
  ensure(executions && delegation && db && scope.owner, 'FACTORY_UNAVAILABLE')
  const origin = executions.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
  const { owner, generation, id, canonicalRoot: root } = origin
  const identity = digest([id, generation])
  const project = () => factoryScope(db, workspaceServ.list(), origin.workspaceId, root)
  let closed = false
  const live = () => {
    if (closed) return false
    try {
      const current = executions.forOwner(owner)
      const workspace = project()
      return !!current && current.id === id && current.generation === generation && current.canonicalRoot === root &&
        current.cwd === root && !current.parentExecutionId && !current.depth && scope.effectiveAccess !== 'read-only' &&
        current.access !== 'read-only' && workspace?.workspaceId === workspaceId && workspace.accessCeiling !== 'read-only' &&
        !toolCallBlocked('oxespace_factory_control', ctx)
    } catch { return false }
  }
  const auth = () => {
    ensure(live(), 'AUTHORITY_REQUIRED')
    return executions.authenticate(id, origin.token, origin.workspaceId)
  }
  const within = (run: Run) => {
    auth()
    const row = db.prepare('SELECT snapshot FROM factory_runs WHERE id=? AND workspace=? AND root_hash=?')
      .get(run.runId, workspaceId, digest(root)) as { snapshot: string } | undefined
    ensure(row && JSON.parse(row.snapshot).revision === run.revision, 'STALE_REVISION')
  }
  const task = async (taskId: string) => {
    const t = await delegation.authorize(auth(), taskId, { reconnectRequester })
    ensure(t.originExecutionId === id && t.workspaceId === workspaceId && t.cwd === root &&
      t.surface === 'thread' && t.path !== root && t.key.startsWith('factory-'), 'TASK_SCOPE_CHANGED')
    return t
  }
  const writers = (run: Run) => run.nodes.filter(n => n.kind === 'implement')
  const candidate = async (run: Run) => {
    const authors = writers(run)
    let path: string
    if (authors.length === 1) path = (await task(authors[0].taskId!)).path
    else {
      const row = db.prepare('SELECT path FROM factory_integrations WHERE run=? AND version=?')
        .get(run.runId, run.planRevision) as { path: string } | undefined
      ensure(row, 'MISSING_INTEGRATION')
      path = row.path
    }
    ensure(await projectIdentity(path) === await projectIdentity(root), 'WRONG_PROJECT')
    await verifyCandidate(git, path, run.candidateSha!, [run.baseSha, ...authors.map(n => n.candidateSha!)])
    return path
  }

  return {
    identity, live, close: () => { closed = true },
    async capacity() {
      const caps = await delegation.capabilities(auth())
      ensure(caps.enabled && !caps.taskId && !toolCallBlocked('oxespace_delegate_task', ctx), 'DELEGATION_DENIED')
      return caps.canDelegate
    },
    async base(run) {
      within(run)
      ensure(await git(root, ['rev-parse', '--verify', 'refs/heads/' + run.baseRef + '^{commit}']) === run.baseSha, 'BASE_CHANGED')
      ensure(run.nodes.filter(n => n.kind === 'check').every(n => n.check), 'EXPLICIT_CHECK_REQUIRED')
      const author = writers(run)[0]
      // A Thread and its Code workspace have distinct IDs even when their canonical checkout is identical.
      // Preflight the authenticated origin's exact cwd. create() rechecks the explicit workspace route.
      ensure(project()?.workspaceId === workspaceId && origin.cwd === root, 'WRONG_ROOT')
      await delegation.preflight(auth(), { targetWorkspaceId: origin.workspaceId, objective: author.label,
        branchIntent: { strategy: 'generated', baseRef: run.baseSha } })
    },
    async create(input) {
      ensure(!toolCallBlocked('oxespace_delegate_task', ctx), 'DELEGATION_DENIED')
      return delegation.create(auth(), input)
    },
    async find(key) {
      const row = db.prepare('SELECT task_id FROM coordination_requests WHERE origin_pane=? AND request_key=?')
        .get(origin.paneId, key) as { task_id: string } | undefined
      if (row) return task(row.task_id)
    },
    async read(run, node) {
      const t = await task(node.taskId!)
      const threadId = t.destinationThreadId
      if (['failed', 'cancelled'].includes(t.state)) return { state: 'failed', reason: 'DELEGATION_' + t.state.toUpperCase(), threadId }
      ensure(t.state !== 'interrupted' && t.state !== 'blocked', 'DELEGATION_RECOVERY_REQUIRED')
      if (t.state !== 'approved') return { state: t.state === 'review' ? 'review' : 'running', threadId,
        reason: t.state === 'starting' ? 'WORKER_ACCEPTANCE_REQUIRED' : t.state === 'preparing' ? 'PREPARING_CHECKOUT' :
          t.state === 'review' ? 'REPORT_DECISION_REQUIRED' : undefined }
      ensure(t.approvedSha && threadId && await projectIdentity(t.path) === await projectIdentity(root), 'UNVERIFIED_TASK')
      const sha = await verifyCandidate(git, t.path, t.approvedSha, [t.baseSha])
      if (node.kind === 'review') {
        ensure(t.baseSha === run.candidateSha && sha === run.candidateSha, 'WRONG_REVIEW')
        await candidate(run)
        const vote = t.lastReport?.trim().split(/\r?\n/)[0]
        ensure(vote === 'PASS' || vote === 'FAIL', 'MISSING_VERDICT')
        return { state: vote === 'PASS' ? 'passed' : 'rejected', threadId, sha }
      }
      ensure(sha !== t.baseSha, 'NO_CODE_CHANGE')
      return { state: 'passed', sha, threadId }
    },
    async cancel(taskId) {
      const t = await task(taskId)
      if (!['approved', 'cancelled', 'failed'].includes(t.state)) await delegation.control(workspaceId, taskId, 'cancel')
    },
    async integrate(run) {
      const authors = writers(run)
      const commits = authors.map(n => n.candidateSha!)
      for (const author of authors) {
        const t = await task(author.taskId!)
        ensure(t.approvedSha === author.candidateSha && t.state === 'approved', 'UNAPPROVED_AUTHOR')
        await verifyCandidate(git, t.path, t.approvedSha!, [run.baseSha])
      }
      if (commits.length === 1) return commits[0]
      within(run)
      const path = await ctx.fileSystem.createIntegrationDirectory()
      within(run)
      db.prepare('INSERT INTO factory_integrations VALUES(?,?,?)').run(run.runId, run.planRevision, path)
      await git(root, ['worktree', 'add', '--detach', path, run.baseSha])
      for (const sha of commits) {
        within(run)
        await git(path, ['merge', '--no-ff', '--no-edit', '--no-gpg-sign', sha])
      }
      return verifyCandidate(git, path, await git(path, ['rev-parse', 'HEAD']), commits)
    },
    async check(run, node) {
      const path = await candidate(run)
      within(run)
      let passed = false
      if (node.check === 'git-diff') {
        try {
          await git(path, ['diff', '--check', '--no-ext-diff', run.baseSha, run.candidateSha!])
          passed = true
        } catch (err) {
          ensure((err as { code?: number }).code === 2, 'GIT_CHECK_ERROR')
        }
      } else {
        ensure(node.check === 'npm-test' && agentActions, 'COMMAND_CONFIRMATION_REQUIRED')
        const cwd = await realpathNative(path)
        const resolveJob = () => {
          const workspaces = workspaceServ.list()
          // Git and native realpath expand Windows 8.3 roots. Match only the same
          // local alias accepted by Factory discovery, still rejecting ambiguity.
          const matches = factoryProjects(db, workspaces).filter(p => p.rootPath === cwd || expandShortRoot(p.rootPath) === cwd)
          ensure(matches.length === 1, 'JOB_SCOPE_REQUIRED')
          const destination = workspaces.find(w => w.id === matches[0].codeId)
          ensure(scope.effectiveAccess === 'full-access' && (project()?.accessCeiling ?? 'full-access') === 'full-access' &&
            (destination?.accessCeiling ?? 'full-access') === 'full-access', 'JOB_ACCESS_REQUIRED')
          return destination?.id ?? matches[0].workspaceId
        }
        const jobWorkspace = resolveJob()
        passed = await agentActions.run(scope.actor, {
          tool: 'oxespace_factory_control', action: 'npm-test', level: 'confirm',
          target: cwd, risk: 'high', text: 'npm test\n' + cwd + '\n' + run.candidateSha,
          summary: 'Run repository test scripts on ' + run.candidateSha,
          workspaceCeiling: scope.workspaceCeiling, sessionAccess: scope.sessionAccess, requiredAccess: 'full-access'
        }, async () => {
          await candidate(run)
          within(run)
          ensure(resolveJob() === jobWorkspace, 'JOB_SCOPE_REQUIRED')
          const job = background.start({ workspaceId: jobWorkspace, workspaceRootPath: cwd, paneRootPath: cwd,
            label: 'Factory · npm test', command: 'npm test', confirmed: true }, { root: cwd, cwd })
          node.jobId = job.id
          const until = Date.now() + run.roles.find(r => r.id === node.roleId)!.timeoutSeconds * 1000
          try {
            while (Date.now() < until) {
              within(run)
              const result = background.list(jobWorkspace).find(j => j.id === job.id)
              ensure(result, 'JOB_MISSING')
              if (result.status === 'exited' || result.status === 'failed') return result.exitCode === 0 && result.status === 'exited'
              ensure(result.status !== 'killed', 'JOB_CANCELLED')
              await delay(1000)
            }
            throw Error('TIMEOUT')
          } catch (error) { background.stop(job.id); throw error }
        })
      }
      await candidate(run)
      return passed
    },
    async target(run) {
      await candidate(run)
      return githubTarget(root, run, git)
    },
    async deliver(effect, run, target) {
      const gh = new GhExec()
      const authorize = async () => {
        ensure(!toolCallBlocked('oxespace_factory_delivery', ctx) && scope.effectiveAccess === 'full-access' &&
          live() && (project()?.accessCeiling ?? 'full-access') === 'full-access', 'DELIVERY_DENIED')
        ensure(digest(await this.target(run)) === digest(target), 'TARGET_CHANGED')
        within(run)
      }
      await authorize()
      return githubDelivery(root, run, target, effect, git, args => gh.runGh(args, root, 20000), authorize)
    }
  }
}
