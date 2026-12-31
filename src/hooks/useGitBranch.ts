import { useEffect, useState } from 'react'
import type { GitBranchStatus } from '../../shared/types/git'
import { humanizeError } from '../utils/humanizeError'

/**
 * Shared module-level cache for `git.getBranch` results, keyed by rootPath.
 * Both the pane statusbar and the sidebar row need the same branch info; with
 * a shared cache we avoid:
 *   - N parallel IPC calls when the workspace mounts N panes
 *   - one component knowing the branch while the other still says "branch
 *     unavailable" because they queried at slightly different times.
 *
 * The cache is held in module scope rather than zustand because branch
 * status is per-rootPath (not per-workspace), the data is read-only from
 * the renderer's perspective, and subscribers just need a re-render when the
 * value changes — a tiny pub-sub does that without the store ceremony.
 */
interface BranchEntry {
  workspaceId?: string
  status: GitBranchStatus | null
  lastFetchedMs: number
  inFlight: Promise<GitBranchStatus> | null
}

const cache = new Map<string, BranchEntry>()
/** Read-only search hint. Does not spawn Git or start another poller. */
export function cachedBranchLabel(rootPath: string): string { return cache.get(rootPath)?.status?.branch ?? '' }
const listeners = new Map<string, Set<() => void>>()
// One refcounted poller per unique rootPath. Previously each useGitBranch()
// caller (every TerminalPane statusbar, every sidebar row) created its own
// setInterval — so with N panes in a worktree, N git processes spawned every
// 10s. Now the first subscriber for a rootPath starts the poller; the last
// to leave stops it. Cost: O(unique rootPaths) instead of O(panes).
const pollers = new Map<string, { intervalId: number; subscribers: number; workspaceId: string }>()
const REFRESH_INTERVAL_MS = 10_000
/**
 * OXE-516: with nobody at the window for a minute, a root is read this often; with the window hidden or minimized,
 * never (each read is an IPC; the bar reads every root). Focus or the window shown again reads at once.
 */
export const IDLE_REFRESH_INTERVAL_MS = 120_000
/** The activity tracker, loaded with the first poller (kept out of the boot bundle). */
let activity: typeof import('../lib/userActivity') | undefined
const failed = (error: string): GitBranchStatus => ({ branch: null, detached: false, shortSha: null, error })

let waking = false
/**
 * Focus, or the window shown again (CA-7): every polled root is read at once (fetchBranch shares a read already on
 * its way). One pair of listeners for all pollers, put on with the first.
 */
function wakeOnReturn(): void {
  if (waking) return
  waking = true
  const wake = (): void => { if (document.visibilityState !== 'hidden') for (const [rootPath, poller] of pollers) void fetchBranch(poller.workspaceId, rootPath) }
  window.addEventListener('focus', wake)
  document.addEventListener('visibilitychange', wake)
}

function notify(rootPath: string): void {
  const set = listeners.get(rootPath)
  if (!set) return
  for (const fn of set) fn()
}

async function fetchBranch(workspaceId: string, rootPath: string): Promise<GitBranchStatus> {
  let entry = cache.get(rootPath)
  if (entry?.inFlight) return entry.inFlight

  // Guard against environments where the IPC bridge isn't fully wired —
  // notably integration tests that stub only a subset of `window.oxe`, and
  // the brief gap on app startup before preload finishes. Resolves to a
  // structured error instead of throwing so the cache still advances and
  // listeners see "we tried, got nothing".
  const gitApi = window.oxe?.git ?? null
  const promise: Promise<GitBranchStatus> = gitApi
    // Surface the actual error so the UI can show "Git not found" etc.
    // instead of the generic "branch unavailable" fallback.
    ? gitApi.getBranch({ workspaceId, rootPath }).catch((err) => failed(humanizeError(err)))
    : Promise.resolve(failed('Git IPC not available'))

  entry = entry ?? { status: null, lastFetchedMs: 0, inFlight: null }
  entry.inFlight = promise
  cache.set(rootPath, entry)

  // The read never rejects (both branches above resolve), so the entry always leaves its in-flight state here.
  const resolved = await promise
  // IPC mocks, an older preload, or a native startup failure can resolve
  // with null even though the compile-time contract says GitBranchStatus.
  // Keep the poller healthy and expose a useful status instead of creating
  // an unhandled rejection in every branch badge consumer.
  const next: GitBranchStatus = resolved && typeof resolved === 'object' ? resolved : failed('Git branch status unavailable')
  // A checkout invalidation owns a new entry. A late reply must never clear
  // that entry's in-flight request or replace the current branch.
  if (cache.get(rootPath) !== entry) return next
  entry.workspaceId = workspaceId
  entry.lastFetchedMs = Date.now()
  entry.inFlight = null
  const previous = entry.status
  if (previous && previous.branch === next.branch && previous.detached === next.detached &&
    previous.shortSha === next.shortSha && previous.error === next.error) return previous
  entry.status = next
  notify(rootPath)
  // One-shot diagnostic log per rootPath when the branch ends up null AND
  // an error string came back — gives the user immediate console evidence
  // of WHY the chip says "no branch" / "git not found" / etc, without
  // needing to mouse over the chip's tooltip. Subsequent successful reads
  // don't spam.
  if (!next.branch && !next.shortSha && next.error) {
    const sig = `${rootPath}::${next.error}`
    if (!loggedFailures.has(sig)) {
      loggedFailures.add(sig)
      console.warn(`[useGitBranch] ${rootPath} → ${next.error}`)
    }
  }
  return next
}

// Tracks (rootPath, error) pairs that already produced a console warning so
// the 10s poll loop doesn't repeat the same line every interval.
const loggedFailures = new Set<string>()

/**
 * Subscribes to the branch status for `rootPath`. Polls every 10s while the window is shown and used (every 2 min
 * while idle, never while hidden); the cache is shared so N concurrent subscribers cost 1 fetch per interval.
 *
 * Returns `null` until the first fetch resolves. After that, returns the
 * latest `GitBranchStatus` — which may have `branch === null` AND an `error`
 * string when git isn't available; the consumer is expected to display the
 * error rather than render a misleading blank.
 */
export function useGitBranch(workspaceId: string, rootPath: string | null, active = true): GitBranchStatus | null {
  const [, forceRerender] = useState(0)

  useEffect(() => {
    if (!rootPath) return
    let cancelled = false

    const subscriber = (): void => {
      if (!cancelled) forceRerender((n) => n + 1)
    }
    let set = listeners.get(rootPath)
    if (!set) {
      set = new Set()
      listeners.set(rootPath, set)
    }
    set.add(subscriber)

    // Inactive workspace cards keep the last cached branch label but do not
    // spawn Git every 10 seconds. Activating the workspace refreshes it
    // immediately; AppStatusBar shares the same rootPath cache/poller.
    if (!active) {
      return () => {
        cancelled = true
        set!.delete(subscriber)
        if (set!.size === 0) listeners.delete(rootPath)
      }
    }

    // Switching conversations remounts the badge even in the same checkout.
    // Only reuse a recent successful poll. Explicit refreshes always go through.
    const recent = cache.get(rootPath)
    const age = Date.now() - (recent?.lastFetchedMs ?? 0)
    if (!recent?.status || recent.status.error || recent.workspaceId !== workspaceId || age < 0 || age >= 1_500) {
      void fetchBranch(workspaceId, rootPath)
    }

    // Refcounted shared poller: only the first subscriber for a rootPath
    // creates the setInterval; subsequent ones piggyback. The last to leave
    // tears it down. This keeps the actual git-spawn count at O(unique
    // rootPaths), not O(panes).
    const existing = pollers.get(rootPath)
    if (existing) {
      existing.subscribers += 1
    } else {
      const intervalId = window.setInterval(() => {
        const poller = pollers.get(rootPath)
        if (poller && document.visibilityState !== 'hidden' && !(activity?.isUserIdle() && Date.now() - (cache.get(rootPath)?.lastFetchedMs ?? 0) < IDLE_REFRESH_INTERVAL_MS)) void fetchBranch(poller.workspaceId, rootPath)
      }, REFRESH_INTERVAL_MS)
      wakeOnReturn()
      if (!activity) void import('../lib/userActivity').then(module => { activity = module }, () => undefined)
      pollers.set(rootPath, { intervalId, subscribers: 1, workspaceId })
    }

    return () => {
      cancelled = true
      set!.delete(subscriber)
      if (set!.size === 0) listeners.delete(rootPath)
      const poller = pollers.get(rootPath)
      if (poller) {
        poller.subscribers -= 1
        if (poller.subscribers <= 0) {
          window.clearInterval(poller.intervalId)
          pollers.delete(rootPath)
        }
      }
    }
  }, [active, workspaceId, rootPath])

  if (!rootPath) return null
  return cache.get(rootPath)?.status ?? null
}

/**
 * Imperatively bust the in-memory cache for a rootPath. Useful after the
 * user explicitly checks out a different branch via the worktree menu so the
 * UI snaps to the new value without waiting 10s.
 */
export function invalidateGitBranch(rootPath: string): void {
  cache.delete(rootPath)
  notify(rootPath)
  const poller = pollers.get(rootPath)
  if (poller) void fetchBranch(poller.workspaceId, rootPath)
}

/** Test-only: clear all cached branches between tests. */
export function __resetGitBranchCacheForTests(): void {
  cache.clear()
  listeners.clear()
  loggedFailures.clear()
  for (const poller of pollers.values()) window.clearInterval(poller.intervalId)
  pollers.clear()
}
