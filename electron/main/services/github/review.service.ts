/**
 * Code review surface: pull requests, commit history and releases. These are
 * read-mostly and mostly gh; they share the repository summary cache with the
 * other collaborators so commit URLs cost nothing extra.
 */
import type {
  GitHubCommit,
  GitHubCommitDetails,
  GitHubCreatePullRequestInput,
  GitHubCreateReleaseInput,
  GitHubMessageResult,
  GitHubPrAutoMergeInput,
  GitHubPrStatus,
  GitHubPullRequest,
  GitHubPullRequestListInput,
  GitHubRelease,
  GitHubWorkspaceInput
} from '../../../../shared/types/github'
import { normalizeCommitBody, nullableString, ok, parseJsonArray, readLogin, toNumber, toStringValue } from './parsers'
import type { GhExec } from './gh-exec'
import { parsePullRequestStatus } from './pr-status'
import { BackgroundRead, type BackgroundReadMode } from '../../utils/background-read'

/** OXE-516: `gh pr view` is a network call; a poll's read ends by this, and its answer is kept per root. */
const PR_STATUS_TIMEOUT_MS = 20_000

export class GitHubReviewService {
  /**
   * The checked-out branch's pull request, per root (OXE-516). Every open conversation polls it, and each window focus
   * did too: a reading answers for 20 s, then still answers at once (up to 10 min) while one new `gh pr view` runs;
   * a read that fails (a timeout, gh down) waits 30 s, doubling to 5 min, before the next.
   */
  private readonly prStatus = new BackgroundRead<GitHubPrStatus | null>({ freshMs: 20_000, staleMs: 10 * 60_000, backoffMs: 30_000, maxBackoffMs: 5 * 60_000, now: () => this.gh.now() })

  constructor(private readonly gh: GhExec) {}
  /** Only an explicit review request to the authenticated account may trigger an automation. */
  async listReviewRequestedPrs(rootPath: string) {
    const raw = await this.gh.runGh([
      'pr', 'list', '--state', 'open', '--search', 'review-requested:@me', '--limit', '50',
      '--json', 'number,title,url,headRefName,headRefOid'
    ], rootPath)
    return parseJsonArray<Record<string, unknown>>(raw).map(item => ({
      requestedForViewer: true,
      number: toNumber(item.number),
      title: toStringValue(item.title),
      url: nullableString(item.url),
      headRefName: nullableString(item.headRefName),
      headRefOid: nullableString(item.headRefOid)
    }))
  }

  async listPullRequests(input: GitHubPullRequestListInput): Promise<GitHubPullRequest[]> {
    const raw = await this.gh.runGh(['pr', 'list', '--state', input.state, '--limit', '50', '--json', 'number,title,state,author,url,headRefName,baseRefName,updatedAt'], input.rootPath)
    return parseJsonArray<Record<string, unknown>>(raw).map((item) => ({
      number: toNumber(item.number),
      title: toStringValue(item.title),
      state: toStringValue(item.state),
      author: readLogin(item.author),
      url: nullableString(item.url),
      headRefName: nullableString(item.headRefName),
      baseRefName: nullableString(item.baseRefName),
      updatedAt: nullableString(item.updatedAt)
    }))
  }

  /**
   * The pull request of the checked-out branch, or null when there is none (or gh is unavailable). `poll` (the status
   * bar) may answer from a reading up to 10 min old while it reads again; `fresh` (the default: an agent's ask) never
   * answers with one older than 20 s.
   */
  getPullRequestStatus(input: GitHubWorkspaceInput, mode: BackgroundReadMode = 'fresh'): Promise<GitHubPrStatus | null> {
    return this.prStatus.get(input.rootPath, () => this.readPullRequestStatus(input), mode)
  }

  /** The pull request changed on our side (a push, a new PR, auto-merge): its next ask reads gh again. */
  invalidatePullRequestStatus(rootPath: string): void {
    this.prStatus.invalidate(rootPath)
  }

  private async readPullRequestStatus(input: GitHubWorkspaceInput): Promise<GitHubPrStatus | null> {
    try {
      const raw = await this.gh.runGh(['pr', 'view', '--json', 'number,title,state,isDraft,url,headRefName,baseRefName,mergeable,reviewDecision,statusCheckRollup,autoMergeRequest'], input.rootPath, PR_STATUS_TIMEOUT_MS)
      return parsePullRequestStatus(raw)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // "no pull requests found for branch", local repo without remotes, dubious ownership, not a git repo, gh missing or signed out: nothing to show.
      if (/no pull requests? found|could not resolve|not a git repository|no git remotes? found|no default remote|dubious ownership|not logged|authenticate|executable file not found|ENOENT|gh: command not found/i.test(message)) return null
      throw error
    }
  }

  async setPullRequestAutoMerge(input: GitHubPrAutoMergeInput): Promise<GitHubMessageResult> {
    const args = input.enable ? ['pr', 'merge', String(input.number), '--auto', '--squash'] : ['pr', 'merge', String(input.number), '--disable-auto']
    const output = (await this.gh.runGh(args, input.rootPath).finally(() => this.invalidatePullRequestStatus(input.rootPath))).trim()
    return ok(output || (input.enable ? 'Auto-merge enabled.' : 'Auto-merge disabled.'))
  }

  async createPullRequest(input: GitHubCreatePullRequestInput): Promise<GitHubMessageResult> {
    const args = ['pr', 'create', '--title', input.title, '--body', input.body]
    if (input.base) args.push('--base', input.base)
    if (input.head) args.push('--head', input.head)
    if (input.draft) args.push('--draft')
    const url = (await this.gh.runGh(args, input.rootPath).finally(() => this.invalidatePullRequestStatus(input.rootPath))).trim()
    return ok(url || 'Pull request criada.')
  }

  async listCommits(input: GitHubWorkspaceInput): Promise<GitHubCommit[]> {
    const [raw, repo] = await Promise.all([
      this.gh.runGit(['log', '-50', '--format=%H%x1f%h%x1f%s%x1f%an%x1f%cI'], input.rootPath),
      this.gh.getRepositorySummary(input.rootPath)
    ])
    return raw.split('\n').filter(Boolean).map((line) => {
      const [oid, shortOid, message, author, committedDate] = line.split('\x1f')
      return {
        oid,
        shortOid,
        message,
        author: author || null,
        committedDate: committedDate || null,
        url: repo.url && oid ? `${repo.url}/commit/${oid}` : null
      }
    })
  }

  async getCommitDetails(input: { rootPath: string; oid: string }): Promise<GitHubCommitDetails> {
    const [repo, raw, filesRaw] = await Promise.all([
      this.gh.getRepositorySummary(input.rootPath),
      this.gh.runGit(['show', '-s', '--format=%H%x1f%h%x1f%s%x1f%B%x1f%an%x1f%cI', input.oid], input.rootPath),
      this.gh.tryGit(['show', '--numstat', '--format=', input.oid], input.rootPath)
    ])
    const [oid, shortOid, subject, bodyRaw, author, committedDate] = raw.split('\x1f')
    const files = filesRaw.split('\n').filter(Boolean).map((line) => {
      const [additionsRaw, deletionsRaw, ...pathParts] = line.split('\t')
      const binary = additionsRaw === '-' || deletionsRaw === '-'
      return {
        path: pathParts.join('\t'),
        additions: binary ? 0 : Number.parseInt(additionsRaw ?? '0', 10) || 0,
        deletions: binary ? 0 : Number.parseInt(deletionsRaw ?? '0', 10) || 0,
        binary
      }
    })
    const additions = files.reduce((sum, file) => sum + file.additions, 0)
    const deletions = files.reduce((sum, file) => sum + file.deletions, 0)

    return {
      oid,
      shortOid,
      message: subject,
      body: normalizeCommitBody(bodyRaw, subject),
      author: author || null,
      committedDate: committedDate || null,
      url: repo.url && oid ? `${repo.url}/commit/${oid}` : null,
      files,
      additions,
      deletions
    }
  }

  async listReleases(input: GitHubWorkspaceInput): Promise<GitHubRelease[]> {
    const raw = await this.gh.runGh(['release', 'list', '--limit', '50', '--json', 'tagName,name,isDraft,isPrerelease,publishedAt'], input.rootPath)
    return parseJsonArray<Record<string, unknown>>(raw).map((item) => ({
      tagName: toStringValue(item.tagName),
      name: nullableString(item.name),
      isDraft: item.isDraft === true,
      isPrerelease: item.isPrerelease === true,
      publishedAt: nullableString(item.publishedAt),
      url: null
    }))
  }

  async createRelease(input: GitHubCreateReleaseInput): Promise<GitHubMessageResult> {
    const args = ['release', 'create', input.tagName]
    if (input.title) args.push('--title', input.title)
    if (input.notes) args.push('--notes', input.notes)
    if (input.generateNotes !== false) args.push('--generate-notes')
    if (input.prerelease) args.push('--prerelease')
    if (input.draft) args.push('--draft')
    const output = (await this.gh.runGh(args, input.rootPath)).trim()
    return ok(output || `Release ${input.tagName} criada.`)
  }
}