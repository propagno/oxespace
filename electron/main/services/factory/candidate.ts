import { resolve } from 'node:path'
import { ensure } from './policy'

/** Caller must resolve and authorize the worktree through the execution host. */
export async function verifyCandidate(git: (cwd: string, args: string[]) => Promise<string>,
  root: string, candidate: string, parents: string[]) {
  ensure(parents.length && [candidate, ...parents].every(value => /^[a-f0-9]{40}$/.test(value)), 'INVALID_SHA')
  const read = async (...args: string[]) => (await git(root, ['--no-replace-objects', ...args])).trim()
  const inspect = async () => {
    ensure(resolve(await read('rev-parse', '--show-toplevel')) === resolve(root), 'WRONG_ROOT')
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
