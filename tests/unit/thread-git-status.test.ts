// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { threadGitStatus } from '../../electron/main/services/conversation/thread-git-status'

const git = vi.hoisted(() => vi.fn())
vi.mock('../../electron/main/utils/safe-git', () => ({ execGit: git }))
const folder = join(process.cwd(), 'tests', 'unit')

beforeEach(() => { git.mockReset() })

it('keeps both paths of a rename at the checkout root, including a linked worktree', async () => {
  const status = 'R  renamed.txt\0original.txt\0'
  git.mockResolvedValue({ stdout: status })
  const root = mkdtempSync(join(tmpdir(), 'oxe-git-status-'))
  try {
    mkdirSync(join(root, 'metadata'))
    writeFileSync(join(root, '.git'), 'gitdir: metadata\n')
    expect(await threadGitStatus(root)).toBe(status)
    expect(git).toHaveBeenCalledOnce()
    expect(git.mock.calls[0][1]).not.toContain('--no-renames')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('uses one scoped status for a clean subdirectory', async () => {
  git.mockResolvedValue({ stdout: '' })
  expect(await threadGitStatus(folder)).toBe('')
  expect(git).toHaveBeenCalledOnce()
  expect(git.mock.calls[0][1]).toContain('--no-renames')
})

it('rebases dirty paths verbatim and fails closed if the prefix is inconsistent', async () => {
  git.mockResolvedValueOnce({ stdout: '?? tests/unit/ação 🚀\0 M tests/unit/line\nbreak\0' })
    .mockResolvedValueOnce({ stdout: 'tests/unit/\n' })
  expect(await threadGitStatus(folder)).toBe('?? ação 🚀\0 M line\nbreak\0')
  git.mockResolvedValueOnce({ stdout: '?? outside.txt\0' })
    .mockResolvedValueOnce({ stdout: 'tests/unit/\n' })
  await expect(threadGitStatus(folder)).rejects.toThrow('outside conversation folder')
})
