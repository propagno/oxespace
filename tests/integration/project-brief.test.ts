import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseBranchStatus, threadGitBaseline, threadGitStatus } from '../../electron/main/services/conversation/thread-git-status'
import { briefBlock, MAX_BRIEF_BYTES, projectBrief } from '../../electron/main/services/conversation/project-brief'
import { parseOxeYaml } from '../../electron/main/services/repo-config/parser'
import { removeTempDir } from '../helpers/removeTempDir'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) removeTempDir(root) })

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'oxe-brief-')); roots.push(root)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
  git('init', '-b', 'main'); git('config', 'user.email', 't@oxespace.local'); git('config', 'user.name', 'T')
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', scripts: { test: 'vitest run', build: 'vite build', postinstall: 'x' } }))
  writeFileSync(join(root, 'tsconfig.json'), '{}')
  writeFileSync(join(root, 'CLAUDE.md'), 'rules')
  git('add', '.'); git('commit', '-m', 'init')
  writeFileSync(join(root, 'dirty.txt'), 'x')
  return root
}

it('preserves checkpoint paths and HEAD for staged renames, edits and detached checkouts', { timeout: 30_000 }, async () => {
  const root = repo()
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  git('checkout', '--detach', '-q')
  git('mv', 'CLAUDE.md', '  ação.md')
  writeFileSync(join(root, 'tsconfig.json'), '{"files":[]}')
  const result = await threadGitBaseline(root)
  expect(result.statusOutput).toEqual(await threadGitStatus(root))
  expect(result.baseCommit).toBe(git('rev-parse', 'HEAD').trim())
  expect(await projectBrief(root, 'codex')).toContain('Branch: HEAD · 3 uncommitted changes')
})

it('shares only an equivalent status from this checkout and turn', { timeout: 30_000 }, async () => {
  const root = repo()
  const nested = join(root, 'chat')
  mkdirSync(nested)
  const clean = threadGitBaseline(nested)
  expect((await clean).summary).toEqual({ root: nested, branch: 'main', changes: 0 })
  expect(await projectBrief(nested, 'codex', clean)).toEqual(await projectBrief(nested, 'codex'))
  expect(await projectBrief(root, 'codex', clean)).toContain('1 uncommitted change')

  writeFileSync(join(nested, 'a.txt'), 'a')
  writeFileSync(join(nested, 'b.txt'), 'b')
  const dirty = threadGitBaseline(root)
  expect((await dirty).summary).toBeUndefined()
  expect((await dirty).statusOutput).toContain('chat/b.txt')
  expect(await projectBrief(root, 'codex', dirty)).toContain('2 uncommitted changes')
  const next = threadGitBaseline(nested)
  expect((await next).summary).toBeUndefined()
  expect(await projectBrief(nested, 'codex', next)).toEqual(await projectBrief(nested, 'codex'))
})

it('handles unborn branches, conflicts and truncated output', () => {
  const header = '# branch.oid (initial)\0# branch.head main\0'
  expect(parseBranchStatus(header)).toEqual({ baseCommit: '', branch: '', changes: 0, statusOutput: '' })
  expect(parseBranchStatus(header + 'u UU N... 100644 100644 100644 100644 a b c name\nx\0')?.statusOutput).toBe('UU name\nx\0')
  expect(parseBranchStatus(header + '? cut')).toBeUndefined()
  expect(parseBranchStatus(header + '2 R. N... 100644 100644 100644 a b R100 renamed\0')).toBeUndefined()
})

describe('projectBrief', () => {
  it('summarises branch, stack, scripts and instruction files, and names no removed code tool', { timeout: 20_000 }, async () => {
    const root = repo()
    const brief = await projectBrief(root, 'claude')
    expect(brief).toContain('Branch: main · 1 uncommitted change')
    expect(brief).toContain('Stack: Node.js, TypeScript')
    expect(brief).toContain('npm run test: vitest run')
    expect(brief).not.toContain('postinstall')
    expect(brief).toContain('Instruction files you already loaded: CLAUDE.md')
    expect(brief).not.toContain('oxespace_code_')
    expect(Buffer.byteLength(brief)).toBeLessThanOrEqual(MAX_BRIEF_BYTES)
    expect(briefBlock(brief)).toMatch(/^\n\n<oxespace-project-brief>\n[\s\S]*\n<\/oxespace-project-brief>$/)
  })

  it('is off when oxe.yaml says so, and empty for a missing directory', { timeout: 20_000 }, async () => {
    const root = repo()
    writeFileSync(join(root, 'oxe.yaml'), 'thread:\n  brief: false\n')
    expect(await projectBrief(root, 'codex')).toBe('')
    expect(await projectBrief(join(root, 'missing'), 'codex')).toBe('')
    expect(briefBlock('')).toBe('')
  })
})

describe('oxe.yaml thread settings', () => {
  it('reads thread.brief as a boolean and ignores anything else', () => {
    expect(parseOxeYaml('thread:\n  brief: false\n')?.thread).toEqual({ brief: false })
    expect(parseOxeYaml('thread:\n  brief: "no"\n')).toBeNull()
  })

  it('reads thread.tools as a list of group names', () => {
    expect(parseOxeYaml('thread:\n  tools: [orchestration, data, data, 3]\n')?.thread).toEqual({ tools: ['orchestration', 'data'] })
    expect(parseOxeYaml('thread:\n  brief: false\n  tools: [docs]\n')?.thread).toEqual({ brief: false, tools: ['docs'] })
    expect(parseOxeYaml('thread:\n  tools: docs\n')).toBeNull()
  })
})
