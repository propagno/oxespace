import { createHash } from 'node:crypto'
import type { ReviewDiffFile } from '../../../../shared/schedule'
import type { WorktreeProvisionReport } from '../../../../shared/types/repo-config'
import { createThreadWorktree, type ThreadWorktreeHost } from '../conversation/thread-worktree'
import { loadRepoConfig } from '../repo-config/loader'
import { findSharedLinks, isLink, safeRelativePath } from '../repo-config/shared-dirs'
import { execGit, runGit, withTemporaryGitIndex } from '../../utils/safe-git'

const MAX_REVIEW_FILES = 1000
const MAX_DIFF_BYTES = 512 * 1024

export interface AutomationWorktreeHost extends ThreadWorktreeHost {
  removeWorktree: NonNullable<ThreadWorktreeHost['removeWorktree']>
  pushBranch?: (input: { rootPath: string; branch: string; commit: string }) => Promise<void>
  createPullRequest?: (input: { rootPath: string; title: string; body: string; head: string; base?: string }) => Promise<{ url: string }>
}

export interface AutomationWorktreeProvision {
  worktreePath: string
  branchName: string
  baseSha: string
  report?: WorktreeProvisionReport
}

export interface AutomationDiffResult {
  reviewKey: string | null
  head: string
  tree: string
  filesChanged: number
  additions: number
  deletions: number
  files: ReviewDiffFile[]
  unifiedDiff: string
}

export interface CreatePrAutomationInput {
  projectRoot: string
  worktreePath: string
  branchName: string
  baseSha?: string | null
  reviewKey?: string
  title: string
  body: string
}

export interface ApplyAutomationInput {
  projectRoot: string
  worktreePath: string
  branchName: string
  baseSha?: string | null
  reviewKey?: string
}

export interface DiscardAutomationInput {
  projectRoot: string
  worktreePath: string
  branchName: string
}

export function slugifyAutomationName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '')
  return slug || 'run'
}

export function automationBranchName(name: string, runId: string): string {
  const shortId = runId.replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 8) || 'run'
  return `automation/${slugifyAutomationName(name)}-${shortId}`
}

/**
 * Provisions a mandatory isolated git worktree on `automation/<slug>-<shortRunId>` via OXE-444's `createWorktree`,
 * inheriting `.worktreeinclude`, `oxe.yaml`, and `sharedDirectories` without modifying the main checkout.
 */
export async function provisionAutomationWorktree(
  host: AutomationWorktreeHost,
  projectRoot: string,
  scheduleName: string,
  runId: string
): Promise<AutomationWorktreeProvision> {
  const branch = automationBranchName(scheduleName, runId)
  const created = await createThreadWorktree(host, projectRoot, {
    branch,
    allowDirtyBase: true
  })
  return {
    worktreePath: created.rootPath,
    branchName: created.branch,
    baseSha: created.baseSha,
    ...(created.report ? { report: created.report } : {})
  }
}

function parseNumstatLine(line: string, fallbackPath?: string): ReviewDiffFile | null {
  if (!line.trim()) return null
  const [addRaw, delRaw, ...pathParts] = line.split('\t')
  const parsedPath = pathParts.join('\t')
  const path = fallbackPath ?? parsedPath
  if (!path) return null
  const binary = addRaw === '-' || delRaw === '-'
  return {
    path,
    additions: binary ? 0 : Number.parseInt(addRaw ?? '0', 10) || 0,
    deletions: binary ? 0 : Number.parseInt(delRaw ?? '0', 10) || 0,
    ...(binary ? { binary: true } : {})
  }
}

function truncateDiff(text: string): string {
  if (Buffer.byteLength(text, 'utf8') <= MAX_DIFF_BYTES) return text
  const marker = '\n... (diff truncated)'
  const bytes = Buffer.from(text)
  let end = MAX_DIFF_BYTES - Buffer.byteLength(marker)
  while ((bytes[end] & 0xc0) === 0x80) end--
  return bytes.subarray(0, end).toString('utf8') + marker
}

function normalizeRelPath(entry: string): string {
  return entry.replace(/\\/g, '/').replace(/\/+$/, '')
}

function isOwnedLinkEntry(entry: string, links: string[]): boolean {
  const normalized = normalizeRelPath(entry)
  return links.some((link) => {
    const normalizedLink = normalizeRelPath(link)
    return normalized === normalizedLink || normalized.startsWith(`${normalizedLink}/`)
  })
}

async function listOwnedSharedLinks(worktreePath: string): Promise<string[]> {
  const config = await loadRepoConfig(worktreePath).catch(() => null)
  const sharedDirs = config?.worktree.sharedDirectories ?? []
  if (sharedDirs.length === 0) return []
  return findSharedLinks(worktreePath, sharedDirs)
}

/**
 * Excludes OXE-444 shared-directory links (e.g. `node_modules`) from untracked diff/staging.
 * On POSIX, Git's trailing-slash `.gitignore` rules (like `node_modules/`) match real directories
 * but not symlinks (`mode 120000`), whereas Windows directory junctions are ignored as directories.
 */
async function isIgnoredSharedLink(worktreePath: string, relPath: string, ownedLinks: string[]): Promise<boolean> {
  const normalized = normalizeRelPath(relPath)
  if (!normalized) return false
  if (isOwnedLinkEntry(normalized, ownedLinks)) return true
  const fullPath = safeRelativePath(worktreePath, normalized)
  if (!fullPath || !(await isLink(fullPath))) return false
  const ignoredAsDir = await runGit(worktreePath, ['check-ignore', '-q', '--', `${normalized}/`], { timeout: 10_000 })
  return ignoredAsDir.ok
}

/**
 * Collects real git diff statistics (`filesChanged`, `additions`, `deletions`) and a readable unified diff
 * across tracked edits (committed, staged, unstaged since `baseSha`) plus untracked files inside `worktreePath`.
 */
export async function collectAutomationDiff(
  worktreePath: string,
  baseSha?: string | null
): Promise<AutomationDiffResult> {
  const ref = baseSha?.trim() || 'HEAD'
  if (ref !== 'HEAD' && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(ref)) throw new Error('Invalid automation base.')
  // Carry staged entries (including force-added files) into an isolated index. No per-file Git diff
  // processes, no mutations of the real staged set and no split between stats and patch content.
  const original = (await execGit(worktreePath, ['write-tree'])).stdout.trim()
  return withTemporaryGitIndex(worktreePath, async git => {
    const head = (await git(['rev-parse', '--verify', 'HEAD'])).trim()
    const base = ref === 'HEAD' ? head : ref
    await git(['read-tree', original])
    const ownedLinks = await listOwnedSharedLinks(worktreePath)
    const others = await git(['ls-files', '--others', '--directory', '--exclude-standard', '-z'])
    const exclusions: string[] = []
    for (const path of others.split('\0')) {
      if (path && await isIgnoredSharedLink(worktreePath, path, ownedLinks)) {
        exclusions.push(`:(exclude,literal)${normalizeRelPath(path)}`)
      }
    }
    await git(['add', '-A', '--', '.', ...exclusions])
    const tree = (await git(['write-tree'])).trim()
    const diff = ['-c', 'core.quotePath=false', 'diff', '--src-prefix=a/', '--dst-prefix=b/', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color']
    const stat = await git([...diff, '--numstat', '-z', base, tree, '--'])
    const statuses = (await git([...diff, '--name-status', '-z', base, tree, '--'])).split('\0')
    const files: ReviewDiffFile[] = []
    for (const line of stat.split('\0')) {
      if (!line) continue
      const parsed = parseNumstatLine(line)
      if (!parsed) throw new Error('Incomplete automation diff.')
      const index = files.length * 2
      if (statuses[index + 1] !== parsed.path) throw new Error('Inconsistent automation diff.')
      const status = statuses[index]
      files.push({ ...parsed, status: status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'modified' })
    }
    const oversized = files.length > MAX_REVIEW_FILES
    const patch = oversized ? '' : await git([...diff, '--full-index', base, tree, '--'])
    const unifiedDiff = truncateDiff(patch)
    const incomplete = oversized || patch !== unifiedDiff || !patch || files.some(file => file.binary)
      || patch.includes('\uFFFD') || stat.includes('\uFFFD')
    return {
      filesChanged: files.length,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
      files: files.slice(0, MAX_REVIEW_FILES),
      unifiedDiff,
      head,
      tree,
      reviewKey: incomplete ? null : createHash('sha256').update(JSON.stringify([worktreePath, base, head, tree])).digest('hex')
    }
  })
}

function staleReview(): Error {
  return Object.assign(new Error('Automation review is missing, incomplete or out of date.'), { code: 'STALE_REVIEW' })
}

async function verifyApplyBase(input: ApplyAutomationInput, tip: string): Promise<void> {
  // A squash uses the actual merge base, which can change if the user switches branches
  // or has already incorporated part of the automation. Do not stage a different diff.
  const base = await runGit(input.projectRoot, ['merge-base', '--all', 'HEAD', tip], { timeout: 10_000 })
  if (!base.ok || base.stdout.trim() !== input.baseSha) throw staleReview()
}

async function commitReviewedChanges(input: ApplyAutomationInput, message: string, local = false): Promise<string> {
  if (!input.reviewKey || !input.baseSha) throw staleReview()
  const path = input.worktreePath
  const reviewed = await collectAutomationDiff(path, input.baseSha)
  if (reviewed.reviewKey !== input.reviewKey) throw staleReview()
  const rev = async (name: string) => (await execGit(path, ['rev-parse', '--verify', name])).stdout.trim()
  const branch = (await execGit(path, ['symbolic-ref', 'HEAD'])).stdout.trim()
  if (branch !== 'refs/heads/' + input.branchName || await rev('HEAD') !== reviewed.head) throw staleReview()
  await execGit(path, ['merge-base', '--is-ancestor', input.baseSha, reviewed.head])
  if (local) await verifyApplyBase(input, reviewed.head)
  if (await rev('HEAD^{tree}') === reviewed.tree) return reviewed.head
  // Commit only the immutable tree, never a second scan of the filesystem. Bind the ref update
  // to its reviewed parent, then synchronize the automation worktree index without touching files.
  const commit = (await execGit(path, ['commit-tree', reviewed.tree, '-p', reviewed.head, '-m', message])).stdout.trim()
  await execGit(path, ['update-ref', branch, commit, reviewed.head])
  await execGit(path, ['read-tree', reviewed.tree])
  if (await rev(branch) !== commit) throw staleReview()
  return commit
}

/**
 * Commits uncommitted worktree edits onto the automation branch, pushes it, and creates a Pull Request.
 */
export async function createPrForAutomationRun(
  host: AutomationWorktreeHost,
  input: CreatePrAutomationInput
): Promise<{ prUrl: string }> {
  if (!host.pushBranch || !host.createPullRequest) {
    throw new Error('Pull request integration is not configured.')
  }
  const commit = await commitReviewedChanges(input, input.title)
  await host.pushBranch({ rootPath: input.worktreePath, branch: input.branchName, commit })
  const created = await host.createPullRequest({
    rootPath: input.worktreePath,
    title: input.title,
    body: input.body,
    head: input.branchName
  })
  return { prUrl: created.url }
}

/**
 * Safely applies an automation worktree's changes into a clean main checkout via `git merge --squash`.
 * Refuses with `DIRTY_CHECKOUT` when the main checkout has uncommitted tracked modifications.
 */
export async function applyAutomationRunToCheckout(input: ApplyAutomationInput): Promise<{ applied: true }> {
  const dirty = await runGit(input.projectRoot, ['status', '--porcelain=v1', '--untracked-files=no'], { timeout: 20_000 })
  if (!dirty.ok || dirty.stdout.trim()) {
    throw Object.assign(new Error('Main checkout has uncommitted changes.'), { code: 'DIRTY_CHECKOUT' })
  }

  const commit = await commitReviewedChanges(input, `automation: ${input.branchName}`, true)
  await verifyApplyBase(input, commit)
  const merged = await runGit(input.projectRoot, ['merge', '--squash', commit], { timeout: 30_000 })
  if (!merged.ok) {
    await runGit(input.projectRoot, ['reset', '--merge'], { timeout: 20_000 }).catch(() => undefined)
    throw Object.assign(new Error(merged.stderr || 'Could not apply automation changes cleanly.'), { code: 'DIRTY_CHECKOUT' })
  }
  return { applied: true }
}

/**
 * Safely discards an automation run's isolated worktree and local `automation/*` branch.
 * Delegates worktree removal to `host.removeWorktree` (which calls `removeSharedLinks` + `unlinkLinksWithin`
 * before deleting the folder) so main checkout files and shared link targets are never touched.
 */
export async function discardAutomationWorktree(
  host: AutomationWorktreeHost,
  input: DiscardAutomationInput
): Promise<{ removedWorktree: boolean; deletedBranch: boolean }> {
  let removedWorktree = false
  if (input.worktreePath) {
    await host.removeWorktree({
      rootPath: input.projectRoot,
      path: input.worktreePath,
      force: true,
      deleteBranch: false
    })
    removedWorktree = true
  }

  let deletedBranch = false
  if (input.branchName && input.branchName.startsWith('automation/')) {
    const res = await runGit(input.projectRoot, ['branch', '-D', '--', input.branchName], { timeout: 20_000 })
    deletedBranch = res.ok
  }

  return { removedWorktree, deletedBranch }
}
