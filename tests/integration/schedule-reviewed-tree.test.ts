// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyAutomationRunToCheckout, collectAutomationDiff, createPrForAutomationRun,
  type AutomationWorktreeHost
} from '../../electron/main/services/schedules/automation-worktree'
import { removeTempDir } from '../helpers/removeTempDir'

vi.setConfig({ testTimeout: 120000, hookTimeout: 30000 })
let sandbox: string
let projectRoot: string
let worktreePath: string
let baseSha: string
const branchName = 'automation/review-1'
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'oxe-schedule-review-'))
  projectRoot = join(sandbox, 'main')
  worktreePath = join(sandbox, 'agent')
  git(sandbox, 'init', '-b', 'main', projectRoot)
  git(projectRoot, 'config', 'user.name', 'Automation Test')
  git(projectRoot, 'config', 'user.email', 'test@example.invalid')
  git(projectRoot, 'commit', '--allow-empty', '-m', 'base')
  baseSha = git(projectRoot, 'rev-parse', 'HEAD')
  git(projectRoot, 'worktree', 'add', '-b', branchName, worktreePath, 'HEAD')
})

afterEach(() => removeTempDir(sandbox))

describe('reviewed automation tree', () => {
  it('shows all 201 new files and applies that exact tree, refusing drift after review', async () => {
    for (let index = 0; index < 201; index++) {
      writeFileSync(join(worktreePath, 'revis\u00e3o ' + index + '.txt'), 'file ' + index + '\n')
    }
    const diff = await collectAutomationDiff(worktreePath, baseSha)
    expect(diff.filesChanged).toBe(201)
    expect(diff.files).toHaveLength(201)
    expect(diff.files.map(file => file.path)).toContain('revis\u00e3o 200.txt')
    expect(diff.additions).toBe(201)
    expect(diff.reviewKey).toBeTruthy()
    expect(git(worktreePath, 'diff', '--cached')).toBe('')
    const input = { worktreePath, projectRoot, baseSha, branchName, reviewKey: diff.reviewKey! }
    const file = join(worktreePath, 'revis\u00e3o 0.txt')
    writeFileSync(file, 'not seen\n')
    await expect(applyAutomationRunToCheckout(input)).rejects.toMatchObject({ code: 'STALE_REVIEW' })
    expect(git(projectRoot, 'diff', '--cached')).toBe('')
    expect(git(worktreePath, 'rev-parse', 'HEAD')).toBe(baseSha)
    writeFileSync(file, 'file 0\n')
    await expect(applyAutomationRunToCheckout(input)).resolves.toEqual({ applied: true })
    expect(git(projectRoot, 'write-tree')).toBe(diff.tree)
    expect(git(projectRoot, 'diff', '--cached', '--name-only').split('\n')).toHaveLength(201)
  })

  it('refuses to squash unreviewed history after a switch to an older destination', async () => {
    writeFileSync(join(worktreePath, 'not-in-review.txt'), 'present at the start')
    git(worktreePath, 'add', '.')
    git(worktreePath, 'commit', '-m', 'automation base on a newer branch')
    const newer = git(worktreePath, 'rev-parse', 'HEAD')
    writeFileSync(join(worktreePath, 'shown.txt'), 'reviewed')
    const diff = await collectAutomationDiff(worktreePath, newer)
    expect(diff.files.map(f => f.path)).toEqual(['shown.txt'])
    await expect(applyAutomationRunToCheckout({
      worktreePath, projectRoot, branchName, baseSha: newer, reviewKey: diff.reviewKey!
    })).rejects.toMatchObject({ code: 'STALE_REVIEW' })
    expect(git(projectRoot, 'status', '--porcelain')).toBe('')
    expect(git(worktreePath, 'rev-parse', 'HEAD')).toBe(newer)
  })

  it('passes only the commit corresponding to the reviewed tree to the network adapter', async () => {
    writeFileSync(join(worktreePath, 'change.txt'), 'reviewed\n')
    const diff = await collectAutomationDiff(worktreePath, baseSha)
    const pushBranch = vi.fn()
    const createPullRequest = vi.fn(async () => ({ url: 'https://example.invalid/42' }))
    await createPrForAutomationRun({ pushBranch, createPullRequest } as unknown as AutomationWorktreeHost, {
      projectRoot, worktreePath, branchName, baseSha, reviewKey: diff.reviewKey!, title: 'review', body: ''
    })
    const commit = git(worktreePath, 'rev-parse', 'HEAD')
    expect(git(worktreePath, 'rev-parse', commit + '^{tree}')).toBe(diff.tree)
    expect(pushBranch).toHaveBeenCalledWith({ rootPath: worktreePath, branch: branchName, commit })
    expect(createPullRequest).toHaveBeenCalledOnce()
  })

  it('enforces the UTF-8 byte ceiling, blocks partial PRs and leaves staged content untouched', async () => {
    writeFileSync(join(worktreePath, 'large.txt'), 'staged\n')
    git(worktreePath, 'add', 'large.txt')
    const before = git(worktreePath, 'write-tree')
    writeFileSync(join(worktreePath, 'large.txt'), '\u00e1\u00e3\u00ea'.repeat(130000))
    const diff = await collectAutomationDiff(worktreePath, baseSha)
    expect(Buffer.byteLength(diff.unifiedDiff)).toBeLessThanOrEqual(524288)
    expect(diff.unifiedDiff).toContain('diff truncated')
    expect(diff.unifiedDiff).not.toContain('\ufffd')
    expect(diff.reviewKey).toBeNull()
    const pushBranch = vi.fn()
    const host = { pushBranch, createPullRequest: vi.fn() } as unknown as AutomationWorktreeHost
    await expect(createPrForAutomationRun(host, {
      worktreePath, projectRoot, baseSha, branchName, title: 'review', body: '', reviewKey: 'not-a-review'
    })).rejects.toMatchObject({ code: 'STALE_REVIEW' })
    expect(git(worktreePath, 'write-tree')).toBe(before)
    expect(pushBranch).not.toHaveBeenCalled()
  })
})
