import { gitCommonDir } from '../git-common-dir'
import { execGit } from '../../utils/safe-git'

const options = { maxBuffer: 16 * 1024 * 1024, timeout: 15000 }

export function branchArgs(untracked: 'all' | 'normal', nested = false): string[] {
  return ['status', '--porcelain=v2', '--branch', '--no-ahead-behind', '-z', '--untracked-files=' + untracked,
    ...(nested ? ['--no-renames'] : []), '--', '.']
}

/** Keep the checkpoint's porcelain v1 NUL contract, including both names of a rename. */
export function parseBranchStatus(output: string) {
  if (!output.endsWith('\0')) return
  const records = output.split('\0')
  let branch = '', baseCommit: string | undefined, changes = 0
  const paths: string[] = []
  for (let i = 0; i < records.length - 1; i++) {
    const record = records[i]
    if (record.startsWith('# ')) {
      if (record.startsWith('# branch.oid ')) {
        const oid = record.slice(13)
        if (oid === '(initial)') baseCommit = ''
        else if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid)) baseCommit = oid
      }
      if (record.startsWith('# branch.head ')) branch = record.slice(14)
      continue
    }
    changes++
    if (record.startsWith('? ') && record.length > 2) {
      paths.push('?? ' + record.slice(2))
      continue
    }
    // Fixed fields precede the raw path. Never trim or split a filename on whitespace.
    const fields = record.startsWith('1 ') ? 8 : record.startsWith('2 ') ? 9 : record.startsWith('u ') ? 10 : 0
    if (!fields || record[4] !== ' ') return
    let start = 0
    for (let field = 0; field < fields; field++) {
      start = record.indexOf(' ', start) + 1
      if (!start || start >= record.length) return
    }
    paths.push(record.slice(2, 4).replaceAll('.', ' ') + ' ' + record.slice(start))
    if (fields === 9) {
      const original = records[++i]
      if (!original) return
      paths.push(original)
    }
  }
  if (baseCommit === undefined || !branch) return
  return {
    baseCommit, changes, branch: !baseCommit ? '' : branch === '(detached)' ? 'HEAD' : branch,
    statusOutput: paths.length ? paths.join('\0') + '\0' : ''
  }
}

export async function threadGitBaseline(root: string) {
  const nested = gitCommonDir(root) === null
  const result = await execGit(root, branchArgs('all', nested), options)
  const parsed = parseBranchStatus(result.stdout)
  if (!parsed) throw new Error('Incomplete Git branch status')
  // A nested checkout disables rename detection. Normal status may also collapse
  // untracked directories. A file directly under the repository root cannot
  // be collapsed. With -z Git uses raw slash-separated paths even on Windows.
  const reusable = !parsed.changes || (
    !nested && Buffer.byteLength(result.stdout) <= 1024 * 1024 && !/\0\? [^\0]*\//.test(result.stdout)
  )
  return {
    baseCommit: parsed.baseCommit, statusOutput: await relativeStatus(root, nested, parsed.statusOutput),
    summary: reusable ? { root, branch: parsed.branch, changes: parsed.changes } : undefined
  }
}

/** Git porcelain paths are repository-relative even when the caller opened a subdirectory. */
export async function threadGitStatus(root: string): Promise<string> {
  const nested = gitCommonDir(root) === null
  // In a subtree, represent renames as delete + add to keep each record inside the pathspec.
  const { stdout } = await execGit(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all',
    ...(nested ? ['--no-renames'] : []), '--', '.'], options)
  return relativeStatus(root, nested, stdout)
}

async function relativeStatus(root: string, nested: boolean, stdout: string): Promise<string> {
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
