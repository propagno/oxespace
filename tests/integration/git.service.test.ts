import { describe, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GitService, parseGitControlStatus, type SpawnGitResult } from '../../electron/main/services/git.service'

function result(stdout = '', status = 0, stderr = ''): SpawnGitResult {
  return { stdout, stderr, status }
}

describe('GitService', () => {
  test('a late unresolved comparison stays separate from a successful retry and a clean tree', async () => {
    let release!: (value: SpawnGitResult) => void
    const pending = new Promise<SpawnGitResult>(resolve => { release = resolve })
    let first = true
    const service = new GitService({ spawnGit: async args => {
      if (args[0] === 'merge-base') {
        if (first) { first = false; return pending }
        return result('a'.repeat(40))
      }
      if (args.includes('diff') && args.includes('main')) {
        return result(':100644 100644 aaaaaaa bbbbbbb M\0file.ts\0' + '1\t0\tfile.ts\0')
      }
      return result()
    } })
    const late = service.getDiffSummary('repo', 'main', false)
    const retry = await service.getDiffSummary('repo', 'main', false)
    expect(retry.error).toBeUndefined()
    expect(retry.files).toMatchObject([{ path: 'file.ts', additions: 1 }])
    release(result('', 128, 'private detail'))
    expect(await late).toMatchObject({ error: expect.any(String), messageCode: { code: 'git.base.unresolved', params: { base: 'main' } } })
    const clean = await service.getDiffSummary('repo', 'HEAD', false)
    expect(clean.files).toEqual([])
    expect(clean.error).toBeUndefined()
    expect(clean.messageCode).toBeUndefined()
  })

  test('direct comparison reports an unresolved base without exposing stderr', async () => {
    const service = new GitService({ spawnGit: async () => result('', 128, 'private detail') })
    const summary = await service.getDiffSummary('repo', 'absent', true, undefined, 'direct')
    expect(summary.messageCode).toEqual({ code: 'git.base.unresolved', params: { base: 'absent' } })
    expect(summary.error).toContain('absent')
    expect(summary.error).not.toContain('private detail')
  })

  test('an explicit side B distinguishes a missing base from unrelated histories', async () => {
    const service = new GitService({ spawnGit: async args =>
      args[0] === 'merge-base' || args.includes('absent^{commit}') ? result('', 1) : result('a'.repeat(40))
    })
    const missing = await service.getDiffSummary('repo', 'absent', false, 'feature')
    expect(missing.messageCode).toEqual({ code: 'git.base.unresolved', params: { base: 'absent' } })
    expect(missing.head).toBe('feature')
    const unrelated = await service.getDiffSummary('repo', 'main', false, 'feature')
    expect(unrelated.error).toContain('no common ancestor')
    expect(unrelated.messageCode).toBeUndefined()
  })

  test('failed staged counts cannot give an empty success or leak diagnostics', async () => {
    const service = new GitService({ spawnGit: async args =>
      args.includes('--numstat') ? result('', 1, 'fatal: /home/private/repo') : result()
    })
    const summary = await service.getDiffSummary('repo', 'HEAD', false, undefined, 'staged')
    expect(summary.error).toBeTruthy()
    expect(summary.error).not.toContain('/home/private')
  })

  test('returns untracked files beyond the 500-file RPC batch size', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oxe-untracked-'))
    try {
      const paths = Array.from({ length: 501 }, (_, index) => `file-${index}.txt`)
      for (const path of paths) writeFileSync(join(root, path), 'line\n')
      const service = new GitService({ spawnGit: async args => {
        if (args.includes('ls-files')) return result(paths.join('\0') + '\0')
        return result(args.includes('diff') ? '' : 'a'.repeat(40))
      } })
      const summary = await service.getDiffSummary(root, 'HEAD', true)
      expect(summary.files.map(file => file.path)).toEqual(paths)
      expect(summary.additions).toBe(501)
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 3 })
    }
  }, 30_000)
  test('reports a failed untracked scan instead of presenting a clean worktree', async () => {
    const service = new GitService({ spawnGit: async args => {
      if (args.includes('ls-files')) return result('', 1, 'untracked scan failed')
      return result(args.includes('diff') ? '' : 'a'.repeat(40))
    } })
    for (const mode of ['direct', 'merge-base'] as const) {
      const summary = await service.getDiffSummary('C:/repo', 'HEAD', true, undefined, mode)
      expect(summary.error).toBe('untracked scan failed')
    }
  })
  test('parses porcelain v2 changes, conflicts, renames and branch divergence without losing paths', () => {
    const raw = [
      '# branch.oid abc', '# branch.head feature/test', '# branch.upstream origin/feature/test', '# branch.ab +2 -1',
      '1 .M N... 100644 100644 100644 aaa bbb src/file with spaces.ts',
      '2 R. N... 100644 100644 100644 aaa bbb R100 docs/new name.md', 'docs/old name.md',
      'u UU N... 100644 100644 100644 100644 aaa bbb ccc src/conflict.ts',
      '? new folder/', ''
    ].join('\0')
    const status = parseGitControlStatus(raw)
    expect(status).toMatchObject({ branch: 'feature/test', upstream: 'origin/feature/test', ahead: 2, behind: 1 })
    expect(status.files).toEqual([
      { path: 'src/file with spaces.ts', staged: false, unstaged: true, untracked: false, conflicted: false, status: '.M' },
      { path: 'docs/new name.md', staged: true, unstaged: false, untracked: false, conflicted: false, status: 'R.' },
      { path: 'src/conflict.ts', staged: true, unstaged: true, untracked: false, conflicted: true, status: 'UU' },
      { path: 'new folder/', staged: false, unstaged: true, untracked: true, conflicted: false, status: '?' }
    ])
  })

  test('reads local Git status without invoking GitHub CLI', async () => {
    const spawnGit = vi.fn().mockResolvedValue(result('# branch.head main\0? notes.md\0'))
    const service = new GitService({ spawnGit })
    await expect(service.getStatus('C:/repo')).resolves.toMatchObject({ branch: 'main', files: [{ path: 'notes.md', untracked: true }] })
    expect(spawnGit).toHaveBeenCalledTimes(1)
    expect(spawnGit.mock.calls[0][0]).toContain('--porcelain=v2')
  })
  test('reads the current branch from a normal work tree', async () => {
    const spawnGit = vi.fn()
      .mockResolvedValueOnce(result('true\n'))
      .mockResolvedValueOnce(result('codex/workspace-customization-release\n'))
    const service = new GitService({ spawnGit })

    await expect(service.getBranch('C:/repo')).resolves.toEqual({
      branch: 'codex/workspace-customization-release',
      detached: false,
      shortSha: null,
      error: null
    })
  })

  test('falls back to rev-parse when branch --show-current is empty', async () => {
    const spawnGit = vi.fn()
      .mockResolvedValueOnce(result('true\n'))
      .mockResolvedValueOnce(result('\n'))
      .mockResolvedValueOnce(result('feature/fallback\n'))
    const service = new GitService({ spawnGit })

    await expect(service.getBranch('C:/repo')).resolves.toMatchObject({
      branch: 'feature/fallback',
      detached: false,
      shortSha: null
    })
  })

  test('returns detached sha when HEAD is detached', async () => {
    const spawnGit = vi.fn()
      .mockResolvedValueOnce(result('true\n'))
      .mockResolvedValueOnce(result('\n'))
      .mockResolvedValueOnce(result('HEAD\n'))
      .mockResolvedValueOnce(result('', 1, 'not symbolic'))
      .mockResolvedValueOnce(result('abc1234\n'))
    const service = new GitService({ spawnGit })

    await expect(service.getBranch('C:/repo')).resolves.toEqual({
      branch: null,
      detached: true,
      shortSha: 'abc1234',
      error: null
    })
  })
})
