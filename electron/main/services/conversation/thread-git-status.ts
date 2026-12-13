import { gitCommonDir } from '../git-common-dir'
import { execGit } from '../../utils/safe-git'

/** Git porcelain paths are repository-relative even when the caller opened a subdirectory. */
export async function threadGitStatus(root: string): Promise<string> {
  const options = { maxBuffer: 16 * 1024 * 1024, timeout: 15000 }
  const nested = gitCommonDir(root) === null
  // In a subtree, represent renames as delete + add to keep each record inside the pathspec.
  const { stdout } = await execGit(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all',
    ...(nested ? ['--no-renames'] : []), '--', '.'], options)
  // A clean subtree has no names to rebase. Avoid starting Git just to
  // discover a prefix we won't use, including on the finalization path.
  if (!nested || !stdout) return stdout
  const prefix = (await execGit(root, ['rev-parse', '--show-prefix'], options)).stdout.replace(/\r?\n$/, '')
  if (!prefix) return stdout
  return stdout.split('\0').map(record => {
    if (!record) return ''
    if (!record.slice(3).startsWith(prefix)) throw new Error('Git status path outside conversation folder')
    return record.slice(0, 3) + record.slice(3 + prefix.length)
  }).join('\0')
}
