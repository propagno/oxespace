import { mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { FileSystemService } from '../../electron/main/services/file-system.service'
import { registerMediaProtocol } from '../../electron/main/services/media/media-protocol'
import { removeTempDir } from '../helpers/removeTempDir'

const handle = vi.hoisted(() => vi.fn<(_scheme: string, handler: (request: Request) => Promise<Response>) => void>())
vi.mock('electron', () => ({ protocol: { handle }, nativeImage: { createFromPath: () => ({ isEmpty: () => true }) } }))

it('serves a chat preview through the authorized local protocol and rechecks size and access at fetch time', async () => {
  const rootPath = await mkdtemp(join(tmpdir(), 'oxe-preview-'))
  try {
    const relativePath = 'example image.png'
    const file = join(rootPath, relativePath)
    await writeFile(file, 'image')
    const fs = new FileSystemService(() => rootPath)
    const preview = await fs.readBinary({ rootPath, workspaceId: 'fixture', relativePath, chatImage: 'preview' })
    let roots = [rootPath]
    registerMediaProtocol(() => roots)
    const fetchPreview = () => handle.mock.calls[0][1](new Request(preview.previewUrl!))
    const valid = await fetchPreview()
    expect(valid.status).toBe(200)
    expect(await valid.text()).toBe('image')
    await writeFile(file, Buffer.alloc(6 * 1024 * 1024 + 1))
    expect((await fetchPreview()).status).toBe(413)
    roots = []
    expect((await fetchPreview()).status).toBe(403)
  } finally { removeTempDir(rootPath) }
})
