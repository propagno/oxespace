import { writeFile } from 'node:fs/promises'

/** The native dialog is the sole source of the path. Never replace a project file. */
export async function exportDraft(text: unknown, pick: () => Promise<string | undefined>) {
  if (typeof text !== 'string') throw Error('Invalid draft')
  if (Buffer.byteLength(text, 'utf8') > 2 * 1024 * 1024) return 'too-large'
  const path = await pick()
  if (!path) return 'cancelled'
  try {
    await writeFile(path, text, { flag: 'wx', encoding: 'utf8', mode: 0o600 })
    return 'saved'
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'exists'
    throw error
  }
}
