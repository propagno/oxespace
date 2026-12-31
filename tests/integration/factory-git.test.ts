// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect } from 'vitest'
import { removeTempDir } from '../helpers/removeTempDir'
import { verifyCandidate } from '../../electron/main/services/factory/candidate'
import { githubDelivery, githubTarget } from '../../electron/main/services/factory/github'
import { factoryFixtures } from '../fixtures/factory'

test('real Git push survives a lost receipt without resending or moving main', { timeout: 60000 }, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'factory-push-')))
  const bare = join(dir, 'remote.git')
  const url = 'https://github.com/fixture/offline.git'
  const git = (...args: string[]) => execFileSync('git',
    ['-c', 'user.name=Factory', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
      '-c', 'core.hooksPath=' + join(dir, 'empty-hooks'), ...args], { cwd: dir, encoding: 'utf8',
      env: { ...process.env, GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_GLOBAL: join(dir, 'empty'), GIT_CONFIG_NOSYSTEM: '1' },
      stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  try {
    git('init', '--bare', '-b', 'main', bare)
    git('init', '-b', 'main')
    git('remote', 'add', 'origin', url)
    git('commit', '--allow-empty', '-m', 'base')
    git('push', bare, 'main')
    const baseSha = git('rev-parse', 'HEAD')
    git('commit', '--allow-empty', '-m', 'candidate')
    const candidateSha = git('rev-parse', 'HEAD')
    git('commit', '--allow-empty', '-m', 'unrelated')
    const run = { ...factoryFixtures.ciPending, delivery: undefined, baseSha, candidateSha }
    let sends = 0
    let confirmations = 0
    const transport = async (cwd: string, args: string[]) => {
      expect(cwd).toBe(dir)
      const output = git(...args.map(arg => arg === url ? bare : arg))
      if (args[0] === 'push') {
        sends++
        throw Error('RECEIPT_LOST')
      }
      return output
    }
    const target = await githubTarget(dir, run, transport)
    const send = () => githubDelivery(dir, run, target, 'push', transport, async args => {
      expect(args.slice(0, 2)).toEqual(['pr', 'list'])
      return '[]'
    }, async () => { confirmations++ })
    await expect(send()).rejects.toThrow('RECEIPT_LOST')
    await expect(send()).resolves.toMatchObject({ push: 'pushed', merge: 'pending', reasonCode: 'PR_REQUIRED' })
    expect([confirmations, sends]).toEqual([1, 1])
    expect(git('--git-dir', bare, 'rev-parse', target.head)).toBe(candidateSha)
    expect(git('--git-dir', bare, 'rev-parse', 'main')).toBe(baseSha)
  } finally { removeTempDir(dir) }
})

test('a checkout materialized before the approved commit cannot satisfy the code edge', { timeout: 30000 }, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'factory-test-')))
  const git = (cwd: string, args: string[]) => execFileSync('git',
    ['-c', 'user.name=Factory', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
      '-c', 'core.hooksPath=' + join(dir, 'empty-hooks'), ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  try {
    git(dir, ['init', '-b', 'main'])
    git(dir, ['commit', '--allow-empty', '-m', 'base'])
    const early = join(dir, 'early')
    const late = join(dir, 'late')
    const base = git(dir, ['rev-parse', 'HEAD'])
    git(dir, ['worktree', 'add', '--detach', early, base])
    writeFileSync(join(dir, 'orders'), 'offline')
    git(dir, ['add', 'orders'])
    git(dir, ['commit', '-m', 'author'])
    const author = git(dir, ['rev-parse', 'HEAD'])
    git(dir, ['worktree', 'add', '--detach', late, author])
    const read = async (cwd: string, args: string[]) => git(cwd, args)
    const wrongRoot = async (cwd: string, args: string[]) => args.includes('--show-toplevel') ? late : read(cwd, args)
    await expect(verifyCandidate(wrongRoot, early, base, [base])).rejects.toThrow('WRONG_ROOT')
    if (process.platform === 'win32') {
      const alias = late.replace(/^[A-Za-z]/, drive => drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase())
      await expect(verifyCandidate(read, alias, author, [base])).resolves.toBe(author)
    }
    await expect(verifyCandidate(read, early, base, [author])).rejects.toThrow('MISSING_PARENT')
    await expect(verifyCandidate(read, late, author, [base, author])).resolves.toBe(author)
    writeFileSync(join(late, 'orders'), 'dirty')
    await expect(verifyCandidate(read, late, author, [base])).rejects.toThrow('DIRTY_CHECKOUT')
  } finally { removeTempDir(dir) }
})
