import { ipcMain } from 'electron'
import type { AppDatabase } from '../db/index'
import { GitHubService } from '../services/github.service'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import type { GitHubCliStatus, GitHubPending, GitHubPrStatus } from '../../../shared/types/github'
import { answerWithin } from '../utils/background-read'
import { threadsInWorktree } from '../services/conversation/thread-worktree'
import { WorktreeRemovalError } from '../services/github/worktree-removal'
import {
  parseGitHubCheckoutBranchInput,
  parseGitHubCommitDetailsInput,
  parseGitHubCommitInput,
  parseGitHubConnectRepositoryInput,
  parseGitHubCreateBranchInput,
  parseGitHubCreateCheckpointInput,
  parseGitHubCreatePullRequestInput,
  parseGitHubCreateReleaseInput,
  parseGitHubCreateWorktreeInput,
  parseGitHubDeleteCheckpointInput,
  parseGitHubFileInput,
  parseGitHubPrAutoMergeInput,
  parseGitHubPullRequestListInput,
  parseGitHubRemoveWorktreeInput,
  parseGitHubRestoreCheckpointInput,
  parseGitHubWorkflowRunInput,
  parseGitHubWorkspaceInput,
  parseGitHubWorktreePathInput,
  parseRepoConfigInput,
  parseWorktreeCleanupScanInput,
  parseWorktreeCleanupRemoveInput,
  parseApproveRepoHookInput,
  parseSaveWorktreeTemplateInput,
  parseTrustWorktreeSensitiveCopyInput
} from './validation'

/**
 * OXE-516: a background poll (`poll: true`) never waits on gh longer than this. A first reading still on its way
 * answers `pending` and goes on in main; the poll's next ask gets it. Every other ask waits as before.
 */
export const POLL_ANSWER_MS = 300
const isPoll = (input: unknown): boolean => Boolean(input) && typeof input === 'object' && (input as { poll?: unknown }).poll === true
const pendingCli = (): GitHubCliStatus => ({ available: false, authenticated: false, user: null, host: null, message: null, path: null, pending: true })

// The renderer's Git and Worktree panels are the person: their network calls name it (utils/safe-git-person.ts).
export function registerGitHubIpc(db: AppDatabase, service = new GitHubService(db), invalidateStatus?: (rootPath: string) => void): GitHubService {
  async function mutate<Input extends { rootPath: string }, Result>(input: Input, run: (input: Input) => Promise<Result>): Promise<Result> {
    invalidateStatus?.(input.rootPath)
    try {
      return await run(input)
    } finally {
      invalidateStatus?.(input.rootPath)
    }
  }

  ipcMain.handle(IPC_CHANNELS.github.getCliStatus, (_event, input: unknown) => {
    const read = service.getCliStatus(parseGitHubWorkspaceInput(input))
    return isPoll(input) ? answerWithin(read, POLL_ANSWER_MS, pendingCli) : read
  })
  ipcMain.handle(IPC_CHANNELS.github.getWorkspaceStatus, (_event, input: unknown) =>
    service.getWorkspaceStatus(parseGitHubWorkspaceInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.fetch, (_event, input: unknown) =>
    service.fetch(parseGitHubWorkspaceInput(input), { reason: 'git-panel:fetch' })
  )
  ipcMain.handle(IPC_CHANNELS.github.pullFfOnly, (_event, input: unknown) =>
    mutate(parseGitHubWorkspaceInput(input), parsed => service.pullFfOnly(parsed, { reason: 'git-panel:pull' }))
  )
  ipcMain.handle(IPC_CHANNELS.github.unstageAll, (_event, input: unknown) =>
    mutate(parseGitHubWorkspaceInput(input), parsed => service.unstageAll(parsed))
  )
  ipcMain.handle(IPC_CHANNELS.github.stageAll, (_event, input: unknown) =>
    mutate(parseGitHubWorkspaceInput(input), parsed => service.stageAll(parsed))
  )
  ipcMain.handle(IPC_CHANNELS.github.stageFile, (_event, input: unknown) =>
    mutate(parseGitHubFileInput(input), parsed => service.stageFile(parsed))
  )
  ipcMain.handle(IPC_CHANNELS.github.unstageFile, (_event, input: unknown) =>
    mutate(parseGitHubFileInput(input), parsed => service.unstageFile(parsed))
  )
  ipcMain.handle(IPC_CHANNELS.github.commit, (_event, input: unknown) =>
    mutate(parseGitHubCommitInput(input), parsed => service.commit(parsed))
  )
  ipcMain.handle(IPC_CHANNELS.github.generateCommitMessage, (_event, input: unknown) =>
    service.generateCommitMessage(parseGitHubWorkspaceInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.push, (_event, input: unknown) =>
    service.push(parseGitHubWorkspaceInput(input), { reason: 'git-panel:push' })
  )
  ipcMain.handle(IPC_CHANNELS.github.commitAndPush, (_event, input: unknown) =>
    mutate(parseGitHubCommitInput(input), parsed => service.commitAndPush(parsed, { reason: 'git-panel:push' }))
  )
  ipcMain.handle(IPC_CHANNELS.github.listBranches, (_event, input: unknown) =>
    service.listBranches(parseGitHubWorkspaceInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.createBranch, (_event, input: unknown) =>
    mutate(parseGitHubCreateBranchInput(input), parsed => service.createBranch(parsed, { reason: 'git-panel:switch' }))
  )
  ipcMain.handle(IPC_CHANNELS.github.checkoutBranch, (_event, input: unknown) =>
    mutate(parseGitHubCheckoutBranchInput(input), parsed => service.checkoutBranch(parsed, { reason: 'git-panel:switch' }))
  )
  ipcMain.handle(IPC_CHANNELS.github.listWorktrees, (_event, input: unknown) =>
    service.listWorktrees(parseGitHubWorkspaceInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.createWorktree, (_event, input: unknown) =>
    service.createWorktree(parseGitHubCreateWorktreeInput(input), { reason: 'worktree-panel:fetch-base' })
  )
  // A worktree that conversations work in is not removed out from under them.
  const attachedThreads = (path: string): string | null => {
    // The check reads conversations; if that read fails, removal keeps its own safeguards and proceeds.
    let threads: { id: string; title: string }[]
    try { threads = threadsInWorktree(db, path) } catch { return null }
    if (!threads.length) return null
    const names = threads.slice(0, 3).map(thread => `“${thread.title}”`).join(', ')
    return `${threads.length} ${threads.length === 1 ? 'conversation works' : 'conversations work'} in this worktree (${names}${threads.length > 3 ? ', …' : ''}). Archive ${threads.length === 1 ? 'it' : 'them'} first.`
  }
  ipcMain.handle(IPC_CHANNELS.github.removeWorktree, (_event, input: unknown) => {
    const parsed = parseGitHubRemoveWorktreeInput(input)
    const attached = attachedThreads(parsed.path)
    if (attached) throw new WorktreeRemovalError('threads-attached', attached)
    return service.removeWorktree(parsed)
  })
  ipcMain.handle(IPC_CHANNELS.github.resolveWorktreeBase, (_event, input: unknown) =>
    service.resolveWorktreeBase(parseGitHubWorkspaceInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.getWorktreeStatus, (_event, input: unknown) =>
    service.getWorktreeStatus(parseGitHubWorktreePathInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.scanWorktreeCleanup, (_event, input: unknown) =>
    service.scanWorktreeCleanup(parseWorktreeCleanupScanInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.removeWorktreeCleanup, async (_event, input: unknown) => {
    const parsed = parseWorktreeCleanupRemoveInput(input)
    const refused = parsed.targets.flatMap(target => { const attached = attachedThreads(target.path); return attached ? [{ path: target.path, ok: false, message: attached }] : [] })
    const removable = parsed.targets.filter(target => !refused.some(entry => entry.path === target.path))
    const removed = removable.length ? await service.removeWorktreeCleanup({ ...parsed, targets: removable }) : []
    return [...removed, ...refused]
  })
  ipcMain.handle(IPC_CHANNELS.github.getRepoConfig, (_event, input: unknown) =>
    service.repoConfigSnapshot(parseRepoConfigInput(input).rootPath)
  )
  ipcMain.handle(IPC_CHANNELS.github.approveRepoHook, (_event, input: unknown) => {
    const { rootPath, kind, contentHash } = parseApproveRepoHookInput(input)
    return service.approveRepoHook(rootPath, kind, contentHash)
  })
  ipcMain.handle(IPC_CHANNELS.repository.getWorktreeTemplate, (_event, input: unknown) =>
    service.getWorktreeTemplate(parseRepoConfigInput(input).rootPath)
  )
  ipcMain.handle(IPC_CHANNELS.repository.saveWorktreeTemplate, (_event, input: unknown) => {
    const { rootPath, ...rest } = parseSaveWorktreeTemplateInput(input)
    return service.saveWorktreeTemplate(rootPath, rest)
  })
  ipcMain.handle(IPC_CHANNELS.repository.previewWorktreeTemplate, (_event, input: unknown) =>
    service.previewWorktreeTemplate(parseRepoConfigInput(input).rootPath)
  )
  ipcMain.handle(IPC_CHANNELS.repository.trustWorktreeSensitiveCopy, (_event, input: unknown) => {
    const { rootPath, contentHash, trusted } = parseTrustWorktreeSensitiveCopyInput(input)
    return service.trustWorktreeSensitiveCopy(rootPath, contentHash, trusted)
  })
  ipcMain.handle(IPC_CHANNELS.github.listPullRequests, (_event, input: unknown) =>
    service.listPullRequests(parseGitHubPullRequestListInput(input))
  )
  // The status bar polls this (OXE-516): a kept reading answers at once while gh reads again; with `poll`, a first
  // reading still on its way answers `{ pending: true }`.
  ipcMain.handle(IPC_CHANNELS.github.getPullRequestStatus, (_event, input: unknown) => {
    const read = service.getPullRequestStatus(parseGitHubWorkspaceInput(input), 'poll')
    return isPoll(input) ? answerWithin<GitHubPrStatus | GitHubPending | null>(read, POLL_ANSWER_MS, () => ({ pending: true })) : read
  })
  ipcMain.handle(IPC_CHANNELS.github.setPullRequestAutoMerge, (_event, input: unknown) =>
    service.setPullRequestAutoMerge(parseGitHubPrAutoMergeInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.createPullRequest, (_event, input: unknown) =>
    service.createPullRequest(parseGitHubCreatePullRequestInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.listCommits, (_event, input: unknown) =>
    service.listCommits(parseGitHubWorkspaceInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.getCommitDetails, (_event, input: unknown) =>
    service.getCommitDetails(parseGitHubCommitDetailsInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.listReleases, (_event, input: unknown) =>
    service.listReleases(parseGitHubWorkspaceInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.createRelease, (_event, input: unknown) =>
    service.createRelease(parseGitHubCreateReleaseInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.listWorkflows, (_event, input: unknown) =>
    service.listWorkflows(parseGitHubWorkspaceInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.listWorkflowRuns, (_event, input: unknown) =>
    service.listWorkflowRuns(parseGitHubWorkspaceInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.getWorkflowRunDetails, (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('Invalid workflow run details input')
    const { rootPath, runId } = input as { rootPath?: unknown; runId?: unknown }
    if (typeof rootPath !== 'string' || !rootPath) throw new Error('rootPath is required')
    if (typeof runId !== 'number' || !Number.isFinite(runId)) throw new Error('runId must be a number')
    return service.getWorkflowRunDetails({ rootPath, runId })
  })
  ipcMain.handle(IPC_CHANNELS.github.runWorkflow, (_event, input: unknown) =>
    service.runWorkflow(parseGitHubWorkflowRunInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.rerunRun, (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('Invalid rerun input')
    const { rootPath, runId, failedOnly } = input as { rootPath?: unknown; runId?: unknown; failedOnly?: unknown }
    if (typeof rootPath !== 'string' || !rootPath) throw new Error('rootPath is required')
    if (typeof runId !== 'number' || !Number.isFinite(runId)) throw new Error('runId must be a number')
    return service.rerunRun({ rootPath, runId, failedOnly: failedOnly === true })
  })
  ipcMain.handle(IPC_CHANNELS.github.getRunLogs, (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('Invalid run-logs input')
    const { rootPath, runId, failedOnly } = input as { rootPath?: unknown; runId?: unknown; failedOnly?: unknown }
    if (typeof rootPath !== 'string' || !rootPath) throw new Error('rootPath is required')
    if (typeof runId !== 'number' || !Number.isFinite(runId)) throw new Error('runId must be a number')
    return service.getRunLogs({ rootPath, runId, failedOnly: failedOnly === true })
  })
  ipcMain.handle(IPC_CHANNELS.github.listCheckpoints, (_event, input: unknown) =>
    service.listCheckpoints(parseGitHubWorkspaceInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.createCheckpoint, (_event, input: unknown) =>
    service.createCheckpoint(parseGitHubCreateCheckpointInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.restoreCheckpoint, (_event, input: unknown) =>
    mutate(parseGitHubRestoreCheckpointInput(input), parsed => service.restoreCheckpoint(parsed))
  )
  ipcMain.handle(IPC_CHANNELS.github.deleteCheckpoint, (_event, input: unknown) =>
    service.deleteCheckpoint(parseGitHubDeleteCheckpointInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.listConnectedRepositories, (_event, input: unknown) =>
    service.listConnectedRepositories(parseGitHubWorkspaceInput(input))
  )
  ipcMain.handle(IPC_CHANNELS.github.connectRepository, (_event, input: unknown) =>
    service.connectRepository(parseGitHubConnectRepositoryInput(input))
  )

  return service
}
