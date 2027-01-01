/**
 * Working tree, history-free repository operations: status, staging,
 * committing, pushing, branches and worktrees. Everything here is git; only
 * getWorkspaceStatus reaches gh, and only for the repository summary.
 */
import { join } from 'node:path'
import type {
  GitHubBranch,
  GitHubCreateBranchInput,
  GitHubCreateWorktreeInput,
  GitHubFileChange,
  GitHubMessageResult,
  GitHubRemoveWorktreeInput,
  GitHubWorkspaceInput,
  GitHubWorkspaceStatus,
  GitHubWorktree,
  GitHubWorktreeBase,
  GitHubWorktreePathInput,
  GitHubWorktreeStatus,
  GitHubFileInput,
  GitHubCommitInput,
  GitHubCliStatus
} from '../../../../shared/types/github'
import { countStatusLines, emptyRepositorySummary, inferCommitArea, inferCommitType, isAbsolutePath, ok, parseStatusLine, parseWorktreePorcelain, parseWorktreeStatusPorcelainV2, splitPair, summarizeCommitFiles } from './parsers'
import type { PersonGit } from '../../utils/safe-git-person'
import type { BackgroundReadMode } from '../../utils/background-read'
import { mainMessage, type MainMessage } from '../../../../shared/messages'

/** A person-started push, switch or worktree ran without the repository's hooks (utils/safe-git-person.ts). */
const HOOKS_SKIPPED: MainMessage = mainMessage('git.hooks.skipped', {})
const withNotices = (result: GitHubMessageResult, notices: MainMessage[]): GitHubMessageResult => notices.length ? { ...result, notices } : result
import type { GhExec } from './gh-exec'
import { loadRepoConfig, loadWorktreeTemplate } from '../repo-config/loader'
import { formatHookOutputTail, runHook } from '../repo-config/hook-runner'
import { createSharedLinksDetailed } from '../repo-config/shared-dirs'
import { copyIncludedFiles, extractSensitivePatterns, type IgnoredFilter } from '../repo-config/worktree-include'
import { planWorktreeTemplate } from '../repo-config/template-planner'
import { readWorktreeTemplate, saveWorktreeTemplate } from '../repo-config/template-writer'
import { englishText } from '../../agent-text'
import type { RepoHookTrust } from '../repo-config/trust'
import { longPath, removeWorktreeSafely } from './worktree-removal'
import type {
  WorktreeHookStatus,
  WorktreeProvisionReport,
  WorktreeTemplateConfig,
  WorktreeTemplateDryRun,
  WorktreeTemplateSaveInput
} from '../../../../shared/types/repo-config'

export interface WorktreeLifecycleDeps {
  trust: RepoHookTrust
  /** Stops terminals whose cwd is inside `dir`; returns the pane ids stopped. */
  stopTerminalsWithin?: (dir: string) => string[]
}

export class GitHubRepositoryService {
  private lifecycle: WorktreeLifecycleDeps | null = null

  constructor(private readonly gh: GhExec) {}

  /**
   * Wired after construction because the terminal manager is built first and
   * the collaborators here predate it. Without it, removal still gets the
   * structural/dirty checks, just not hooks or terminal teardown.
   */
  configureWorktreeLifecycle(deps: WorktreeLifecycleDeps): void {
    this.lifecycle = deps
  }

  async getCliStatus(input: GitHubWorkspaceInput, mode?: BackgroundReadMode): Promise<GitHubCliStatus> {
    return this.gh.detectCli(input.rootPath, mode)
  }

  async getWorkspaceStatus(input: GitHubWorkspaceInput): Promise<GitHubWorkspaceStatus> {
    const cli = await this.gh.detectCli(input.rootPath)
    const isGitRepository = await this.gh.isGitRepository(input.rootPath)

    if (!isGitRepository) {
      return {
        cli,
        repository: emptyRepositorySummary(),
        isGitRepository: false,
        branch: null,
        lastCommit: null,
        lastCommitRelative: null,
        lastPushRelative: null,
        staged: 0,
        modified: 0,
        untracked: 0,
        ahead: 0,
        behind: 0,
        hasUncommittedChanges: false,
        changes: []
      }
    }

    // Parallelize 5 independent git calls + repo summary (network).
    // Without Promise.all these would serialize ~500ms; in parallel they hit ~100-150ms.
    const [repository, branchRaw, lastCommitRaw, lastPushRaw, statusRaw, revListRaw] = await Promise.all([
      this.gh.getRepositorySummary(input.rootPath),
      this.gh.tryGit(['branch', '--show-current'], input.rootPath),
      this.gh.tryGit(['log', '-1', '--format=%h|%cr'], input.rootPath),
      this.gh.tryGit(['log', '-1', '--format=%cr', '@{u}'], input.rootPath),
      this.gh.tryGit(['status', '--porcelain=v1', '--untracked-files=all'], input.rootPath),
      this.gh.tryGit(['rev-list', '--left-right', '--count', 'HEAD...@{u}'], input.rootPath)
    ])

    const branch = branchRaw.trim() || null
    const [lastCommit, lastCommitRelative] = splitPair(lastCommitRaw)
    const lastPushRelative = lastPushRaw.trim() || null
    const statusLines = statusRaw.split('\n').filter(Boolean)
    const counts = countStatusLines(statusLines)
    const changes = statusLines.map(parseStatusLine).filter((change): change is GitHubFileChange => change !== null)
    const [aheadRaw, behindRaw] = splitPair(revListRaw, /\s+/)

    return {
      cli,
      repository,
      isGitRepository: true,
      branch,
      lastCommit,
      lastCommitRelative,
      lastPushRelative,
      staged: counts.staged,
      modified: counts.modified,
      untracked: counts.untracked,
      ahead: Number.parseInt(aheadRaw ?? '0', 10) || 0,
      behind: Number.parseInt(behindRaw ?? '0', 10) || 0,
      hasUncommittedChanges: statusLines.length > 0,
      changes
    }
  }

  /** Network calls need the person (utils/safe-git-person.ts); without one, git has no transport and fails. */
  async fetch(input: GitHubWorkspaceInput, person?: PersonGit): Promise<GitHubMessageResult> {
    await this.network(['fetch', '--all', '--prune'], input.rootPath, person)
    return ok('Fetch complete.')
  }

  /**
   * Fast-forward only pull. Safe default for the Status "Update" action —
   * diverged branches fail with a clear error instead of creating a merge.
   */
  async pullFfOnly(input: GitHubWorkspaceInput, person?: PersonGit): Promise<GitHubMessageResult> {
    if (await this.gh.hasWorkingTreeChanges(input.rootPath)) {
      throw new Error('The working tree has changes. Commit or stash them before updating the branch.')
    }
    await this.network(['pull', '--ff-only'], input.rootPath, person)
    return ok('Branch atualizada (fast-forward).')
  }

  async stageAll(input: GitHubWorkspaceInput): Promise<GitHubMessageResult> {
    await this.gh.runGit(['add', '-A'], input.rootPath)
    return ok('Arquivos adicionados ao stage.')
  }

  async unstageAll(input: GitHubWorkspaceInput): Promise<GitHubMessageResult> {
    // A pathspec reset affects only the index, including paths beyond the status preview and unborn HEAD.
    await this.gh.runGit(['reset', '--', ':/'], input.rootPath)
    return ok('Arquivos removidos do stage.')
  }

  async stageFile(input: GitHubFileInput): Promise<GitHubMessageResult> {
    await this.gh.runGit(['add', '--', input.path], input.rootPath)
    return ok(`${input.path} adicionado ao stage.`)
  }

  async unstageFile(input: GitHubFileInput): Promise<GitHubMessageResult> {
    try {
      await this.gh.runGit(['restore', '--staged', '--', input.path], input.rootPath)
    } catch {
      // `restore --staged` needs HEAD. Repositories before their first commit
      // fall back to removing the path from the index while keeping the file.
      try {
        await this.gh.runGit(['reset', 'HEAD', '--', input.path], input.rootPath)
      } catch {
        await this.gh.runGit(['rm', '--cached', '--', input.path], input.rootPath)
      }
    }
    return ok(`${input.path} removido do stage.`)
  }

  async commit(input: GitHubCommitInput): Promise<GitHubMessageResult> {
    await this.gh.runGit(['commit', '-m', input.message], input.rootPath)
    return ok('Commit criado.')
  }

  async generateCommitMessage(input: GitHubWorkspaceInput): Promise<GitHubMessageResult> {
    const [staged, unstaged, untracked] = await Promise.all([
      this.gh.tryGit(['diff', '--cached', '--name-status'], input.rootPath).then((r) => r.trim()),
      this.gh.tryGit(['diff', '--name-status'], input.rootPath).then((r) => r.trim()),
      this.gh.tryGit(['ls-files', '--others', '--exclude-standard'], input.rootPath).then((r) => r.trim())
    ])
    const source = staged || unstaged || untracked
    if (!source) return ok('chore: update workspace')

    const files = source.split('\n').filter(Boolean).map((line) => line.split(/\s+/).at(-1) ?? '').filter(Boolean)
    const firstFile = files[0] ?? 'workspace'
    const area = inferCommitArea(files)
    const type = inferCommitType(files, source)
    const summary = summarizeCommitFiles(files, source)

    return ok(`${type}${area ? `(${area})` : ''}: ${summary || `update ${firstFile}`}`)
  }

  async pushReviewedAutomation(rootPath: string, branch: string, commit: string, person: PersonGit): Promise<void> {
    if (!/^automation\/[\w.-]+$/.test(branch) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) {
      throw new Error('Invalid automation destination.')
    }
    // A new checkout or commit after review must not change the source of the push.
    await this.network(['push', 'origin', commit + ':refs/heads/' + branch], rootPath, person)
  }

  async push(input: GitHubWorkspaceInput, person?: PersonGit): Promise<GitHubMessageResult> {
    await this.network(['push'], input.rootPath, person)
    return withNotices(ok('Push complete.'), person ? [HOOKS_SKIPPED] : [])
  }

  async commitAndPush(input: GitHubCommitInput, person?: PersonGit): Promise<GitHubMessageResult> {
    await this.commit(input)
    await this.push(input, person)
    return withNotices(ok('Commit and push complete.'), person ? [HOOKS_SKIPPED] : [])
  }

  async listBranches(input: GitHubWorkspaceInput): Promise<GitHubBranch[]> {
    const raw = await this.gh.runGit(['branch', '--all', '--format=%(refname:short)|%(HEAD)'], input.rootPath)
    return raw.split('\n').filter(Boolean).map((line) => {
      const [nameRaw, currentRaw] = line.split('|')
      const name = (nameRaw ?? '').replace(/^remotes\/origin\//, 'origin/').trim()
      return {
        name,
        current: currentRaw?.trim() === '*',
        remote: name.startsWith('origin/')
      }
    }).filter((branch) => branch.name !== 'origin' && !branch.name.endsWith('/HEAD'))
  }

  async createBranch(input: GitHubCreateBranchInput, person?: PersonGit): Promise<GitHubMessageResult> {
    if (input.checkout && input.name.startsWith('origin/')) {
      await this.network(['switch', '--track', input.name], input.rootPath, person)
      return withNotices(ok(`Branch local criada rastreando ${input.name}.`), person ? [HOOKS_SKIPPED] : [])
    }
    await this.network(input.checkout ? ['switch', '-c', input.name] : ['branch', input.name], input.rootPath, person)
    return withNotices(ok(input.checkout ? `Branch ${input.name} criada e selecionada.` : `Branch ${input.name} criada.`), person && input.checkout ? [HOOKS_SKIPPED] : [])
  }

  async checkoutBranch(input: { rootPath: string; name: string; force?: boolean }, person?: PersonGit): Promise<GitHubMessageResult> {
    if (!input.force && await this.gh.hasWorkingTreeChanges(input.rootPath)) {
      throw new Error('The working tree has changes. Confirm a forced checkout, or commit or stash them first.')
    }

    if (input.name.startsWith('origin/')) {
      const localName = input.name.slice('origin/'.length)
      const localRef = await this.gh.tryGit(['rev-parse', '--verify', `refs/heads/${localName}`], input.rootPath)
      if (localRef.trim()) {
        await this.network(['switch', localName], input.rootPath, person)
        return withNotices(ok(`Branch ${localName} selecionada.`), person ? [HOOKS_SKIPPED] : [])
      }

      await this.network(['switch', '--track', '-c', localName, input.name], input.rootPath, person)
      return withNotices(ok(`Branch ${localName} criada rastreando ${input.name}.`), person ? [HOOKS_SKIPPED] : [])
    }

    await this.network(['switch', input.name], input.rootPath, person)
    return withNotices(ok(`Branch ${input.name} selecionada.`), person ? [HOOKS_SKIPPED] : [])
  }

  async listWorktrees(input: GitHubWorkspaceInput): Promise<GitHubWorktree[]> {
    const raw = await this.gh.tryGit(['worktree', 'list', '--porcelain'], input.rootPath)
    if (!raw.trim()) return []
    return parseWorktreePorcelain(raw, input.rootPath)
  }

  /**
   * Resolves the ref a new worktree branch should start from.
   *
   * Order: the remote's own HEAD (`refs/remotes/origin/HEAD`, what `git clone`
   * records as the default branch) → a conventional remote branch → a
   * conventional local branch → `HEAD`. Pure git, no `gh`, so it stays fast
   * enough to run every time the create form opens.
   *
   * Falling all the way through to `HEAD` reproduces git's own default. That is
   * only correct for a repo with no remote and no main/master; everywhere else
   * one of the earlier steps wins, which is the whole point — a hotfix branch
   * must not silently inherit whatever the main worktree left checked out.
   */
  async resolveWorktreeBase(input: GitHubWorkspaceInput): Promise<GitHubWorktreeBase> {
    // One round of two processes (OXE-501): the remotes, and every ref the order below may pick, with the symbolic
    // target of each remote's HEAD. One process per candidate, in turn, cost ~30 ms each on Windows before the Changes
    // panel could ask for its summary.
    const [remoteList, refList] = await Promise.all([
      this.gh.tryGit(['remote'], input.rootPath),
      this.gh.tryGit(['for-each-ref', '--format=%(refname)%00%(symref:short)', 'refs/remotes/', 'refs/heads/main', 'refs/heads/master'], input.rootPath)
    ])
    const remotes = remoteList
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const remoteName = remotes.includes('origin') ? 'origin' : remotes[0] ?? null
    const refs = new Map<string, string>()
    for (const line of refList.split('\n')) {
      const [name, target = ''] = line.trim().split('\0')
      if (name) refs.set(name, target)
    }

    if (remoteName) {
      const head = refs.get(`refs/remotes/${remoteName}/HEAD`)?.trim()
      if (head) return { baseRef: head, remoteName, isRemote: true }

      for (const candidate of ['main', 'master', 'develop']) {
        if (refs.has(`refs/remotes/${remoteName}/${candidate}`)) return { baseRef: `${remoteName}/${candidate}`, remoteName, isRemote: true }
      }
    }

    for (const candidate of ['main', 'master']) {
      if (refs.has(`refs/heads/${candidate}`)) return { baseRef: candidate, remoteName, isRemote: false }
    }

    return { baseRef: 'HEAD', remoteName, isRemote: false }
  }

  /**
   * Cheap per-worktree state for the removal confirmation and the panel list.
   * Runs inside the worktree itself, so it reports that tree's index and not
   * the main one's.
   */
  async getWorktreeStatus(input: GitHubWorktreePathInput): Promise<GitHubWorktreeStatus> {
    const raw = await this.gh.tryGit(['status', '--porcelain=v2', '--branch'], input.path)
    return { path: input.path, ...parseWorktreeStatusPorcelainV2(raw) }
  }

  /** Without `person`, a fetchBase fetch has no transport and becomes the stale-base warning below. */
  async createWorktree(input: GitHubCreateWorktreeInput, person?: PersonGit): Promise<GitHubMessageResult> {
    const absolutePath = isAbsolutePath(input.path) ? input.path : join(input.rootPath, '..', input.path)
    // A base ref only means anything when git is creating the branch; checking
    // out an existing branch already has a start point of its own.
    const baseRef = input.createBranch ? input.baseRef?.trim() || null : null

    // A stale local copy of `origin/main` is indistinguishable from a fresh one
    // until you fetch, so a base the user believes is the remote tip may not be.
    // Fetch failures are reported, not thrown: being offline should degrade the
    // guarantee, not block the worktree.
    const earlier: MainMessage[] = person ? [HOOKS_SKIPPED] : []
    if (baseRef && input.fetchBase) {
      const remoteName = baseRef.includes('/') ? baseRef.slice(0, baseRef.indexOf('/')) : null
      if (remoteName) {
        try {
          await this.network(['fetch', remoteName, '--prune'], input.rootPath, person)
        } catch {
          earlier.push(mainMessage('git.base.maybeStale', { branch: baseRef }))
        }
      }
    }

    const args = ['worktree', 'add']
    if (input.createBranch) {
      args.push('-b', input.branch, absolutePath)
      if (baseRef) args.push(baseRef)
    } else {
      args.push(absolutePath, input.branch)
    }
    await this.network(args, input.rootPath, person)

    // The folder by its long name: on Windows a temp path can come in 8.3 form (RUNNER~1), which git never reports, so
    // a removal by the path shown here would not find it (HML on #477).
    const shownPath = longPath(absolutePath)
    const created = baseRef
      ? mainMessage('worktree.createdFrom', { path: shownPath, branch: input.branch, base: baseRef })
      : mainMessage('worktree.created', { path: shownPath, branch: input.branch })
    const prepared = await this.prepareNewWorktree(input.rootPath, absolutePath)
    const notices = [created, ...earlier, ...prepared.notices]
    // C3 (FINDING L): the window words `notices` in the person's language; `message` is the English text, for agents
    // (the MCP tool) and logs.
    return { ...withNotices(ok(notices.map(englishText).join(' ')), notices), report: prepared.report }
  }

  /** Resolves the canonical primary checkout for `rootPath` (never a linked worktree path when resolvable). */
  async resolvePrimaryRoot(rootPath: string): Promise<string> {
    return (await this.mainCheckout(rootPath)) ?? rootPath
  }

  /** Pure read-only dry-run of the declarative worktree template for `rootPath`'s canonical primary checkout. */
  async previewWorktreeTemplate(rootPath: string): Promise<WorktreeTemplateDryRun> {
    const primaryRoot = await this.resolvePrimaryRoot(rootPath)
    return planWorktreeTemplate({
      primaryRoot,
      trust: this.lifecycle?.trust,
      isSharedDirIgnored: this.isSharedDirsIgnored(primaryRoot),
      isFileIgnored: this.isFilesIgnored(primaryRoot)
    })
  }

  /** Reads declarative worktree template state (`oxe.yaml` / `.worktreeinclude` / merged sources) for the primary repo. */
  async getWorktreeTemplate(rootPath: string): Promise<WorktreeTemplateConfig> {
    const primaryRoot = await this.resolvePrimaryRoot(rootPath)
    return readWorktreeTemplate(primaryRoot, this.lifecycle?.trust)
  }

  /** Saves `oxe.yaml` worktree fields and `.worktreeinclude` atomically on the canonical primary repo root. */
  async saveWorktreeTemplate(rootPath: string, input: WorktreeTemplateSaveInput): Promise<WorktreeTemplateConfig> {
    const primaryRoot = await this.resolvePrimaryRoot(rootPath)
    return saveWorktreeTemplate(primaryRoot, input, this.lifecycle?.trust)
  }

  /** Approves or revokes sensitive-pattern copy opt-in for the canonical primary repo root, verified by content hash. */
  async trustWorktreeSensitiveCopy(rootPath: string, contentHash: string, trusted: boolean): Promise<WorktreeTemplateConfig> {
    const primaryRoot = await this.resolvePrimaryRoot(rootPath)
    const trust = this.lifecycle?.trust
    if (!trust) throw new Error('Worktree trust store is not configured.')
    const current = await readWorktreeTemplate(primaryRoot, trust)
    if (trusted) {
      if (current.sensitivePatterns.length === 0 || current.sensitiveHash !== contentHash) {
        throw new Error('The sensitive worktree patterns changed since they were shown. Review the template and approve again.')
      }
      trust.approveSensitiveCopy(primaryRoot, current.sensitivePatterns)
    } else {
      trust.revokeSensitiveCopy(primaryRoot)
    }
    return readWorktreeTemplate(primaryRoot, trust)
  }

  /**
   * Applies the repo's declarative template to a worktree that now exists: shared links
   * first (validated via git check-ignore), then `worktree.copyFiles` / `.worktreeinclude`
   * copies (with sensitive opt-in gate), then the setup hook (trust evaluated on canonical
   * primary checkout). Nothing here may fail creation — every outcome becomes a C3 notice
   * plus a structured `WorktreeProvisionReport`.
   */
  private async prepareNewWorktree(
    rootPath: string,
    worktreePath: string
  ): Promise<{ notices: MainMessage[]; report: WorktreeProvisionReport }> {
    const branchConfig = (await loadRepoConfig(worktreePath)) ?? (await loadRepoConfig(rootPath))
    // Shared links, copied files, and trust all follow the canonical primary checkout,
    // whatever checkout the worktree is made from (SECURITY #471 + OXE-444).
    const main = await this.mainCheckout(rootPath)
    const trustRoot = main ?? rootPath
    const mainLoaded = main ? await loadWorktreeTemplate(main) : null
    const mainConfig = mainLoaded?.config ?? null

    const sharedReport =
      main && mainConfig && mainConfig.worktree.sharedDirectories.length > 0
        ? await createSharedLinksDetailed(main, worktreePath, mainConfig.worktree.sharedDirectories, {
            isIgnored: this.isSharedDirsIgnored(main)
          })
        : { linked: [], skipped: [], notices: [] }

    const copyPatterns = mainConfig?.worktree.copyFiles ?? []
    const sensitivePatterns = extractSensitivePatterns(copyPatterns)
    const sensitiveApproved =
      main && sensitivePatterns.length > 0
        ? Boolean(this.lifecycle?.trust.isSensitiveCopyTrusted(main, sensitivePatterns))
        : false
    const copyReport =
      main && copyPatterns.length > 0
        ? await copyIncludedFiles(main, worktreePath, copyPatterns, this.isFilesIgnored(worktreePath), { sensitiveApproved })
        : { copied: [], skipped: [], sensitivePending: [], notices: [] }

    let hookStatus: WorktreeHookStatus = 'none'
    let hookOutputTail: string | undefined
    const hookNotices: MainMessage[] = []
    const setup = mainConfig?.scripts.setup ?? branchConfig?.scripts.setup
    if (setup) {
      if (!this.lifecycle?.trust.isTrusted(trustRoot, 'setup', setup)) {
        hookStatus = 'skipped-untrusted'
        hookNotices.push(mainMessage('worktree.setup.notApproved', {}))
      } else {
        const outcome = await runHook(setup, {
          cwd: worktreePath,
          env: {
            OXE_ROOT_PATH: trustRoot,
            OXE_WORKTREE_PATH: worktreePath,
            OXE_WORKSPACE_NAME: worktreePath.replace(/\\/g, '/').split('/').pop() ?? ''
          }
        })
        if (outcome.status === 'passed') {
          hookStatus = 'passed'
          hookNotices.push(mainMessage('worktree.setup.complete', {}))
        } else if (outcome.status === 'failed') {
          hookStatus = 'failed'
          hookOutputTail = formatHookOutputTail(outcome.output)
          hookNotices.push(mainMessage('worktree.setup.failed', { exitCode: outcome.exitCode }))
        } else {
          hookStatus = 'unverifiable'
          hookOutputTail = formatHookOutputTail(outcome.output)
          hookNotices.push(mainMessage('worktree.setup.unverified', {}))
        }
      }
    }

    const notices = [...sharedReport.notices, ...copyReport.notices, ...hookNotices]
    const report: WorktreeProvisionReport = {
      sources: mainLoaded?.sources ?? branchConfig?.sources ?? [],
      linked: sharedReport.linked,
      copied: copyReport.copied,
      skipped: [...sharedReport.skipped, ...copyReport.skipped],
      sensitivePending: copyReport.sensitivePending,
      hookStatus,
      ...(hookOutputTail ? { hookOutputTail } : {}),
      notices
    }
    return { notices, report }
  }

  /**
   * The person path for what the person started: network calls, and the checkouts (switch, worktree add), which let
   * git-lfs download content. Without a person: local git, no transport, LFS files stay pointers.
   */
  private network(args: string[], rootPath: string, person: PersonGit | undefined): Promise<string> {
    return person ? this.gh.runPersonGit(args, rootPath, person) : this.gh.runGit(args, rootPath)
  }

  /**
   * Checks which repo-relative file paths are ignored by Git (`git check-ignore -z --stdin`).
   * Returns `null` when git could not tell so copy fails closed.
   */
  private isFilesIgnored(cwd: string): IgnoredFilter {
    return async (paths: string[]): Promise<Set<string> | null> => {
      const result = await this.gh.git(['check-ignore', '-z', '--stdin'], cwd, paths.join('\0') + '\0')
      if (result.status === 1) return new Set()
      return result.status === 0 ? new Set((result.stdout ?? '').split('\0').filter(Boolean)) : null
    }
  }

  /**
   * Checks which repo-relative directories are BOTH ignored by `git check-ignore` AND contain zero tracked files
   * (`git ls-files`). Returns `null` when git cannot answer so linking fails closed.
   */
  private isSharedDirsIgnored(cwd: string): (directories: string[]) => Promise<Set<string> | null> {
    return async (directories: string[]): Promise<Set<string> | null> => {
      if (directories.length === 0) return new Set()
      const stdin = directories.map((d) => `${d.replace(/\/+$/, '')}/`).join('\0') + '\0'
      const ignoredRes = await this.gh.git(['check-ignore', '-z', '--stdin'], cwd, stdin)
      if (ignoredRes.status !== 0 && ignoredRes.status !== 1) return null
      const ignored = new Set(
        ignoredRes.status === 0
          ? (ignoredRes.stdout ?? '').split('\0').filter(Boolean).map((p) => p.replace(/\/+$/, ''))
          : []
      )
      if (ignored.size === 0) return ignored

      // Extra guard: a folder with already-committed files must never be symlinked even if added to .gitignore later.
      const trackedRes = await this.gh.git(['ls-files', '-z', '--', ...ignored], cwd)
      if (trackedRes.status !== 0) return null
      const trackedFiles = (trackedRes.stdout ?? '').split('\0').filter(Boolean)
      for (const dir of [...ignored]) {
        const prefix = `${dir}/`
        if (trackedFiles.some((file) => file === dir || file.startsWith(prefix))) {
          ignored.delete(dir)
        }
      }
      return ignored
    }
  }

  /**
   * The repository's main working tree, or null when it is bare or git cannot tell. Created from the main working tree
   * itself (its git dir is the common dir), that is rootPath's own top level, which also holds for a repository made
   * with --separate-git-dir, where `worktree list` names the git dir. From a linked worktree, git's first
   * `worktree list -z` entry (NUL-separated, so no path is ever cut or quoted). SECURITY review of #471.
   */
  private async mainCheckout(rootPath: string): Promise<string | null> {
    const [gitDir, commonDir, top] = (await this.gh.tryGit(['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel'], rootPath))
      .split(/\r?\n/).map(line => line.trim())
    const fold = (path: string) => (process.platform === 'win32' ? path.replace(/\\/g, '/').toLowerCase() : path)
    if (gitDir && commonDir && top && fold(gitDir) === fold(commonDir)) return top
    const fields = (await this.gh.tryGit(['worktree', 'list', '--porcelain', '-z'], rootPath)).split('\0')
    const first = fields.slice(0, Math.max(0, fields.indexOf('')))
    const path = first.find(field => field.startsWith('worktree '))?.slice('worktree '.length)
    return path && !first.includes('bare') ? path : null
  }

  async removeWorktree(input: GitHubRemoveWorktreeInput): Promise<GitHubMessageResult> {
    if (!this.lifecycle) {
      // Not wired (tests, headless use): keep the original behaviour exactly.
      const args = ['worktree', 'remove']
      if (input.force) args.push('--force')
      args.push(input.path)
      await this.gh.runGit(args, input.rootPath)
      return ok(`Worktree em ${input.path} removido.`)
    }
    return removeWorktreeSafely({ gh: this.gh, ...this.lifecycle }, input)
  }
}
