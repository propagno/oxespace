import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { execGit } from '../utils/safe-git'

/** Runs the identity probe again once when it timed out; any other failure is thrown as is. */
export async function retryIdentityProbe<T>(probe: () => Promise<T>): Promise<T> {
  try { return await probe() }
  catch (error) {
    const failure = error as { killed?: boolean; code?: string }
    if (failure?.killed || failure?.code === 'ETIMEDOUT') return probe()
    throw error
  }
}

/**
 * A project's identity: the real path of its Git common dir (so every worktree of a repository shares one), or the
 * real path of the folder when it is not a repository (or Git refuses it for dubious ownership). Lower-cased with
 * forward slashes on Windows.
 */
export async function projectIdentity(cwd: string): Promise<string> {
  const root = await realpath(cwd)
  const running = probes.get(root)
  if (running) return running
  const current = probeIdentity(root)
  probes.set(root, current)
  try { return await current }
  finally { probes.delete(root) }
}

// Share concurrent lookups only. A completed lookup must never outlive a
// repository move, trust change or worktree replacement.
const probes = new Map<string, Promise<string>>()

async function probeIdentity(root: string): Promise<string> {
  let identity = root
  try {
    let attempt = 0
    const probe = () => execGit(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { timeout: ++attempt === 1 ? 2000 : 5000 })
    // A heavily loaded Windows host can delay process startup beyond the
    // bounded probe. Retry one timeout only; never convert it into a new identity.
    const result = await retryIdentityProbe(probe)
    identity = await realpath(resolve(root, result.stdout.trim()))
  } catch (error) {
    // Timeouts, missing Git and permission errors must not mint a second identity.
    // Non-git folders and dubious-ownership repos fall back deterministically to the folder path.
    const stderr = String((error as { stderr?: string }).stderr ?? '')
    if ((error as { killed?: boolean }).killed || (error as { code?: string }).code === 'ETIMEDOUT') {
      throw new Error('Git project lookup timed out after two attempts. Try again when the system is less busy.', { cause: error })
    }
    if (!/not a git repository|dubious ownership/i.test(stderr)) throw error
  }
  return process.platform === 'win32' ? identity.replace(/\\/g, '/').toLowerCase() : identity
}
