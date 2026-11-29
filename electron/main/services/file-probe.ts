import { normalize, sep } from 'node:path'
import type { FileProbeKind } from '../../../shared/types/filesystem'
import { safeJoin } from '../utils/safe-join'

/**
 * OXE-541 · The cheap existence check behind terminal and chat path links (FileSystemService.probePaths, loaded on its
 * first call). Before it, a link asked for its folder's listing through `fs:list-tree`, so a word an agent printed
 * ("concluir/criar", "release/1.6.3") listed a folder that does not exist and main threw ENOENT, which Electron logs
 * for every call. Here each path gets one stat: a path that is missing, leaves the root (lexically or through a link),
 * or cannot be read is `missing`, an answer, never an error. The root was authorized by the caller, and the file system
 * calls are FileSystemService's (the workspace fs allowlist: no other module imports node:fs for project files).
 */
export interface ProbeFs {
  realpath(path: string): Promise<string>
  stat(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean }>
}

export async function probeUnderRoot(rootPath: string, relativePaths: readonly string[], { realpath, stat }: ProbeFs): Promise<FileProbeKind[]> {
  const canonicalRoot = await realpath(rootPath).then(normalize, () => null)
  if (!canonicalRoot) return relativePaths.map(() => 'missing')
  const prefix = canonicalRoot.endsWith(sep) ? canonicalRoot : `${canonicalRoot}${sep}`
  return Promise.all(relativePaths.map(async (relativePath): Promise<FileProbeKind> => {
    try {
      const target = normalize(await realpath(safeJoin(rootPath, relativePath)))
      if (target !== canonicalRoot && !target.startsWith(prefix)) return 'missing'
      const found = await stat(target)
      return found.isFile() ? 'file' : found.isDirectory() ? 'directory' : 'missing'
    } catch {
      return 'missing'
    }
  }))
}
