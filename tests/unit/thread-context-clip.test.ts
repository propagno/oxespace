import { afterEach, expect, it, vi } from 'vitest'
import { MAX_CHANGES_BYTES, resolveGitChangesContext } from '../../electron/main/services/conversation/thread-context-sources'

const git = vi.hoisted(() => ({ patch: '' }))
vi.mock('../../electron/main/utils/safe-git', () => ({
  execGit: async (_root: string, args: string[]) => ({ stdout: args.includes('--unified=2') ? git.patch : '' })
}))

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); git.patch = '' })

it('matches full encoding at every byte boundary of a mixed diff', async () => {
  vi.stubEnv('OXE_RUST_CHAT', 'off')
  git.patch = 'Aé🚀\uFFFD中文z'
  const raw = 'Diff excerpt:\n' + git.patch
  const encoded = Buffer.from(raw)
  for (let limit = 0; limit <= encoded.length + 1; limit++) {
    const result = await resolveGitChangesContext('.', limit)
    const expected = encoded.subarray(0, limit).toString().replace(/\uFFFD+$/, '')
    expect(result?.bytes).toBe(Buffer.byteLength(expected))
    expect(result?.truncated === true).toBe(limit < encoded.length)
    expect(result?.block.split('\n').slice(1).join('\n').startsWith(expected + '\n')).toBe(true)
  }
})

it('only encodes a bounded prefix of a large ASCII diff', async () => {
  vi.stubEnv('OXE_RUST_CHAT', 'off')
  git.patch = '+change\n'.repeat(32768)
  const from = vi.spyOn(Buffer, 'from')
  const result = await resolveGitChangesContext('.')
  const sizes = from.mock.calls.map(([value]) => String(value)).filter(s => s.startsWith('Diff excerpt:\n')).map(s => s.length)
  from.mockRestore()
  expect(result?.bytes).toBe(MAX_CHANGES_BYTES)
  expect(sizes).toEqual([MAX_CHANGES_BYTES])
})
