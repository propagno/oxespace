import { createRequire } from 'node:module'
import { join } from 'node:path'

type Images = { before: string; after: string }
type Addon = { checkpointCounts(files: Images[]): Promise<unknown> }
const load = createRequire(import.meta.url)
let addon: Addon | null | undefined
let inFlight = 0

export function loadCheckpointAddon(directory: string): Addon {
  const binary = load(join(directory, 'oxe-chat.node')) as Addon
  if (typeof binary.checkpointCounts !== 'function') throw new Error('Missing checkpointCounts export')
  return binary
}

export async function countNative(files: Images[]): Promise<unknown> {
  // Never resolve executable code relative to the user's repository.
  if (!process.versions.electron || inFlight >= 2 || addon === null) return
  inFlight++
  try {
    if (addon === undefined) {
      try {
        const { app } = await import('electron')
        const directory = app.isPackaged ? join(process.resourcesPath, 'bin') : join(app.getAppPath(), 'out', 'native')
        addon = loadCheckpointAddon(directory)
      } catch {
        addon = null
        return
      }
    }
    return await addon.checkpointCounts(files)
  } catch {
    // Work budget exceeded or incompatible addon. Caller computes the same counts locally.
    return undefined
  } finally { inFlight-- }
}
