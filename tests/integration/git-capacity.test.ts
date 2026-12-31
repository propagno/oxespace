import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { GitService, parseDiffOutput, parseGitControlStatus } from '../../electron/main/services/git.service'
import { GitHubRepositoryService } from '../../electron/main/services/github/repository.service'
import { removeTempDir } from '../helpers/removeTempDir'

it('signals only an omitted path or change, including a trailing LF at the exact limit', () => {
  const full = Array.from({ length: 1000 }, (_, i) => '? file-' + i + '\0').join('')
  expect(parseGitControlStatus(full).truncated).toBeFalsy()
  const extra = parseGitControlStatus(full + '? extra\0')
  expect(extra.truncated).toBe(true)
  expect(extra.files).toHaveLength(1000)
  const patch = 'diff --git a/f b/f\n@@ -0,0 +1,2000 @@\n' + '+a\n'.repeat(2000)
  expect(parseDiffOutput(patch)[0].hunks[0].lines).toHaveLength(2000)
  expect(parseDiffOutput(patch + '+more\n')[0].hunks[0].lines.at(-1)?.content).toContain('truncated')
})

it('keeps review paths and +/- content and unstages the full unborn index without touching files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oxe-index-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  try {
    git('init', '-q')
    const file = join(root, 'ação nova.txt')
    writeFileSync(file, '++new\n')
    writeFileSync(join(root, 'other.txt'), 'keep\n')
    git('add', '-A')
    const patch = git('-c', 'core.quotePath=true', 'diff', '--cached')
    expect(parseDiffOutput(patch)).toContainEqual(expect.objectContaining({ path: 'ação nova.txt', additions: 1 }))
    const service = new GitHubRepositoryService({
      runGit: async (args: string[]) => git(...args)
    } as unknown as ConstructorParameters<typeof GitHubRepositoryService>[0])
    await service.unstageAll({ rootPath: root, workspaceId: 'qa' })
    expect(git('ls-files')).toBe('')
    expect(readFileSync(file, 'utf8')).toBe('++new\n')
    expect(readFileSync(join(root, 'other.txt'), 'utf8')).toBe('keep\n')
    const diff = parseDiffOutput('diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n---old\n+++new\n')
    expect(diff[0]).toMatchObject({ path: 'a', additions: 1, deletions: 1 })
  } finally { await removeTempDir(root) }
}, 30_000)

it('pins the source and destination of an automation push without contacting a remote', async () => {
  const runPersonGit = vi.fn(async () => '')
  const service = new GitHubRepositoryService({ runPersonGit } as unknown as ConstructorParameters<typeof GitHubRepositoryService>[0])
  const sha = 'a'.repeat(40)
  const person = { reason: 'git-panel:automation-push' } as const
  await expect(service.pushReviewedAutomation('/w', 'main', sha, person)).rejects.toThrow()
  await expect(service.pushReviewedAutomation('/w', 'automation/test', 'HEAD', person)).rejects.toThrow()
  expect(runPersonGit).not.toHaveBeenCalled()
  await service.pushReviewedAutomation('/w', 'automation/test', sha, person)
  expect(runPersonGit).toHaveBeenCalledWith(['push', 'origin', sha + ':refs/heads/automation/test'], '/w', person)
})

it('caps the original by UTF-8 bytes and preserves complete code points', async () => {
  const max = 2 * 1024 * 1024
  const service = new GitService({ spawnGit: async () => ({
    stdout: 'a' + 'á'.repeat(max / 2), stderr: '', status: 0
  }) })
  const result = await service.getStagedFile('/repo', 'file')
  expect(result.truncated).toBe(true)
  expect(Buffer.byteLength(result.content)).toBe(max - 1)
  expect(result.content.endsWith('á')).toBe(true)
})
