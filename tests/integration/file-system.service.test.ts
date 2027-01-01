import { mkdtemp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { FileSystemService, MAX_TEXT_FILE_BYTES } from '../../electron/main/services/file-system.service'
import { removeTempDir } from '../helpers/removeTempDir'

const testWindows = process.platform === 'win32' ? test : test.skip

describe('FileSystemService', () => {
  let rootPath: string
  let service: FileSystemService

  test('chat image previews enforce the smaller cap before reading and preserve ordinary binary reads', async () => {
    const input = { workspaceId: 'test', rootPath, relativePath: 'example.png' }
    await writeFile(join(rootPath, input.relativePath), 'payload')
    const preview = await service.readBinary({ ...input, chatImage: 'preview' })
    expect(preview.base64).toBe('')
    expect(new URL(preview.previewUrl!).searchParams.get('w')).toBe('720')
    expect((await service.readBinary(input)).base64).toBe(Buffer.from('payload').toString('base64'))
    await writeFile(join(rootPath, input.relativePath), Buffer.alloc(6 * 1024 * 1024 + 1))
    for (const chatImage of ['preview', 'inline'] as const) {
      await expect(service.readBinary({ ...input, chatImage })).rejects.toThrow('Invalid project image')
    }
    const denied = new FileSystemService(() => null)
    await expect(denied.readBinary({ ...input, chatImage: 'preview' })).rejects.toThrow()
  })

  beforeEach(async () => {
    rootPath = await mkdtemp(join(tmpdir(), 'oxespace-fs-'))
    service = new FileSystemService()

    await mkdir(join(rootPath, 'src'), { recursive: true })
    await mkdir(join(rootPath, 'node_modules'), { recursive: true })
    await mkdir(join(rootPath, '.git'), { recursive: true })
    await mkdir(join(rootPath, 'dist'), { recursive: true })
    await writeFile(join(rootPath, 'src', 'index.ts'), 'export const value = 1\n', 'utf8')
    await writeFile(join(rootPath, 'README.md'), '# Readme\n', 'utf8')
    await writeFile(join(rootPath, 'node_modules', 'hidden.ts'), 'hidden\n', 'utf8')
    await writeFile(join(rootPath, '.git', 'config'), 'hidden\n', 'utf8')
    await writeFile(join(rootPath, 'dist', 'bundle.js'), 'hidden\n', 'utf8')
  })

  afterEach(async () => {
    service.closeAll()
    removeTempDir(rootPath)
  })

  test('a pending tree read resolves empty only for an available directory', async () => {
    const input = { workspaceId: 'project', rootPath, relativePath: 'empty' }
    await mkdir(join(rootPath, 'empty'))
    const guarded = new FileSystemService(id => id === input.workspaceId ? rootPath : null)
    const settled = vi.fn()
    const read = guarded.listTree(input).then(nodes => { settled(); return nodes })
    expect(settled).not.toHaveBeenCalled()
    await expect(read).resolves.toEqual([])
    expect(settled).toHaveBeenCalledOnce()
    await expect(guarded.listTree({ ...input, relativePath: 'missing' })).rejects.toThrow()
    await expect(guarded.listTree({ ...input, workspaceId: 'other' })).rejects.toThrow()
    await writeFile(join(rootPath, 'empty', 'new.txt'), 'test')
    await expect(guarded.listTree(input)).resolves.toMatchObject([{ name: 'new.txt' }])
  })

  test('lists workspace tree and excludes generated directories', async () => {
    const tree = await service.listTree({ workspaceId: 'workspace-1', rootPath })
    const names = tree.map((node) => node.name)

    expect(names).toContain('src')
    expect(names).toContain('README.md')
    expect(names).not.toContain('node_modules')
    expect(names).not.toContain('.git')
    expect(names).not.toContain('dist')
    expect(tree.find((node) => node.name === 'src')?.children).toBeUndefined()

    const srcTree = await service.listTree({ workspaceId: 'workspace-1', rootPath, relativePath: 'src' })
    expect(srcTree[0]).toMatchObject({
      name: 'index.ts',
      relativePath: 'src/index.ts',
      type: 'file'
    })
  })

  test('blocks traversal and absolute paths before filesystem access', async () => {
    await expect(service.readFile({ workspaceId: 'workspace-1', rootPath, relativePath: '../secret.txt' })).rejects.toThrow(
      'Path escapes workspace root'
    )
    await expect(service.readFile({ workspaceId: 'workspace-1', rootPath, relativePath: join(rootPath, '..', 'secret.txt') })).rejects.toThrow(
      'Path escapes workspace root'
    )
    await expect(service.readFile({ workspaceId: 'workspace-1', rootPath, relativePath: '/etc/passwd' })).rejects.toThrow(
      'Path escapes workspace root'
    )
  })

  // A backslash is path syntax only on Windows. On POSIX `..\secret.txt` is an
  // ordinary filename that resolves inside the root, so refusing it there would
  // be wrong — the traversal cases above already cover the real escape.
  testWindows('treats a backslash as a separator when escaping the root', async () => {
    await expect(service.readFile({ workspaceId: 'workspace-1', rootPath, relativePath: '..\\secret.txt' })).rejects.toThrow(
      'Path escapes workspace root'
    )
  })

  test('uses the workspace registry as the authoritative root', async () => {
    const guarded = new FileSystemService((workspaceId) => workspaceId === 'workspace-1' ? rootPath : null)
    await expect(guarded.readFile({
      workspaceId: 'workspace-1',
      rootPath: join(rootPath, 'src'),
      relativePath: 'index.ts'
    })).rejects.toThrow('does not match')
    await expect(guarded.readFile({
      workspaceId: 'missing',
      rootPath,
      relativePath: 'README.md'
    })).rejects.toThrow('not found')
  })

  test('blocks canonical paths that escape through a junction', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'oxespace-fs-outside-'))
    try {
      await writeFile(join(outside, 'secret.txt'), 'secret', 'utf8')
      await symlink(outside, join(rootPath, 'linked-outside'), 'junction')
      await expect(service.readFile({
        workspaceId: 'workspace-1',
        rootPath,
        relativePath: 'linked-outside/secret.txt'
      })).rejects.toThrow('resolves outside')
    } finally {
      removeTempDir(outside)
    }
  })

  test('reads text files inside the workspace', async () => {
    const readResult = await service.readFile({ workspaceId: 'workspace-1', rootPath, relativePath: 'src/index.ts' })
    expect(readResult.content).toBe('export const value = 1\n')
    expect(readResult.relativePath).toBe('src/index.ts')
  })

  test.skipIf(process.platform === 'win32')('rejects a symlink to a case-distinct sibling for reads, writes and previews', async () => {
    const registered = join(rootPath, 'Project')
    const outside = join(rootPath, 'project')
    await mkdir(registered)
    await mkdir(outside)
    await writeFile(join(outside, 'secret.txt'), 'preserve me')
    await writeFile(join(outside, 'secret.svg'), '<svg/>')
    await symlink(outside, join(registered, 'linked'))
    const guarded = new FileSystemService(() => registered)
    const input = { workspaceId: 'workspace-1', rootPath: registered, relativePath: 'linked/secret.txt' }
    await expect(guarded.readFile(input)).rejects.toThrow('resolves outside')
    await expect(guarded.readBinary({ ...input, relativePath: 'linked/secret.svg' })).rejects.toThrow('resolves outside')
    await expect(guarded.listTree({ ...input, relativePath: 'linked' })).rejects.toThrow('resolves outside')
    await expect(guarded.readFile({ ...input, rootPath: outside, relativePath: 'secret.txt' })).rejects.toThrow('does not match')
    expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('preserve me')
  })

  test('blocks large and binary files', async () => {
    await writeFile(join(rootPath, 'large.txt'), 'a'.repeat(MAX_TEXT_FILE_BYTES + 1), 'utf8')
    await writeFile(join(rootPath, 'binary.bin'), Buffer.from([0x00, 0x01, 0x02]))

    await expect(service.readFile({ workspaceId: 'workspace-1', rootPath, relativePath: 'large.txt' })).rejects.toThrow('larger than 2 MB')
    await expect(service.readFile({ workspaceId: 'workspace-1', rootPath, relativePath: 'binary.bin' })).rejects.toThrow('Binary files')
  })

  test('emits changes for watched files', async () => {
    const onChanged = vi.fn()
    const { watchId } = await service.watchFile({ workspaceId: 'workspace-1', rootPath, relativePath: 'README.md' }, onChanged)

    await writeFile(join(rootPath, 'README.md'), '# Updated\n', 'utf8')
    await vi.waitFor(() => {
      expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ watchId, relativePath: 'README.md', content: '# Updated\n' }))
    }, { timeout: 1500 })

    service.unwatchFile(watchId)
  })
})
