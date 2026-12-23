import { expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ThreadAttachmentStore } from '../../electron/main/services/conversation/thread-attachments'
import { TemporaryImages } from '../../electron/main/services/conversation/thread-attachments'
import { resolveMediaTarget } from '../../electron/main/services/media/media-protocol'

it('requires selection of the exact temporary image, keeps it across restart, and removes it with its thread', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oxe-temp-image-'))
  const path = join(dir, 'art.png')
  const root = join(dir, 'attachments')
  const store = new TemporaryImages(root, dir)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64')
  try {
    await writeFile(path, 'invalid')
    expect(resolveMediaTarget({ target: path }, { searchRoots: [], allowedRoots: [], turnPaths: [path] }).outsideScope).toBe(true)
    await expect(store.importSelected('one', path, path)).rejects.toThrow()
    await writeFile(path, png)
    expect(await store.lookup('one', path)).toBeNull()
    expect(await store.lookup('../other', path)).toBeUndefined()
    expect(await store.lookup('one', join(dir, '..', 'other.png'))).toBeUndefined()
    await expect(store.importSelected('one', path, join(dir, 'other.png'))).rejects.toThrow()
    const copy = await store.importSelected('one', path, path)
    await rm(path)
    const after = new TemporaryImages(root, dir)
    expect(await after.lookup('one', path)).toBe(copy)
    expect(await readFile(copy)).toEqual(png)
    expect(await after.lookup('two', path)).toBeNull()
    await new ThreadAttachmentStore(root).removeThread('one')
    expect(await after.lookup('one', path)).toBeNull()
  } finally { await rm(dir, { recursive: true, force: true }) }
})
