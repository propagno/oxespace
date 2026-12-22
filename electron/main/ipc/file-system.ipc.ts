import { ipcMain } from 'electron'
import { resolve } from 'node:path'
import { FILE_PROBE_MAX_PATHS, type FileSystemProbePathsInput } from '../../../shared/types/filesystem'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import { FileSystemService } from '../services/file-system.service'
import { canonicalPath, sameRepository } from '../services/git-common-dir'
import type { AppDatabase } from '../db/index'
import {
  expectRecord,
  parseFileSystemListTreeInput,
  parseFileSystemReadFileInput,
  parseFileSystemUnwatchFileInput,
  parseFileSystemWatchFileInput,
} from './validation'

/**
 * The root main has registered for a workspace id (or `thread:<projectId>`), or null. The file system channels and
 * "Abrir em…" (B18) authorize a window's path by it.
 */
export function workspaceRootResolver(db: AppDatabase): (workspaceId: string, requestedRoot: string) => string | null {
  return (workspaceId, requestedRoot) => {
    if (workspaceId.startsWith('thread:')) {
      const projectId = workspaceId.slice('thread:'.length)
      const exact = db.prepare('SELECT root_path FROM thread_project_contexts WHERE project_id = ? AND root_path = ?').get(projectId, requestedRoot) as { root_path: string } | undefined
      if (exact) return exact.root_path
      if (!requestedRoot || /^[\\/]{2}/.test(requestedRoot)) return null
      const wanted = canonicalPath(requestedRoot)
      const rows = db.prepare('SELECT root_path FROM thread_project_contexts WHERE project_id = ?').all(projectId) as Array<{ root_path: string }>
      return rows.find(row => canonicalPath(row.root_path) === wanted)?.root_path ?? null
    }
    const row = db.prepare('SELECT root_path FROM workspaces WHERE id = ?').get(workspaceId) as { root_path: string } | undefined
    return row ? worktreeOrWorkspaceRoot(row.root_path, requestedRoot) : null
  }
}

export function registerFileSystemIpc(db: AppDatabase, fileSystemService = new FileSystemService(workspaceRootResolver(db))): FileSystemService {
  ipcMain.handle(IPC_CHANNELS.fs.listTree, (_event, input: unknown) => fileSystemService.listTree(parseFileSystemListTreeInput(input)))
  // OXE-541: the link existence check; a missing path is an answer, so nothing here throws for one.
  ipcMain.handle(IPC_CHANNELS.fs.probePaths, (_event, input: unknown) => fileSystemService.probePaths(parseFileSystemProbePathsInput(input)))
  ipcMain.handle(IPC_CHANNELS.fs.readFile, (_event, input: unknown) => fileSystemService.readFile(parseFileSystemReadFileInput(input)))
  ipcMain.handle(IPC_CHANNELS.fs.readBinary, (_event, input: unknown) => {
    const file = parseFileSystemReadFileInput(input)
    const { chatImage } = expectRecord(input, 'fs:read-binary input')
    if (chatImage === undefined) return fileSystemService.readBinary(file)
    if (chatImage !== 'preview' && chatImage !== 'inline') throw new Error('Invalid chat image mode')
    return fileSystemService.readBinary({ ...file, chatImage })
  })
  ipcMain.handle(IPC_CHANNELS.fs.watchFile, (event, input: unknown) =>
    fileSystemService.watchFile(parseFileSystemWatchFileInput(input), (payload) => {
      event.sender.send(IPC_CHANNELS.fs.onFileChanged, payload)
    })
  )
  ipcMain.handle(IPC_CHANNELS.fs.unwatchFile, (_event, input: unknown) => {
    fileSystemService.unwatchFile(parseFileSystemUnwatchFileInput(input).watchId)
  })

  return fileSystemService
}

/** `fs:probe-paths` input: a registered root and 1 to FILE_PROBE_MAX_PATHS relative paths of bounded length. */
export function parseFileSystemProbePathsInput(value: unknown): FileSystemProbePathsInput {
  const input = expectRecord(value, 'fs:probe-paths input')
  const text = (field: unknown, label: string, max: number): string => {
    if (typeof field !== 'string' || !field || field.length > max || /[\u0000\r\n]/.test(field)) throw new Error(`${label} must be a non-empty string`)
    return field
  }
  const paths = input.relativePaths
  if (!Array.isArray(paths) || !paths.length || paths.length > FILE_PROBE_MAX_PATHS) throw new Error(`relativePaths must hold 1 to ${FILE_PROBE_MAX_PATHS} paths`)
  return {
    workspaceId: text(input.workspaceId, 'workspaceId', 512),
    rootPath: text(input.rootPath, 'rootPath', 4096),
    relativePaths: paths.map(path => text(path, 'relativePaths[]', 4096))
  }
}

/**
 * A pane or the Changes panel may work in another checkout of the workspace's repository (a linked worktree).
 * That checkout is authorized as its own root; any other directory still resolves to the workspace root,
 * so the service's root comparison rejects it.
 */
export function worktreeOrWorkspaceRoot(workspaceRoot: string, requestedRoot: string): string {
  // A requested root on a network share or a device path is never looked at (SECURITY #510 L).
  if (!requestedRoot || /^[\\/]{2}/.test(requestedRoot)) return workspaceRoot
  if (resolve(requestedRoot) === resolve(workspaceRoot) || canonicalPath(requestedRoot) === canonicalPath(workspaceRoot)) return workspaceRoot
  return sameRepository(workspaceRoot, requestedRoot) ? requestedRoot : workspaceRoot
}
