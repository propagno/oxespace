import { expect, it, vi } from 'vitest'
import { projectIdentity } from '../../electron/main/services/project-identity'
import { execGit } from '../../electron/main/utils/safe-git'

vi.mock('../../electron/main/utils/safe-git', () => ({ execGit: vi.fn() }))
vi.mock('node:fs/promises', () => ({ realpath: async (name: string) => name }))

it('shares unfinished probes and forgets failed and successful lookups', async () => {
  const git = vi.mocked(execGit)
  git.mockRejectedValueOnce({ killed: true }).mockRejectedValueOnce({ code: 'ETIMEDOUT' })
  const attempts = await Promise.allSettled([projectIdentity('a'), projectIdentity('a')])
  expect(attempts.map(t => t.status)).toEqual(['rejected', 'rejected'])
  expect(git.mock.calls.map(c => c[2]?.timeout)).toEqual([2000, 5000])
  git.mockResolvedValue({ stdout: '.git', stderr: '' })
  await Promise.all([projectIdentity('a'), projectIdentity('a'), projectIdentity('b')])
  expect(git).toHaveBeenCalledTimes(4)
  await projectIdentity('a')
  expect(git).toHaveBeenCalledTimes(5)
})
