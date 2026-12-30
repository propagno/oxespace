import { existsSync } from 'node:fs'
import type { DelegationTask } from '../../../../shared/types/delegation'
import type { GitHubMessageResult, GitHubWorktreeApi } from '../../../../shared/types/github'
import type { WorktreeProvisionReport } from '../../../../shared/types/repo-config'
import { mainMessage } from '../../../../shared/messages'
import { MainMessageError } from '../../ipc/main-message-error'
import { projectIdentity } from '../project-identity'
import type { DelegationRepository } from './delegation.repository'

export class DelegationGitProvisioner {
  constructor(
    private readonly gitApi: GitHubWorktreeApi,
    private readonly repository: DelegationRepository,
    private readonly git: (cwd: string, args: string[]) => Promise<string>,
    /** The network fetch of fetchBase; only a person-created task reaches the network (utils/safe-git-person.ts). */
    private readonly fetchRemote: (task: DelegationTask, remote: string) => Promise<void> = async () => { throw new Error('FETCH_NEEDS_PERSON: OXESpace fetches only when a person asks') }
  ) {}

  async approvedRevision(task: DelegationTask): Promise<string | undefined> {
    // A review can cover uncommitted work. Only a clean, attached HEAD certifies a code dependency.
    try {
      if (await projectIdentity(task.path) !== task.project) return
      const lines = (await this.git(task.path, ['status', '--porcelain=v2', '--branch', '--untracked-files=normal'])).split(/\r?\n/)
      if (!lines.includes('# branch.head ' + task.branch) || lines.some(line => !line.startsWith('# '))) return
      return lines.find(line => line.startsWith('# branch.oid '))?.split(' ')[2]?.match(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)?.[0]
    } catch { return undefined }
  }

  async includesApprovedCode(task: DelegationTask, actual = false): Promise<boolean> {
    for (const id of task.codeDependencies ?? []) {
      const dep = this.repository.get(id)
      if (!dep?.approvedSha || dep.state !== 'approved' || dep.project !== task.project ||
        dep.workspaceId !== task.workspaceId || !task.dependencies?.some(d => d.id === id)) return false
      try {
        await this.git(actual ? task.path : task.cwd,
          ['merge-base', '--is-ancestor', dep.approvedSha, actual ? 'HEAD' : task.baseSha])
      } catch { return false }
    }
    return true
  }

  async apply(task: DelegationTask, assertActive: () => void = () => {}): Promise<WorktreeProvisionReport | undefined> {
    const checkout = task.checkout
    if (!checkout) throw new Error('Delegation checkout plan is missing')
    const generation = 1
    if (this.repository.operationSucceeded(task.id, 'git-checkout', generation)) {
      await this.verify(task)
      return task.provisionReport
    }
    this.repository.journal(task.id, 'git-checkout', generation, 'running')
    let createdResult: GitHubMessageResult | undefined
    try {
      // The plan is advisory until this point. Revalidate under the service's
      // project+branch lock immediately before any Git side effect.
      await this.git(task.cwd, ['check-ref-format', '--branch', checkout.branch])
      if (typeof this.gitApi.listWorktrees === 'function') {
        const currentWorktrees = await this.gitApi.listWorktrees({ workspaceId: task.workspaceId, rootPath: task.cwd })
        const occupied = currentWorktrees.find(worktree => worktree.branch === checkout.branch)
        if (occupied && !checkout.reuseExistingWorktree && occupied.path !== checkout.path) {
          throw new MainMessageError(
            mainMessage('delegation.branchAlreadyCheckedOut', { branch: checkout.branch, path: occupied.path }),
            `BRANCH_ALREADY_CHECKED_OUT: ${checkout.branch} at ${occupied.path}`
          )
        }
      }

      if (!existsSync(checkout.path)) {
        assertActive()
        if (checkout.fetchBase) {
          const remotes = (await this.git(task.cwd, ['remote'])).split(/\r?\n/)
          const remote = task.branchIntent?.remote ?? remotes.find(name => checkout.baseRef.startsWith(`${name}/`))
          if (!remote || !remotes.includes(remote)) throw new Error('FETCH_REMOTE_REQUIRED: choose a configured remote base')
          await this.fetchRemote(task, remote)
          const refreshed = await this.git(task.cwd, ['rev-parse', '--verify', `${checkout.baseRef}^{commit}`])
          assertActive()
          checkout.baseSha = refreshed
          task.baseSha = refreshed
          this.repository.save(task)
        }
        if (!checkout.createBranch && await this.git(task.cwd, ['rev-parse', '--verify', `refs/heads/${checkout.branch}^{commit}`]) !== checkout.baseSha) throw new Error('BRANCH_MOVED: run preflight again before creating the worktree')
        // The persisted SHA, rather than a moving ref, is the create start point.
        const [, existingSha] = await Promise.all([
          this.git(task.cwd, ['cat-file', '-e', `${checkout.baseSha}^{commit}`]),
          checkout.createBranch ? this.git(task.cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${checkout.branch}^{commit}`]).catch(() => '') : ''
        ])
        if (existingSha && existingSha !== checkout.baseSha) throw new Error('BRANCH_MOVED: preserved branch differs from the checkout plan')
        assertActive()
        createdResult = await this.gitApi.createWorktree({
          rootPath: task.cwd,
          path: checkout.path,
          branch: checkout.branch,
          createBranch: checkout.createBranch && !existingSha,
          baseRef: checkout.createBranch ? checkout.baseSha : undefined,
          fetchBase: false
        })
        if (createdResult?.report) task.provisionReport = createdResult.report
        if (createdResult?.notices?.length) task.provisionNotices = createdResult.notices
        if (createdResult?.report || createdResult?.notices?.length) this.repository.save(task)
        if (checkout.remoteRef && checkout.createBranch) {
          await this.git(checkout.path, ['branch', '--set-upstream-to', checkout.remoteRef, checkout.branch])
        }
      }
      await this.verify(task, true)
      if (checkout.reuseExistingWorktree && await this.git(task.path, ['status', '--porcelain'])) {
        throw new MainMessageError(mainMessage('delegation.worktreeHasLocalChanges', {}), 'WORKTREE_HAS_LOCAL_CHANGES')
      }
      assertActive()
      this.repository.journal(task.id, 'git-checkout', generation, 'succeeded', {
        branch: checkout.branch,
        path: checkout.path,
        baseSha: checkout.baseSha,
        ...(createdResult?.report ? { provisionReport: createdResult.report } : {}),
        ...(createdResult?.notices?.length ? { notices: createdResult.notices } : {})
      })
      return createdResult?.report ?? task.provisionReport
    } catch (error) {
      this.repository.journal(task.id, 'git-checkout', generation, 'failed', undefined, error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  private async verify(task: DelegationTask, checkBase = false): Promise<void> {
    if (!existsSync(task.path)) throw new Error('Destination worktree was not created')
    if (await projectIdentity(task.path) !== task.project) throw new Error('Destination worktree belongs to another repository')
    const [branch, head] = await Promise.all([
      this.git(task.path, ['branch', '--show-current']),
      checkBase ? this.git(task.path, ['rev-parse', 'HEAD']) : undefined
    ])
    if (checkBase && head !== task.checkout?.baseSha) throw new Error('CHECKOUT_BASE_CHANGED: inspect the worktree before retrying')
    if (task.codeDependencies?.length && !await this.includesApprovedCode(task, true)) throw Error('CHECKOUT_MISSING_APPROVED_CODE')
    if (branch !== task.branch) throw new Error(`Destination worktree is on ${branch || 'detached HEAD'}, expected ${task.branch}`)
  }
}
