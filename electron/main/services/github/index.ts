/**
 * GitHubService — the façade the rest of the app still talks to.
 *
 * The 37 methods behind it used to be one 1124-line class covering four things
 * that change for four different reasons: the working tree, code review,
 * Actions, and local checkpoints. They are now four collaborators over one
 * shared execution kernel.
 *
 * The façade is not ceremony. Six call sites outside the IPC layer type this
 * class (linear, oxe-context, the internal MCP bootstrap and registry, and both
 * halves of the RPC server), and the IPC adapter binds 35 channels to it by
 * name. Keeping the surface identical is what let the split happen without
 * touching any of them — and what lets the existing github.service.test.ts pass
 * unchanged, which is the only real proof the four parts still add up to the
 * whole.
 */
import type { PersonGit } from '../../utils/safe-git-person'
import type { AppDatabase } from '../../db/index'
import type {
  GitHubBranch,
  GitHubCheckpoint,
  GitHubCliStatus,
  GitHubCommit,
  GitHubCommitDetails,
  GitHubCommitInput,
  GitHubConnectRepositoryInput,
  GitHubConnectedRepository,
  GitHubCreateBranchInput,
  GitHubCreateCheckpointInput,
  GitHubCreatePullRequestInput,
  GitHubCreateReleaseInput,
  GitHubCreateWorktreeInput,
  GitHubFileInput,
  GitHubMessageResult,
  GitHubPullRequest,
  GitHubPullRequestListInput,
  GitHubRelease,
  GitHubRemoveWorktreeInput,
  GitHubRestoreCheckpointInput,
  GitHubWorkflow,
  GitHubWorkflowRun,
  GitHubWorkflowRunDetails,
  GitHubWorkflowRunInput,
  GitHubWorkspaceInput,
  GitHubWorkspaceStatus,
  GitHubWorktree,
  GitHubWorktreeBase,
  GitHubWorktreePathInput,
  GitHubWorktreeStatus
} from '../../../../shared/types/github'
import { GhExec, type SpawnAsyncFn } from './gh-exec'
import { GitHubRepositoryService } from './repository.service'
import { WorktreeCleanup } from './worktree-cleanup'
import type { WorktreeCleanupCandidate, WorktreeCleanupRemoveInput, WorktreeCleanupRemoveResult, WorktreeCleanupScanInput } from '../../../../shared/types/worktree-cleanup'
import { snapshotRepoConfig } from '../repo-config/loader'
import { RepoHookTrust } from '../repo-config/trust'
import type {
  RepoConfigSnapshot,
  RepoHookKind,
  WorktreeTemplateConfig,
  WorktreeTemplateDryRun,
  WorktreeTemplateSaveInput
} from '../../../../shared/types/repo-config'
import { GitHubReviewService } from './review.service'
import { GitHubActionsService } from './actions.service'
import { GitHubCheckpointService } from './checkpoints.service'

export { GhExec } from './gh-exec'
export type { SpawnAsyncFn, SpawnAsyncOptions, SpawnResult } from './gh-exec'
export { GitHubRepositoryService } from './repository.service'
export { GitHubReviewService } from './review.service'
export { GitHubActionsService } from './actions.service'
export { GitHubCheckpointService } from './checkpoints.service'

export class GitHubService {
  private readonly gh: GhExec
  private readonly repository: GitHubRepositoryService
  private readonly review: GitHubReviewService
  private readonly actions: GitHubActionsService
  private readonly checkpoints: GitHubCheckpointService
  private readonly hookTrust: RepoHookTrust
  private readonly cleanup: WorktreeCleanup

  constructor(db: AppDatabase, options: { spawnCommand?: SpawnAsyncFn; now?: () => number } = {}) {
    // One kernel, four collaborators. The CLI and repository caches live here,
    // so a detectCli paid by the status tab is not paid again by Actions.
    this.gh = new GhExec(options)
    this.repository = new GitHubRepositoryService(this.gh)
    this.review = new GitHubReviewService(this.gh)
    this.actions = new GitHubActionsService(this.gh)
    this.checkpoints = new GitHubCheckpointService(db, this.gh)
    this.hookTrust = new RepoHookTrust(db)
    this.cleanup = new WorktreeCleanup({
      gh: this.gh,
      removeWorktree: (input) => this.repository.removeWorktree(input)
    })
  }

  /**
   * Hooks the repo's oxe.yaml lifecycle (setup/archive, shared links, terminal
   * teardown) into worktree create/remove. `trust` is built from this
   * service's own database so approvals live next to the rest of app state.
   */
  configureWorktreeLifecycle(options: { stopTerminalsWithin?: (dir: string) => string[] } = {}): void {
    this.repository.configureWorktreeLifecycle({ trust: this.hookTrust, ...options })
  }

  /**
   * Approves the script currently on disk, keyed on the canonical primary repository root,
   * only if its hash matches what the user was shown — an edited file is refused.
   */
  async approveRepoHook(rootPath: string, kind: RepoHookKind, contentHash: string): Promise<RepoConfigSnapshot> {
    const primaryRoot = await this.repository.resolvePrimaryRoot(rootPath)
    const current = await snapshotRepoConfig(rootPath, this.hookTrust, primaryRoot)
    const script = current.config?.scripts[kind]
    if (!script || current.hashes[kind] !== contentHash) {
      throw new Error('The hook changed since it was shown. Review oxe.yaml and approve again.')
    }
    this.hookTrust.approve(primaryRoot, kind, script)
    return snapshotRepoConfig(rootPath, this.hookTrust, primaryRoot)
  }

  scanWorktreeCleanup(input: WorktreeCleanupScanInput): Promise<WorktreeCleanupCandidate[]> {
    return this.cleanup.scan(input)
  }

  removeWorktreeCleanup(input: WorktreeCleanupRemoveInput): Promise<WorktreeCleanupRemoveResult[]> {
    return this.cleanup.remove(input)
  }

  async repoConfigSnapshot(rootPath: string): Promise<RepoConfigSnapshot> {
    const primaryRoot = await this.repository.resolvePrimaryRoot(rootPath)
    return snapshotRepoConfig(rootPath, this.hookTrust, primaryRoot)
  }

  getWorktreeTemplate(rootPath: string): Promise<WorktreeTemplateConfig> {
    return this.repository.getWorktreeTemplate(rootPath)
  }

  saveWorktreeTemplate(rootPath: string, input: WorktreeTemplateSaveInput): Promise<WorktreeTemplateConfig> {
    return this.repository.saveWorktreeTemplate(rootPath, input)
  }

  previewWorktreeTemplate(rootPath: string): Promise<WorktreeTemplateDryRun> {
    return this.repository.previewWorktreeTemplate(rootPath)
  }

  trustWorktreeSensitiveCopy(rootPath: string, contentHash: string, trusted: boolean): Promise<WorktreeTemplateConfig> {
    return this.repository.trustWorktreeSensitiveCopy(rootPath, contentHash, trusted)
  }

  invalidateCaches(cwd: string): void {
    this.gh.invalidateCaches(cwd)
  }

  // --- repository ---------------------------------------------------------
  /** `poll`: the renderer's chips; `force`: a person's "check again". */
  getCliStatus(input: GitHubWorkspaceInput, mode?: import('../../utils/background-read').BackgroundReadMode): Promise<GitHubCliStatus> {
    return this.repository.getCliStatus(input, mode)
  }
  getWorkspaceStatus(input: GitHubWorkspaceInput): Promise<GitHubWorkspaceStatus> {
    return this.repository.getWorkspaceStatus(input)
  }
  fetch(input: GitHubWorkspaceInput, person?: PersonGit): Promise<GitHubMessageResult> {
    return this.repository.fetch(input, person)
  }
  pullFfOnly(input: GitHubWorkspaceInput, person?: PersonGit): Promise<GitHubMessageResult> {
    return this.repository.pullFfOnly(input, person)
  }
  unstageAll(input: GitHubWorkspaceInput): Promise<GitHubMessageResult> {
    return this.repository.unstageAll(input)
  }

  stageAll(input: GitHubWorkspaceInput): Promise<GitHubMessageResult> {
    return this.repository.stageAll(input)
  }
  stageFile(input: GitHubFileInput): Promise<GitHubMessageResult> {
    return this.repository.stageFile(input)
  }
  unstageFile(input: GitHubFileInput): Promise<GitHubMessageResult> {
    return this.repository.unstageFile(input)
  }
  commit(input: GitHubCommitInput): Promise<GitHubMessageResult> {
    return this.repository.commit(input)
  }
  generateCommitMessage(input: GitHubWorkspaceInput): Promise<GitHubMessageResult> {
    return this.repository.generateCommitMessage(input)
  }
  pushReviewedAutomation(rootPath: string, branch: string, commit: string, person: PersonGit): Promise<void> {
    return this.repository.pushReviewedAutomation(rootPath, branch, commit, person)
      .finally(() => this.review.invalidatePullRequestStatus(rootPath))
  }

  push(input: GitHubWorkspaceInput, person?: PersonGit): Promise<GitHubMessageResult> {
    return this.repository.push(input, person).finally(() => this.review.invalidatePullRequestStatus(input.rootPath))
  }
  commitAndPush(input: GitHubCommitInput, person?: PersonGit): Promise<GitHubMessageResult> {
    return this.repository.commitAndPush(input, person).finally(() => this.review.invalidatePullRequestStatus(input.rootPath))
  }
  listBranches(input: GitHubWorkspaceInput): Promise<GitHubBranch[]> {
    return this.repository.listBranches(input)
  }
  createBranch(input: GitHubCreateBranchInput, person?: PersonGit): Promise<GitHubMessageResult> {
    return this.repository.createBranch(input, person)
  }
  checkoutBranch(input: { rootPath: string; name: string; force?: boolean }, person?: PersonGit): Promise<GitHubMessageResult> {
    return this.repository.checkoutBranch(input, person)
  }
  listWorktrees(input: GitHubWorkspaceInput): Promise<GitHubWorktree[]> {
    return this.repository.listWorktrees(input)
  }
  createWorktree(input: GitHubCreateWorktreeInput, person?: PersonGit): Promise<GitHubMessageResult> {
    return this.repository.createWorktree(input, person)
  }
  removeWorktree(input: GitHubRemoveWorktreeInput): Promise<GitHubMessageResult> {
    return this.repository.removeWorktree(input)
  }
  resolveWorktreeBase(input: GitHubWorkspaceInput): Promise<GitHubWorktreeBase> {
    return this.repository.resolveWorktreeBase(input)
  }
  getWorktreeStatus(input: GitHubWorktreePathInput): Promise<GitHubWorktreeStatus> {
    return this.repository.getWorktreeStatus(input)
  }

  // --- review -------------------------------------------------------------
  listReviewRequestedPrs(rootPath: string) {
    return this.review.listReviewRequestedPrs(rootPath)
  }

  listPullRequests(input: GitHubPullRequestListInput): Promise<GitHubPullRequest[]> {
    return this.review.listPullRequests(input)
  }
  createPullRequest(input: GitHubCreatePullRequestInput): Promise<GitHubMessageResult> {
    return this.review.createPullRequest(input)
  }
  /** `poll` (the status bar, OXE-516) may answer from a reading kept up to 10 min while gh reads again; the default never. */
  getPullRequestStatus(input: GitHubWorkspaceInput, mode?: import('../../utils/background-read').BackgroundReadMode) {
    return this.review.getPullRequestStatus(input, mode)
  }
  setPullRequestAutoMerge(input: import('../../../../shared/types/github').GitHubPrAutoMergeInput) {
    return this.review.setPullRequestAutoMerge(input)
  }
  listCommits(input: GitHubWorkspaceInput): Promise<GitHubCommit[]> {
    return this.review.listCommits(input)
  }
  getCommitDetails(input: { rootPath: string; oid: string }): Promise<GitHubCommitDetails> {
    return this.review.getCommitDetails(input)
  }
  listReleases(input: GitHubWorkspaceInput): Promise<GitHubRelease[]> {
    return this.review.listReleases(input)
  }
  createRelease(input: GitHubCreateReleaseInput): Promise<GitHubMessageResult> {
    return this.review.createRelease(input)
  }

  // --- actions ------------------------------------------------------------
  listWorkflows(input: GitHubWorkspaceInput): Promise<GitHubWorkflow[]> {
    return this.actions.listWorkflows(input)
  }
  listWorkflowRuns(input: GitHubWorkspaceInput): Promise<GitHubWorkflowRun[]> {
    return this.actions.listWorkflowRuns(input)
  }
  getWorkflowRunDetails(input: { rootPath: string; runId: number }): Promise<GitHubWorkflowRunDetails> {
    return this.actions.getWorkflowRunDetails(input)
  }
  runWorkflow(input: GitHubWorkflowRunInput): Promise<GitHubMessageResult> {
    return this.actions.runWorkflow(input)
  }
  rerunRun(input: { rootPath: string; runId: number; failedOnly: boolean }): Promise<GitHubMessageResult> {
    return this.actions.rerunRun(input)
  }
  getRunLogs(input: { rootPath: string; runId: number; failedOnly: boolean }): Promise<{ logs: string; truncated: boolean; bytes: number }> {
    return this.actions.getRunLogs(input)
  }

  // --- checkpoints --------------------------------------------------------
  listCheckpoints(input: GitHubWorkspaceInput): GitHubCheckpoint[] {
    return this.checkpoints.listCheckpoints(input)
  }
  createCheckpoint(input: GitHubCreateCheckpointInput): Promise<GitHubCheckpoint> {
    return this.checkpoints.createCheckpoint(input)
  }
  restoreCheckpoint(input: GitHubRestoreCheckpointInput): Promise<GitHubMessageResult> {
    return this.checkpoints.restoreCheckpoint(input)
  }
  deleteCheckpoint(input: { checkpointId: string }): GitHubMessageResult {
    return this.checkpoints.deleteCheckpoint(input)
  }
  listConnectedRepositories(input: GitHubWorkspaceInput): GitHubConnectedRepository[] {
    return this.checkpoints.listConnectedRepositories(input)
  }
  connectRepository(input: GitHubConnectRepositoryInput): GitHubConnectedRepository {
    return this.checkpoints.connectRepository(input)
  }
}
