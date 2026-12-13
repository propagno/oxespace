import { invalidateFileList } from '../lib/fileListCache'
import { create } from 'zustand'
import { i18n } from '../i18n'
import type { GitDiff, GitDiffFile } from '../../shared/types/git'
import { humanizeError } from '../utils/humanizeError'

export type DiffMode = 'unified' | 'side-by-side'

interface WorkspaceGitState {
  diff: GitDiff | null
  /** The root of the last loadDiff; watcher updates of any other root are not this workspace's. */
  rootPath: string | null
  isLoading: boolean
  error: string | null
  base: string
  /** Side B as a ref; null compares the work tree (with or without uncommitted changes). */
  head: string | null
  includeUncommitted: boolean
  reviewedFiles: string[]
  selectedFile: string | null
  treeMode: 'structured' | 'flat'
  /** Diff render mode — added in Wave 5 to match Codex Desktop's split-view toggle. */
  diffMode: DiffMode
  sortBy: 'last-edit' | 'name'
  search: string
  /** Hide files the user already ticked "Reviewed". */
  hideReviewed: boolean
  /** Collapsed directory paths in the tree. Persistent across selection. */
  collapsedDirs: string[]
}

interface GitStoreState {
  byWorkspaceId: Record<string, WorkspaceGitState>
  loadDiff(workspaceId: string, rootPath: string): Promise<void>
  /** Drops the cached diff so a directory change cannot render the old one. */
  resetDiff(workspaceId: string): void
  subscribeToUpdates(workspaceId: string): () => void
  setBase(workspaceId: string, base: string): void
  setHead(workspaceId: string, head: string | null): void
  setIncludeUncommitted(workspaceId: string, value: boolean): void
  toggleReviewed(workspaceId: string, filePath: string): void
  clearReviewed(workspaceId: string): void
  setHideReviewed(workspaceId: string, value: boolean): void
  selectFile(workspaceId: string, filePath: string | null): void
  setTreeMode(workspaceId: string, mode: 'structured' | 'flat'): void
  setDiffMode(workspaceId: string, mode: DiffMode): void
  toggleDirCollapsed(workspaceId: string, dir: string): void
  setSortBy(workspaceId: string, sortBy: 'last-edit' | 'name'): void
  setSearch(workspaceId: string, query: string): void
}

const DEFAULT_STATE: WorkspaceGitState = {
  diff: null,
  rootPath: null,
  isLoading: false,
  error: null,
  base: 'origin/main',
  head: null,
  includeUncommitted: true,
  reviewedFiles: [],
  selectedFile: null,
  treeMode: 'structured',
  diffMode: 'unified',
  sortBy: 'last-edit',
  search: '',
  hideReviewed: false,
  collapsedDirs: []
}

function patch(
  set: (fn: (s: GitStoreState) => GitStoreState) => void,
  workspaceId: string,
  update: Partial<WorkspaceGitState>
): void {
  set((state) => ({
    ...state,
    byWorkspaceId: {
      ...state.byWorkspaceId,
      [workspaceId]: { ...(state.byWorkspaceId[workspaceId] ?? DEFAULT_STATE), ...update }
    }
  }))
}

/** workspaceId → its newest loadDiff; the answer of an older one is dropped. */
const latestLoad = new Map<string, symbol>()

export const useGitStore = create<GitStoreState>((set, get) => ({
  byWorkspaceId: {},

  loadDiff: async (workspaceId, rootPath) => {
    const ws = get().byWorkspaceId[workspaceId] ?? DEFAULT_STATE
    const request = Symbol(workspaceId)
    latestLoad.set(workspaceId, request)
    patch(set, workspaceId, { rootPath, isLoading: true, error: null })
    try {
      const diff = await window.oxe.git.getDiff({
        workspaceId,
        rootPath,
        base: ws.base,
        includeUncommitted: ws.includeUncommitted,
        ...(ws.head ? { head: ws.head } : {})
      })
      if (latestLoad.get(workspaceId) !== request) return
      patch(set, workspaceId, { diff, isLoading: false, error: null })
    } catch (error) {
      if (latestLoad.get(workspaceId) !== request) return
      patch(set, workspaceId, { isLoading: false, error: toMessage(error) })
    }
  },

  // The review slice is keyed by workspace, so when the panel follows the
  // active pane into a worktree the previous checkout's diff is still in state.
  // `loadDiff` only sets isLoading, leaving that diff on screen — cleared here
  // so the panel shows nothing rather than the wrong repository's changes.
  // User-chosen view settings (base, filters, sort) deliberately survive.
  resetDiff: (workspaceId) => patch(set, workspaceId, { diff: null, isLoading: true, error: null, selectedFile: null }),

  subscribeToUpdates: (workspaceId) =>
    window.oxe.git.onDiffUpdate((diff) => {
      // The watcher recomputes the work-tree comparison it was started with; it does not apply to a
      // comparison of two refs, or to a base chosen since.
      const ws = get().byWorkspaceId[workspaceId] ?? DEFAULT_STATE
      if (ws.head || diff.base !== ws.base) return
      // Every window and workspace hears every watcher.
      if (diff.rootPath !== undefined && diff.rootPath !== ws.rootPath) return
      if (diff.rootPath) invalidateFileList(diff.rootPath)
      patch(set, workspaceId, { diff, error: null })
    }),

  setBase: (workspaceId, base) => patch(set, workspaceId, { base }),
  setHead: (workspaceId, head) => patch(set, workspaceId, { head }),
  setIncludeUncommitted: (workspaceId, value) => patch(set, workspaceId, { includeUncommitted: value }),
  toggleReviewed: (workspaceId, filePath) => {
    const ws = get().byWorkspaceId[workspaceId] ?? DEFAULT_STATE
    const reviewed = ws.reviewedFiles.includes(filePath)
      ? ws.reviewedFiles.filter((p) => p !== filePath)
      : [...ws.reviewedFiles, filePath]
    patch(set, workspaceId, { reviewedFiles: reviewed })
  },
  clearReviewed: (workspaceId) => patch(set, workspaceId, { reviewedFiles: [] }),
  setHideReviewed: (workspaceId, value) => patch(set, workspaceId, { hideReviewed: value }),
  selectFile: (workspaceId, filePath) => patch(set, workspaceId, { selectedFile: filePath }),
  setTreeMode: (workspaceId, mode) => patch(set, workspaceId, { treeMode: mode }),
  setDiffMode: (workspaceId, mode) => patch(set, workspaceId, { diffMode: mode }),
  toggleDirCollapsed: (workspaceId, dir) => {
    const ws = get().byWorkspaceId[workspaceId] ?? DEFAULT_STATE
    const collapsed = ws.collapsedDirs.includes(dir)
      ? ws.collapsedDirs.filter((d) => d !== dir)
      : [...ws.collapsedDirs, dir]
    patch(set, workspaceId, { collapsedDirs: collapsed })
  },
  setSortBy: (workspaceId, sortBy) => patch(set, workspaceId, { sortBy }),
  setSearch: (workspaceId, query) => patch(set, workspaceId, { search: query })
}))

export function selectGitState(workspaceId: string) {
  return (state: GitStoreState): WorkspaceGitState =>
    state.byWorkspaceId[workspaceId] ?? DEFAULT_STATE
}

// (selectFilteredFiles was removed — the filtering+sorting that used to live
// here as a Zustand selector created a fresh array on every call, which under
// React 19 + useSyncExternalStore could enter a runaway re-render loop. The
// logic now runs inside ReviewPane via useMemo, scoped to the slices it
// actually depends on.)

function toMessage(error: unknown): string {
  return humanizeError(error, i18n.t('failures.unexpected.git'))
}
