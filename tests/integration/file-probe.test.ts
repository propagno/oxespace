/**
 * OXE-541 · `fs:probe-paths`, the link existence check: a word printed in a terminal ("concluir/criar") made
 * `fs:list-tree` throw ENOENT in main, which Electron logs for every call. The probe answers `missing` instead, for a
 * missing path, a path that leaves the root and a file under a missing folder alike, and never rejects for one.
 */
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { FILE_PROBE_MAX_PATHS } from '../../shared/types/filesystem'
import { FileSystemService } from '../../electron/main/services/file-system.service'
import { removeTempDir } from '../helpers/removeTempDir'

const handlers = vi.hoisted(() => new Map<string, (event: unknown, input: unknown) => unknown>())
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, fn: (event: unknown, input: unknown) => unknown) => handlers.set(channel, fn) } }))

describe('fs:probe-paths', () => {
  let rootPath: string

  beforeEach(async () => {
    rootPath = await mkdtemp(join(tmpdir(), 'oxespace-probe-'))
    await mkdir(join(rootPath, 'src'), { recursive: true })
    await writeFile(join(rootPath, 'src', 'app.ts'), 'export {}\n', 'utf8')
    await writeFile(join(rootPath, 'README.md'), '# r\n', 'utf8')
  })

  afterEach(async () => { await removeTempDir(rootPath) })

  test('answers file, directory or missing per path, in order, and never rejects for a missing one', async () => {
    const service = new FileSystemService()
    const kinds = await service.probePaths({
      workspaceId: 'ws-1',
      rootPath,
      relativePaths: ['src/app.ts', 'src', 'concluir', 'concluir/criar', 'release/1.6.3', '445/.oxe/STATE.md', '../outside.txt', 'src/../README.md']
    })
    expect(kinds).toEqual(['file', 'directory', 'missing', 'missing', 'missing', 'missing', 'missing', 'file'])
  })

  test('the handler answers through the IPC without throwing, and refuses a malformed request', async () => {
    const { registerFileSystemIpc, parseFileSystemProbePathsInput } = await import('../../electron/main/ipc/file-system.ipc')
    const { IPC_CHANNELS } = await import('../../shared/types/ipc')
    registerFileSystemIpc({} as never, new FileSystemService())
    const handler = handlers.get(IPC_CHANNELS.fs.probePaths)!
    await expect(handler({}, { workspaceId: 'ws-1', rootPath, relativePaths: ['concluir', 'src/app.ts'] })).resolves.toEqual(['missing', 'file'])
    expect(() => parseFileSystemProbePathsInput({ workspaceId: 'ws-1', rootPath, relativePaths: [] })).toThrow('relativePaths')
    expect(() => parseFileSystemProbePathsInput({ workspaceId: 'ws-1', rootPath, relativePaths: Array(FILE_PROBE_MAX_PATHS + 1).fill('a.ts') })).toThrow('relativePaths')
    expect(() => parseFileSystemProbePathsInput({ workspaceId: 'ws-1', rootPath, relativePaths: [7] })).toThrow('relativePaths[]')
  })

  test('a root main does not know is still refused (an authorization, not a missing path)', async () => {
    const service = new FileSystemService(() => null)
    await expect(service.probePaths({ workspaceId: 'ws-x', rootPath, relativePaths: ['src/app.ts'] })).rejects.toThrow('not found')
  })
})
