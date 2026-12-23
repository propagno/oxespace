import { BrowserWindow, ipcMain } from 'electron'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import { GitService } from '../services/git.service'
import { measureGit, recordGitDuration } from '../services/perf/perf-journal'
import { createChangedFilesCounter } from '../services/git/changed-files-count'
import { parseGitBranchInput, parseGitDiffInput, parseGitFileAtRefInput, parseGitFileOriginalInput } from './validation'

const CHANGED_COUNT_DEBOUNCE_MS = 500
/**
 * How old a kept git status may be to answer an explicit count at once (OXE-501). Short, so the window's one trailing
 * read (useChangedFilesCount, 1.2 s later) finds the background refresh done, or reads git itself.
 */
export const CHANGED_COUNT_FRESH_MS = 1_000

export function parseChangedCountInput(value: unknown): { rootPath: string; refresh?: boolean } {
  const rootPath = value && typeof value === 'object' ? (value as { rootPath?: unknown }).rootPath : undefined
  if (typeof rootPath !== 'string' || rootPath.trim() === '' || rootPath.length > 4096 || rootPath.includes('\0')) {
    throw new Error('git.changedCount needs a rootPath')
  }
  return (value as { refresh?: unknown }).refresh === true ? { rootPath, refresh: true } : { rootPath }
}

/** OXE-185: a git status that reports an error is a failed read (null), never 0 changed files. */
export function changedFilesCounterFor(service: Pick<GitService, 'getStatus'>) {
  return createChangedFilesCounter({
    debounceMs: CHANGED_COUNT_DEBOUNCE_MS,
    read: async (rootPath) => {
      const status = await measureGit('changed-count:refresh', () => service.getStatus(rootPath, true))
      if (status.error) throw new Error(status.error)
      return status
    }
  })
}

/**
 * OXE-501: the count an explicit read gets, with no fixed wait. A status git read for the root in the last
 * CHANGED_COUNT_FRESH_MS (the Commit panel's, a previous count's) answers at once, and the debounced counter (OXE-185)
 * refreshes it in the background, so a burst of reads still costs one git process. With nothing that recent, the read
 * asks git directly. A status that reports an error is a failed read (null), never 0.
 */
export function changedCountFor(service: Pick<GitService, 'getStatus' | 'cachedStatus'>): (rootPath: string) => Promise<number | null> {
  const background = changedFilesCounterFor(service)
  return async (rootPath) => {
    const start = performance.now()
    const kept = service.cachedStatus(rootPath, CHANGED_COUNT_FRESH_MS)
    if (kept) {
      void background.count(rootPath)
      recordGitDuration('changed-count:cache', start)
      return kept.files.length
    }
    try {
      const status = await measureGit('changed-count:cli', () => service.getStatus(rootPath, true))
      return status.error ? null : status.files.length
    } catch { return null }
  }
}

export function registerGitIpc(service = new GitService()): GitService {
  ipcMain.handle(IPC_CHANNELS.git.getBranch, (_event, input: unknown) => {
    const parsed = parseGitBranchInput(input)
    return service.getBranch(parsed.rootPath)
  })

  ipcMain.handle(IPC_CHANNELS.git.getStatus, (_event, input: unknown) => {
    const parsed = parseGitBranchInput(input)
    return service.getStatus(parsed.rootPath)
  })

  ipcMain.handle(IPC_CHANNELS.git.getDiff, (event, input: unknown) => {
    const parsed = parseGitDiffInput(input)
    const diff = service.buildDiff(parsed.rootPath, parsed.base, parsed.includeUncommitted, parsed.head, parsed.mode)
    // Two refs do not change when the index does, so only a work-tree side is watched.
    if (parsed.head || parsed.mode === 'staged') return diff
    service.watchDiff(parsed.rootPath, (updated) => {
      for (const win of BrowserWindow.getAllWindows()) {
        // Every window hears every watcher: the payload says which root it was computed for.
        win.webContents.send(IPC_CHANNELS.git.onDiffUpdate, { ...updated, rootPath: parsed.rootPath })
      }
    }, parsed.base, parsed.includeUncommitted)
    return diff
  })

  ipcMain.handle(IPC_CHANNELS.git.getDiffSummary, (_event, input: unknown) => {
    const parsed = parseGitDiffInput(input)
    return service.getDiffSummary(parsed.rootPath, parsed.base, parsed.includeUncommitted, parsed.head, parsed.mode)
  })

  ipcMain.handle(IPC_CHANNELS.git.getFileOriginal, (_event, input: unknown) => {
    const parsed = parseGitFileOriginalInput(input)
    // Staged scope: side A is the file at HEAD (below), side B the file in the index.
    if (parsed.mode === 'staged' && parsed.side === 'index') return service.getStagedFile(parsed.rootPath, parsed.path)
    return service.getFileOriginal(parsed.rootPath, parsed.base, parsed.path, parsed.oldPath, parsed.head, parsed.mode)
  })

  ipcMain.handle(IPC_CHANNELS.git.getFileAtRef, (_event, input: unknown) => {
    const parsed = parseGitFileAtRefInput(input)
    return service.getFileAtRef(parsed.rootPath, parsed.ref, parsed.path)
  })

  const changedFiles = changedCountFor(service)
  ipcMain.handle(IPC_CHANNELS.git.changedCount, (_event, input: unknown) => {
    const parsed = parseChangedCountInput(input)
    if (parsed.refresh) service.invalidateStatus(parsed.rootPath)
    return changedFiles(parsed.rootPath)
  })
  return service
}
