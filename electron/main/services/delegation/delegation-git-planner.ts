import { basename, dirname, join, resolve } from 'node:path'
import type { DelegationBranchIntent, DelegationCheckout } from '../../../../shared/types/delegation'
import type { GitHubWorktree, GitHubWorktreeApi } from '../../../../shared/types/github'
import { mainMessage } from '../../../../shared/messages'
import { MainMessageError } from '../../ipc/main-message-error'
import { checkoutDirectoryName, renderDelegationBranch } from './delegation-branch'

const PREFLIGHT_CACHE_TTL_MS = 3000

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

type SettledResult<T> = { ok: true; value: T } | { ok: false; error: unknown }

function settle<T>(promise: Promise<T>): Promise<SettledResult<T>> {
  return promise.then(
    value => ({ ok: true as const, value }),
    error => ({ ok: false as const, error })
  )
}

function canonicalPath(path: string): string {
  return process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
}

export interface DelegationGitPlanInput {
  rootPath: string
  objective: string
  taskId: string
  branchIntent?: DelegationBranchIntent
}

export class DelegationGitPlanner {
  private readonly worktreesCache = new Map<string, CacheEntry<GitHubWorktree[]>>()
  private readonly baseRefCache = new Map<string, CacheEntry<string>>()
  private readonly worktreesInFlight = new Map<string, Promise<GitHubWorktree[]>>()
  private readonly baseRefInFlight = new Map<string, Promise<string>>()

  constructor(
    private readonly gitApi: GitHubWorktreeApi,
    private readonly git: (cwd: string, args: string[]) => Promise<string>
  ) {}

  async plan(input: DelegationGitPlanInput): Promise<DelegationCheckout> {
    const rendered = renderDelegationBranch(input.branchIntent, {
      objective: input.objective,
      taskId: input.taskId
    })
    const bypassCache = Boolean(rendered.intent.fetchBase)
    const cacheKey = canonicalPath(input.rootPath)
    if (bypassCache) {
      this.worktreesCache.delete(cacheKey)
      this.worktreesInFlight.delete(cacheKey)
      this.baseRefCache.delete(cacheKey)
      this.baseRefInFlight.delete(cacheKey)
    }

    const remoteName = rendered.intent.remote?.trim() || 'origin'
    const explicitBaseRef = rendered.intent.baseRef?.trim() || ''
    const needsDefaultBase = rendered.intent.strategy !== 'existing' && !explicitBaseRef

    const [refFormatRes, worktreesRes, local, remoteExists, defaultBaseRes] = await Promise.all([
      settle(this.git(input.rootPath, ['check-ref-format', '--branch', rendered.branch])),
      settle(this.getWorktrees(input.rootPath, cacheKey, bypassCache)),
      this.refExists(input.rootPath, `refs/heads/${rendered.branch}`),
      this.refExists(input.rootPath, `refs/remotes/${remoteName}/${rendered.branch}`),
      needsDefaultBase ? settle(this.getDefaultBase(input.rootPath, cacheKey, bypassCache)) : Promise.resolve(null)
    ])

    if (!refFormatRes.ok) throw refFormatRes.error
    if (!worktreesRes.ok) throw worktreesRes.error

    const worktrees = worktreesRes.value
    const main = worktrees.find(worktree => worktree.isMain)?.path ?? worktrees[0]?.path ?? input.rootPath
    const occupied = worktrees.find(worktree => worktree.branch === rendered.branch)
    const occupiedIsPrimary = Boolean(occupied && (occupied.isMain || canonicalPath(occupied.path) === cacheKey))
    const reuse = Boolean(rendered.intent.reuseExistingWorktree && occupied)
    if (occupied && !reuse) {
      throw new MainMessageError(
        mainMessage('delegation.branchAlreadyCheckedOut', { branch: rendered.branch, path: occupied.path }),
        occupiedIsPrimary
          ? `BRANCH_CHECKED_OUT_AT_PRIMARY: ${rendered.branch} at ${occupied.path}`
          : `BRANCH_ALREADY_CHECKED_OUT: ${rendered.branch} at ${occupied.path}`
      )
    }
    if (reuse && occupied) {
      if (occupiedIsPrimary) {
        throw new MainMessageError(
          mainMessage('delegation.destinationMustBeIsolated', {}),
          'DESTINATION_MUST_BE_ISOLATED: choose a worktree separate from the origin and main checkout'
        )
      }
      if (occupied.locked || occupied.prunable) {
        throw new MainMessageError(mainMessage('delegation.worktreeUnavailable', {}), 'WORKTREE_UNAVAILABLE')
      }
      if (await this.git(occupied.path, ['status', '--porcelain'])) {
        throw new MainMessageError(
          mainMessage('delegation.worktreeHasLocalChanges', {}),
          'WORKTREE_HAS_LOCAL_CHANGES: inspect the destination before reusing it'
        )
      }
    }

    const remoteRef = remoteExists ? `${remoteName}/${rendered.branch}` : undefined
    let createBranch = rendered.intent.strategy !== 'existing'
    let baseRef = explicitBaseRef

    if (rendered.intent.strategy === 'existing') {
      if (!local && !remoteRef) {
        throw new MainMessageError(
          mainMessage('delegation.branchNotFound', { branch: rendered.branch }),
          `BRANCH_NOT_FOUND: ${rendered.branch}`
        )
      }
      createBranch = !local
      baseRef = local ? rendered.branch : remoteRef!
    } else {
      if (local || remoteRef) {
        throw new MainMessageError(
          mainMessage('delegation.branchAlreadyExists', { branch: rendered.branch }),
          `BRANCH_ALREADY_EXISTS: ${rendered.branch}`
        )
      }
      if (!baseRef) {
        if (!defaultBaseRes) {
          baseRef = await this.getDefaultBase(input.rootPath, cacheKey, bypassCache)
        } else if (!defaultBaseRes.ok) {
          throw defaultBaseRes.error
        } else {
          baseRef = defaultBaseRes.value
        }
      }
    }

    const baseSha = await this.git(input.rootPath, ['rev-parse', '--verify', `${baseRef}^{commit}`])
    const path = reuse
      ? resolve(occupied!.path)
      : join(dirname(main), `${basename(main)}-worktrees`, checkoutDirectoryName(rendered.branch, input.taskId))

    return {
      strategy: rendered.intent.strategy,
      requestedBranch: rendered.intent.name,
      branch: rendered.branch,
      baseRef,
      baseSha,
      remoteRef,
      path,
      createBranch,
      reuseExistingWorktree: reuse,
      fetchBase: Boolean(rendered.intent.fetchBase),
      resolvedAt: Date.now()
    }
  }

  private getWorktrees(rootPath: string, cacheKey: string, bypassCache: boolean): Promise<GitHubWorktree[]> {
    const fetchFresh = () => (
      typeof this.gitApi.listWorktrees === 'function'
        ? this.gitApi.listWorktrees({ workspaceId: 'delegation-preflight', rootPath })
        : this.fallbackWorktrees(rootPath)
    )
    if (bypassCache) return fetchFresh()
    const now = Date.now()
    const cached = this.worktreesCache.get(cacheKey)
    if (cached && cached.expiresAt > now) return Promise.resolve(cached.value)
    this.worktreesCache.delete(cacheKey)
    const pending = this.worktreesInFlight.get(cacheKey)
    if (pending) return pending
    const promise = fetchFresh().then(
      value => {
        if (this.worktreesInFlight.get(cacheKey) === promise) {
          this.worktreesInFlight.delete(cacheKey)
          this.worktreesCache.set(cacheKey, { value, expiresAt: Date.now() + PREFLIGHT_CACHE_TTL_MS })
        }
        return value
      },
      error => {
        if (this.worktreesInFlight.get(cacheKey) === promise) {
          this.worktreesInFlight.delete(cacheKey)
        }
        throw error
      }
    )
    this.worktreesInFlight.set(cacheKey, promise)
    return promise
  }

  private getDefaultBase(rootPath: string, cacheKey: string, bypassCache: boolean): Promise<string> {
    const fetchFresh = async () => (
      typeof this.gitApi.resolveWorktreeBase === 'function'
        ? (await this.gitApi.resolveWorktreeBase({ workspaceId: 'delegation-preflight', rootPath })).baseRef
        : await this.fallbackBase(rootPath)
    )
    if (bypassCache) return fetchFresh()
    const now = Date.now()
    const cached = this.baseRefCache.get(cacheKey)
    if (cached && cached.expiresAt > now) return Promise.resolve(cached.value)
    this.baseRefCache.delete(cacheKey)
    const pending = this.baseRefInFlight.get(cacheKey)
    if (pending) return pending
    const promise = fetchFresh().then(
      value => {
        if (this.baseRefInFlight.get(cacheKey) === promise) {
          this.baseRefInFlight.delete(cacheKey)
          this.baseRefCache.set(cacheKey, { value, expiresAt: Date.now() + PREFLIGHT_CACHE_TTL_MS })
        }
        return value
      },
      error => {
        if (this.baseRefInFlight.get(cacheKey) === promise) {
          this.baseRefInFlight.delete(cacheKey)
        }
        throw error
      }
    )
    this.baseRefInFlight.set(cacheKey, promise)
    return promise
  }

  private async fallbackWorktrees(rootPath: string): Promise<GitHubWorktree[]> {
    const raw = await this.git(rootPath, ['worktree', 'list', '--porcelain'])
    const blocks = raw.split(/\n\s*\n/).filter(Boolean)
    return blocks.map((block, index) => {
      const lines = block.split('\n')
      const path = lines.find(line => line.startsWith('worktree '))?.slice(9) ?? rootPath
      const branch = lines.find(line => line.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length) ?? null
      return { path, branch, head: lines.find(line => line.startsWith('HEAD '))?.slice(5) ?? null,
        isMain: index === 0, locked: lines.some(line => line.startsWith('locked')), prunable: lines.some(line => line.startsWith('prunable')) }
    })
  }

  private async fallbackBase(rootPath: string): Promise<string> {
    const candidates = ['origin/main', 'origin/master', 'origin/develop', 'main', 'master'] as const
    const [remoteHead, ...exists] = await Promise.all([
      this.git(rootPath, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).catch(() => ''),
      ...candidates.map(ref => this.git(rootPath, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).catch(() => ''))
    ])
    if (remoteHead) return remoteHead
    const matchIndex = exists.findIndex(Boolean)
    return matchIndex >= 0 ? candidates[matchIndex] : 'HEAD'
  }

  private async refExists(rootPath: string, ref: string): Promise<boolean> {
    return Boolean(await this.git(rootPath, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).catch(() => ''))
  }
}
