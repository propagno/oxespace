// OXE-501: git reads of OxeCode with no fixed wait and fewer git processes (heavy-user probe, OXE-495). Behavioural
// tests over real git in a temporary repository; GIT_CEILING_DIRECTORIES stops git at the temporary folder, as the
// home folder may itself be a repository.
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { GitControlStatus } from '../../shared/types/git'
import { removeTempDir } from '../helpers/removeTempDir'
import { prepareGit } from '../../electron/main/utils/safe-git'
import { threadCollisions } from '../../electron/main/services/conversation/thread-collisions'
import { GitService, buildDiffSummaryFiles, buildDiffSummaryFilesFromRaw, countTextLines, type SpawnGitResult } from '../../electron/main/services/git.service'
import { changedCountFor, CHANGED_COUNT_FRESH_MS } from '../../electron/main/ipc/git.ipc'
import { GhExec } from '../../electron/main/services/github/gh-exec'
import { GitHubRepositoryService } from '../../electron/main/services/github/repository.service'

vi.mock('../../electron/main/utils/safe-git', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../electron/main/utils/safe-git')>()
  return { ...actual, prepareGit: vi.fn(actual.prepareGit) }
})

const ceiling = process.env.GIT_CEILING_DIRECTORIES
const roots: string[] = []
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.mocked(prepareGit).mockClear() })
afterAll(() => {
  for (const root of roots) removeTempDir(root)
  if (ceiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES
  else process.env.GIT_CEILING_DIRECTORIES = ceiling
})

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' })

function repo(): string {
  const parent = mkdtempSync(join(tmpdir(), 'oxe-501-'))
  roots.push(parent)
  process.env.GIT_CEILING_DIRECTORIES = parent
  const root = join(parent, 'repo')
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  return root
}

/** A real git spawner that counts each process the service starts (the injected form skips safe-git). */
function countingSpawner(): { calls: string[][]; spawnGit: (args: string[], cwd: string) => Promise<SpawnGitResult> } {
  const calls: string[][] = []
  const spawnGit = (args: string[], cwd: string): Promise<SpawnGitResult> => {
    calls.push(args)
    return new Promise(resolve => execFile('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), status: error ? (typeof error.code === 'number' ? error.code : 1) : 0 })
    }))
  }
  return { calls, spawnGit }
}

const status = (files: number, extra: Partial<GitControlStatus> = {}): GitControlStatus => ({ branch: 'main', ahead: 0, behind: 0, files: Array.from({ length: files }, (_, i) => ({ path: `f${i}.ts`, staged: false, unstaged: true, untracked: false, conflicted: false, status: '.M' })), checkedAt: Date.now(), ...extra })

describe('OXE-501 git.changedCount answers an explicit read with no fixed wait', () => {
  it('can disable concurrent count sharing without disabling the collision prefilter', async () => {
    vi.stubEnv('OXE_DISABLE_CHANGED_COUNT_DEDUP', '1')
    const spawnGit = vi.fn(async () => ({ status: 0, stdout: '? a\0', stderr: '' }))
    const count = changedCountFor(new GitService({ spawnGit }))
    expect(await Promise.all([count('/a'), count('/a')])).toEqual([1, 1])
    expect(spawnGit).toHaveBeenCalledTimes(2)
    const root = repo()
    const rows = ['a', 'b'].map(id => ({ thread_id: id, place_path: root, file: id }))
    const threads = rows.map(row => ({ id: row.thread_id, title: row.file }))
    const db = { prepare: () => ({ all: () => rows }) } as unknown as Parameters<typeof threadCollisions>[0]
    const spy = vi.spyOn(await import('../../electron/main/utils/safe-git'), 'execGit')
    try {
      expect(await threadCollisions(db, 'a', threads)).toEqual([])
      expect(spy).not.toHaveBeenCalled()
      vi.stubEnv('OXE_DISABLE_COLLISION_PREFILTER', '1')
      expect(await threadCollisions(db, 'a', threads)).toEqual([])
      expect(spy.mock.calls.map(call => call[1][0])).toEqual(['rev-parse', 'status'])
      writeFileSync(join(root, 'a'), 'dirty')
      rows[1].file = 'a'
      const reference = await threadCollisions(db, 'a', threads)
      expect(reference).toHaveLength(1)
      vi.stubEnv('OXE_DISABLE_COLLISION_PREFILTER', undefined)
      expect(await threadCollisions(db, 'a', threads)).toEqual(reference)
    } finally { spy.mockRestore() }
  })

  it('ignores late failures from an invalidated read even while its replacement is pending', async () => {
    let fail!: (error: Error) => void
    const spawnGit = vi.fn<() => Promise<SpawnGitResult>>()
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
      .mockResolvedValue({ status: 0, stdout: '? new\0', stderr: '' })
    const service = new GitService({ spawnGit })
    const count = changedCountFor(service)
    const old = count('/a')
    service.invalidateStatus('/a')
    fail(new Error('gone'))
    expect(await Promise.all([old, count('/a')])).toEqual([1, 1])
    expect(spawnGit).toHaveBeenCalledTimes(2)
  })

  it.runIf(process.env.OXE_BENCH_CHANGED_COUNT === '1')('benchmarks four simultaneous cold Git counts', async () => {
    const root = process.cwd()
    const samples = { independent: [] as number[], shared: [] as number[] }
    const order = ['independent', 'shared'] as const
    for (let round = -2; round < 90; round++) {
      for (const route of round % 2 ? [...order].reverse() : order) {
        const { calls, spawnGit } = countingSpawner()
        const service = new GitService({ spawnGit: (args, cwd) => spawnGit(['--no-optional-locks', ...args], cwd) })
        const count = changedCountFor({
          cachedStatus: () => null,
          getStatus: path => service.getStatus(path, route === 'shared')
        })
        const start = performance.now()
        const results = await Promise.all(Array.from({ length: 4 }, () => count(root)))
        if (round >= 0) samples[route].push(performance.now() - start)
        expect(results[0]).not.toBeNull()
        expect(new Set(results).size).toBe(1)
        expect(calls).toHaveLength(route === 'shared' ? 1 : 4)
      }
    }
    for (const route of order) {
      const series = [0, 30, 60].map(start => {
        const times = samples[route].slice(start, start + 30).sort((left, right) => left - right)
        return { p50: times[14], p95: times[28], max: times[29] }
      })
      const times = samples[route].sort((left, right) => left - right)
      console.log(route, { p50: times[44], p95: times[85], series })
    }
  }, 360_000)

  it('shares a cold read within a root and ignores a late answer after invalidation', async () => {
    const reads: Array<(result: SpawnGitResult) => void> = []
    const service = new GitService({ spawnGit: () => new Promise(resolve => reads.push(resolve)) })
    const count = changedCountFor(service)
    const old = Promise.all([count('/a'), count('/a'), count('/a')])
    const separate = count('/b')
    expect(reads).toHaveLength(2)
    service.invalidateStatus('/a')
    const current = count('/a')
    expect(reads).toHaveLength(3)
    reads[2]({ status: 0, stdout: '? fresh\0', stderr: '' })
    expect(await current).toBe(1)
    reads[0]({ status: 0, stdout: '', stderr: '' })
    reads[1]({ status: 0, stdout: '? a\0? b\0', stderr: '' })
    expect(await old).toEqual([1, 1, 1])
    expect(await separate).toBe(2)
    expect(service.cachedStatus('/a', 1_000)?.files[0].path).toBe('fresh')
  })

  it('retries after a rejected shared read and uses a newer panel read for a concurrent count', async () => {
    const spawnGit = vi.fn<() => Promise<SpawnGitResult>>()
      .mockRejectedValueOnce(new Error('gone'))
      .mockResolvedValue({ status: 0, stdout: '? restored\0', stderr: '' })
    const service = new GitService({ spawnGit })
    const count = changedCountFor(service)
    expect(await Promise.all([count('/a'), count('/a')])).toEqual([null, null])
    const panel = service.getStatus('/a')
    expect(await count('/a')).toBe(1)
    expect((await panel).files[0].path).toBe('restored')
    expect(spawnGit).toHaveBeenCalledTimes(2)
  })

  it('answers an explicit count from a recent status without waiting for the debounce', async () => {
    vi.useFakeTimers()
    const getStatus = vi.fn(async () => status(4))
    const cachedStatus = vi.fn(() => status(3))
    const count = changedCountFor({ getStatus, cachedStatus })
    // No timer is advanced: each answer comes from the kept status.
    expect(await Promise.all([count('/repo'), count('/repo'), count('/repo'), count('/repo'), count('/repo')])).toEqual([3, 3, 3, 3, 3])
    expect(cachedStatus).toHaveBeenCalledWith('/repo', CHANGED_COUNT_FRESH_MS)
    expect(getStatus).not.toHaveBeenCalled()
    // The burst is refreshed behind, once, by the debounced counter (OXE-185).
    await vi.advanceTimersByTimeAsync(600)
    expect(getStatus).toHaveBeenCalledTimes(1)
  })

  it('reads git directly when nothing recent is kept, and a failed read is null', async () => {
    vi.useFakeTimers()
    const getStatus = vi.fn(async () => status(2))
    const count = changedCountFor({ getStatus, cachedStatus: () => null })
    expect(await count('/repo')).toBe(2)
    expect(getStatus).toHaveBeenCalledTimes(1)
    const failing = changedCountFor({ getStatus: async () => status(0, { error: 'not a git repository' }), cachedStatus: () => null })
    expect(await failing('/plain')).toBeNull()
    const throwing = changedCountFor({ getStatus: async () => { throw new Error('gone') }, cachedStatus: () => null })
    expect(await throwing('/plain')).toBeNull()
  })

  it('keeps the last good status of a real repository for the count, and drops it when a read fails', async () => {
    const root = repo()
    writeFileSync(join(root, 'a.txt'), 'one\n')
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'base')
    writeFileSync(join(root, 'a.txt'), 'two\n')
    writeFileSync(join(root, 'b.txt'), 'new\n')
    const { calls, spawnGit } = countingSpawner()
    const service = new GitService({ spawnGit })
    expect(service.cachedStatus(root, CHANGED_COUNT_FRESH_MS)).toBeNull()
    expect((await service.getStatus(root)).files.map(file => file.path).sort()).toEqual(['a.txt', 'b.txt'])
    const before = calls.length
    expect(await changedCountFor(service)(root)).toBe(2)
    expect(calls.length).toBe(before)
    expect(service.cachedStatus(root, -1)).toBeNull()
    const broken = new GitService({ spawnGit: async () => ({ stdout: '', stderr: 'fatal', status: 128 }) })
    await broken.getStatus(root)
    expect(broken.cachedStatus(root, CHANGED_COUNT_FRESH_MS)).toBeNull()
  })
})

describe('OXE-501 git reads start fewer processes', () => {
  it('summary from one raw+numstat process matches name-status and numstat', async () => {
    const root = repo()
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src', 'a.ts'), 'one\ntwo\nthree\n')
    writeFileSync(join(root, 'old name.txt'), 'rename me\nkeep\nthese\nlines\n')
    writeFileSync(join(root, 'gone.txt'), 'bye\n')
    writeFileSync(join(root, 'blob.bin'), Buffer.from([0, 1, 2, 3]))
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'base')
    writeFileSync(join(root, 'src', 'a.ts'), 'one\nTWO\nthree\nfour\n')
    git(root, 'mv', 'old name.txt', 'nové jméno.txt')
    execFileSync('git', ['rm', '-q', 'gone.txt'], { cwd: root })
    writeFileSync(join(root, 'blob.bin'), Buffer.from([0, 9, 9, 3]))
    writeFileSync(join(root, 'fresh.ts'), 'a\nb')
    const { calls, spawnGit } = countingSpawner()
    const service = new GitService({ spawnGit })
    const summary = await service.getDiffSummary(root, 'main', true)
    expect(summary.error).toBeUndefined()
    const head = git(root, 'rev-parse', 'HEAD').trim()
    const common = ['-c', 'core.quotePath=false', 'diff', '-M', '-z']
    const tracked = buildDiffSummaryFiles(git(root, ...common, '--name-status', head, '--'), git(root, ...common, '--numstat', head, '--'))
    expect(summary.files.slice(0, tracked.length)).toEqual(tracked)
    expect(summary.files.slice(tracked.length)).toEqual([{ path: 'fresh.ts', status: 'A', additions: 2, deletions: 0, binary: false }])
    expect(tracked.map(file => file.status).sort()).toEqual(['D', 'M', 'M', 'R'])
    expect(summary.files.find(file => file.status === 'R')).toMatchObject({ path: 'nové jméno.txt', oldPath: 'old name.txt' })
    expect(summary.files.find(file => file.path === 'blob.bin')).toMatchObject({ binary: true })
    // merge-base, ls-files and the one diff, in one round.
    expect(calls.filter(args => args.includes('diff'))).toHaveLength(1)
    expect(calls.map(args => args.find(arg => ['merge-base', 'ls-files', 'diff'].includes(arg)))).toEqual(['merge-base', 'ls-files', 'diff'])
    // A new file that grows is counted again; one that did not move keeps its count.
    expect((await service.getDiffSummary(root, 'main', true)).files.find(file => file.path === 'fresh.ts')).toMatchObject({ additions: 2 })
    writeFileSync(join(root, 'fresh.ts'), ['a', 'b', 'c', 'd', ''].join('\n'))
    expect((await service.getDiffSummary(root, 'main', true)).files.find(file => file.path === 'fresh.ts')).toMatchObject({ additions: 4 })
    // Never label the local work tree as a comparison against an unresolved base.
    expect(await service.getDiffSummary(root, 'no-such-base', true)).toMatchObject({
      files: [], error: expect.stringContaining('no-such-base'), messageCode: { code: 'git.base.unresolved' }
    })
    expect(await service.getFileOriginal(root, 'no-such-base', 'a.txt')).toMatchObject({ missing: true })
  })

  it('reads the combined raw and numstat records, renames and binaries included', () => {
    const raw = [
      ':100644 100644 aaa bbb M', 'src/a.ts',
      ':100644 100644 ccc ddd R087', 'old.txt', 'new.txt',
      ':100644 000000 eee 000 D', 'gone.txt',
      '2\t1\tsrc/a.ts', '1\t0\t', 'old.txt', 'new.txt', '-\t-\tgone.txt', ''
    ].join('\0')
    expect(buildDiffSummaryFilesFromRaw(raw)).toEqual([
      { path: 'src/a.ts', oldPath: undefined, status: 'M', additions: 2, deletions: 1, binary: false },
      { path: 'new.txt', oldPath: 'old.txt', status: 'R', additions: 1, deletions: 0, binary: false },
      { path: 'gone.txt', oldPath: undefined, status: 'D', additions: 0, deletions: 0, binary: true }
    ])
    expect(buildDiffSummaryFilesFromRaw('')).toEqual([])
    expect(countTextLines(Buffer.from('a\nb\nc'))).toBe(3)
    expect(countTextLines(Buffer.from('a\n'))).toBe(1)
    expect(countTextLines(Buffer.alloc(0))).toBe(0)
  })

  it('getBranch reads HEAD without a process once the git dir is known', async () => {
    const root = repo()
    writeFileSync(join(root, 'a.txt'), 'one\n')
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'base')
    const { calls, spawnGit } = countingSpawner()
    const service = new GitService({ spawnGit })
    expect(await service.getBranch(root)).toEqual({ branch: 'main', detached: false, shortSha: null, error: null })
    expect(calls).toHaveLength(1)
    expect(await service.getBranch(root)).toEqual({ branch: 'main', detached: false, shortSha: null, error: null })
    expect(calls).toHaveLength(1)
    git(root, 'checkout', '-q', '-b', 'feature/next')
    expect((await service.getBranch(root)).branch).toBe('feature/next')
    expect(calls).toHaveLength(1)
    git(root, 'checkout', '-q', '--detach')
    const detached = await service.getBranch(root)
    expect(detached).toMatchObject({ branch: null, detached: true, error: null })
    expect(git(root, 'rev-parse', 'HEAD').startsWith(detached.shortSha ?? '-')).toBe(true)
    const outside = mkdtempSync(join(tmpdir(), 'oxe-501-plain-'))
    roots.push(outside)
    process.env.GIT_CEILING_DIRECTORIES = dirname(outside)
    expect((await new GitService().getBranch(outside)).branch).toBeNull()
  })

  it('every read runs without optional locks', async () => {
    const root = repo()
    writeFileSync(join(root, 'a.txt'), 'one\n')
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'base')
    writeFileSync(join(root, 'a.txt'), 'two\n')
    writeFileSync(join(root, 'b.txt'), 'new\n')
    vi.mocked(prepareGit).mockClear()
    const service = new GitService()
    await service.getStatus(root)
    await service.getDiffSummary(root, 'main', true)
    await service.buildDiff(root, 'HEAD', true)
    await service.getFileOriginal(root, 'main', 'a.txt')
    const calls = vi.mocked(prepareGit).mock.calls.filter(([cwd]) => cwd === root).map(([, args]) => [...args])
    expect(calls.length).toBeGreaterThan(4)
    for (const args of calls) expect(args[0], args.join(' ')).toBe('--no-optional-locks')
    expect(existsSync(join(root, '.git', 'index.lock'))).toBe(false)
  })

  it('resolveWorktreeBase keeps its order in one round', async () => {
    const root = repo()
    writeFileSync(join(root, 'a.txt'), 'one\n')
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'base')
    const gh = new GhExec({})
    const events: string[] = []
    const tryGit = gh.tryGit.bind(gh)
    vi.spyOn(gh, 'tryGit').mockImplementation(async (args: string[], cwd: string) => {
      events.push(`start ${args[0]}`)
      try { return await tryGit(args, cwd) } finally { events.push(`end ${args[0]}`) }
    })
    const service = new GitHubRepositoryService(gh)
    const input = { workspaceId: 'w', rootPath: root }
    expect(await service.resolveWorktreeBase(input)).toEqual({ baseRef: 'main', remoteName: null, isRemote: false })
    expect(events.slice(0, 2).every(event => event.startsWith('start'))).toBe(true)
    expect(events).toHaveLength(4)
    git(root, 'branch', '-m', 'main', 'master')
    expect(await service.resolveWorktreeBase(input)).toEqual({ baseRef: 'master', remoteName: null, isRemote: false })
    git(root, 'branch', '-m', 'master', 'trunk')
    expect(await service.resolveWorktreeBase(input)).toEqual({ baseRef: 'HEAD', remoteName: null, isRemote: false })
    git(root, 'remote', 'add', 'upstream', 'https://example.invalid/upstream.git')
    git(root, 'update-ref', 'refs/remotes/upstream/develop', 'HEAD')
    expect(await service.resolveWorktreeBase(input)).toEqual({ baseRef: 'upstream/develop', remoteName: 'upstream', isRemote: true })
    git(root, 'remote', 'add', 'origin', 'https://example.invalid/origin.git')
    git(root, 'update-ref', 'refs/remotes/origin/master', 'HEAD')
    git(root, 'update-ref', 'refs/remotes/origin/release', 'HEAD')
    expect(await service.resolveWorktreeBase(input)).toEqual({ baseRef: 'origin/master', remoteName: 'origin', isRemote: true })
    git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/release')
    expect(await service.resolveWorktreeBase(input)).toEqual({ baseRef: 'origin/release', remoteName: 'origin', isRemote: true })
  })
})
