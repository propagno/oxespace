import { resolve } from 'node:path'
import { realpathNative } from '../file-system.service'
import { ensure } from './policy'

/** Caller must resolve and authorize the worktree through the execution host. */
export async function verifyCandidate(git: (cwd: string, args: string[]) => Promise<string>,
  root: string, candidate: string, parents: string[]) {
  ensure(parents.length && [candidate, ...parents].every(value => /^[a-f0-9]{40}$/.test(value)), 'INVALID_SHA')
  const read = async (...args: string[]) => (await git(root, ['--no-replace-objects', ...args])).trim()
  const inspect = async () => {
    const top = resolve(await read('rev-parse', '--show-toplevel'))
    if (top !== resolve(root)) {
      // Git for Windows can normalize drive case or expand a short directory name.
      // Compare existing native paths, never case-fold potentially distinct directories.
      ensure(process.platform === 'win32', 'WRONG_ROOT')
      const [actual, expected] = await Promise.all([realpathNative(top), realpathNative(root)])
        .catch(() => { throw Error('WRONG_ROOT') })
      ensure(actual === expected, 'WRONG_ROOT')
    }
    ensure(await read('rev-parse', 'HEAD') === candidate, 'HEAD_CHANGED')
    ensure(!await read('status', '--porcelain', '--untracked-files=all'), 'DIRTY_CHECKOUT')
  }
  await inspect()
  for (const parent of new Set(parents)) {
    ensure(await read('merge-base', parent, candidate) === parent, 'MISSING_PARENT')
  }
  await inspect()
  return candidate
}
