import { createHash } from 'node:crypto'
import { open, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { ThreadAttachmentStore } from '../conversation/thread-attachments'

const types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' } as const
const canonical = (path: string) => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)

function child(root: string, path: string) {
  const rel = relative(root, path)
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
}

/** Remember only a user-selected file. The association and attachment share thread deletion. */
export class TemporaryImages {
  private readonly store: ThreadAttachmentStore

  constructor(private readonly root: string, private readonly temp: string) {
    this.store = new ThreadAttachmentStore(root)
  }

  private reference(threadId: string, path: string) {
    if (!/^[a-z0-9-]{1,80}$/i.test(threadId) || !isAbsolute(path) || path.length > 4096 ||
        /^[\\/]{2}/.test(path) || /[:?#\0]/.test(path.replace(/^[a-z]:/i, '')) || !child(this.temp, path)) return
    const ext = extname(path).toLowerCase()
    if (!Object.hasOwn(types, ext)) return
    const key = createHash('sha256').update(canonical(path)).digest('hex')
    return { link: join(this.root, threadId, 'preview-' + key + '.ref'), mimeType: types[ext as keyof typeof types] }
  }

  async lookup(threadId: string, path: string): Promise<string | null | undefined> {
    const ref = this.reference(threadId, path)
    if (!ref) return undefined
    try {
      const id = await readFile(ref.link, 'utf8')
      const [attachment] = await this.store.resolve(threadId, [id])
      return attachment.path ?? null
    } catch { return null }
  }

  async importSelected(threadId: string, path: string, selected: string) {
    const ref = this.reference(threadId, path)
    if (!ref || canonical(selected) !== canonical(path)) throw Error('Select the referenced image')
    const previous = await this.lookup(threadId, path)
    if (previous) return previous
    const source = await realpath(selected)
    const tempRoot = await realpath(this.temp)
    const expected = join(tempRoot, relative(this.temp, selected))
    if (!child(tempRoot, source) || canonical(source) !== canonical(expected)) throw Error('Invalid temporary image')
    const handle = await open(source, 'r')
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || !stat.size || stat.size > 10 * 1024 * 1024) throw Error('Invalid image size')
      const data = Buffer.alloc(stat.size)
      let offset = 0
      while (offset < data.length) {
        const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
        if (!bytesRead) throw Error('Incomplete image')
        offset += bytesRead
      }
      const attachment = await this.store.add(threadId, { name: basename(path), mimeType: ref.mimeType, data })
      try {
        await writeFile(ref.link, attachment.id, { flag: 'wx' })
      } catch (error) {
        await this.store.remove(threadId, attachment.id)
        const existing = await this.lookup(threadId, path)
        if (existing) return existing
        throw error
      }
      return (await this.store.resolve(threadId, [attachment.id]))[0].path!
    } finally { await handle.close() }
  }
}
