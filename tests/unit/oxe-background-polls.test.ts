// OXE-516: the background polls (gh status, pull request status, credits, branch) never make a poll wait on a slow
// source, share one read between concurrent asks, keep readings for a TTL that fits the data, and back off when the
// source fails. Fake spawners and clocks; the branch test runs real git in a temporary repository (GIT_CEILING_DIRECTORIES
// stops git there, as the home folder may itself be a repository).
import { execFile, execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { removeTempDir } from '../helpers/removeTempDir'
import { plainGitArgs } from '../helpers/plain-git-args'
import { GhExec, type SpawnAsyncOptions, type SpawnResult } from '../../electron/main/services/github/gh-exec'
import { GitHubReviewService } from '../../electron/main/services/github/review.service'
import { AgentCreditsService, CREDITS_POLL_COLD_MS, CREDITS_POLL_GRACE_MS } from '../../electron/main/services/agentCredits'
import { CodexCreditsService } from '../../electron/main/services/agentCredits/codexCredits.service'
import { AntigravityCreditsService } from '../../electron/main/services/agentCredits/antigravityCredits.service'
import { GitService, type SpawnGitResult } from '../../electron/main/services/git.service'
import { emptyAgentCredits, type AgentCreditsSnapshot } from '../../shared/types/agentCredits'

const opened = vi.hoisted(() => [] as string[])
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, open: (async (...args: Parameters<typeof actual.open>) => { opened.push(String(args[0])); return actual.open(...args) }) as typeof actual.open }
})

const ceiling = process.env.GIT_CEILING_DIRECTORIES
const roots: string[] = []
afterEach(() => { vi.useRealTimers() })
afterAll(() => {
  for (const root of roots) removeTempDir(root)
  if (ceiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES
  else process.env.GIT_CEILING_DIRECTORIES = ceiling
})

const ok = (stdout = ''): SpawnResult => ({ stdout, stderr: '', status: 0 })
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
/** Lets every pending callback run (real timers only). */
const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 30))

/** A gh that answers like a signed-in CLI; `hold` makes the named subcommand wait until released. */
function fakeGh() {
  const calls: Array<{ args: string[]; options: SpawnAsyncOptions }> = []
  const held = new Map<string, Array<(result: SpawnResult) => void>>()
  let prView: () => SpawnResult = () => ok(JSON.stringify({ number: 7, title: 'Fix', state: 'OPEN', statusCheckRollup: [] }))
  const spawn = vi.fn(async (command: string, args: string[], options: SpawnAsyncOptions): Promise<SpawnResult> => {
    if (/git(\.exe)?$/i.test(command)) return ok('')
    calls.push({ args, options })
    const key = args.slice(0, 2).join(' ')
    if (held.has(key)) return new Promise(resolve => held.get(key)!.push(resolve))
    if (args[0] === '--version') return ok('gh version 2.0.0')
    if (args[0] === 'auth') return ok('Logged in')
    if (args[0] === 'api') return ok('octocat')
    if (args[0] === 'pr' && args[1] === 'view') return prView()
    return ok('')
  })
  return {
    spawn: plainGitArgs(spawn) as unknown as (command: string, args: string[], options: SpawnAsyncOptions) => Promise<SpawnResult>,
    count: (key: string) => calls.filter(call => call.args.slice(0, key.split(' ').length).join(' ') === key).length,
    optionsOf: (key: string) => calls.find(call => call.args.slice(0, key.split(' ').length).join(' ') === key)?.options,
    hold: (key: string) => { held.set(key, []) },
    release: (key: string, result: SpawnResult) => { const waiting = held.get(key) ?? []; held.delete(key); for (const done of waiting) done(result) },
    setPrView: (next: () => SpawnResult) => { prView = next }
  }
}

describe('OXE-516 · GitHub polls answer from what was read', () => {
  it('cli status is read once for every root and served stale while it refreshes', async () => {
    let clock = 1_700_000_000_000
    const gh = fakeGh()
    const exec = new GhExec({ spawnCommand: gh.spawn, now: () => clock })
    const [a, b] = await Promise.all([exec.detectCli('C:/repo-a'), exec.detectCli('C:/repo-b')])
    expect(a).toMatchObject({ available: true, authenticated: true, user: 'octocat' })
    expect(b).toEqual(a)
    await exec.detectCli('C:/repo-c')
    expect(gh.count('auth status')).toBe(1)
    // Every process of the probe has its own deadline.
    expect(gh.optionsOf('--version')?.timeout).toBe(10_000)
    expect(gh.optionsOf('auth status')?.timeout).toBe(15_000)
    expect(gh.optionsOf('api user')?.timeout).toBe(15_000)

    // Five minutes later: the last status answers at once while one new probe runs behind it.
    clock += 5 * 60_000 + 1
    gh.hold('auth status')
    const started = Date.now()
    expect(await exec.detectCli('C:/repo-a')).toEqual(a)
    expect(await exec.detectCli('C:/repo-b')).toEqual(a)
    expect(Date.now() - started).toBeLessThan(1_000)
    await flush()
    expect(gh.count('auth status')).toBe(2)
    gh.release('auth status', { stdout: '', stderr: 'You are not logged into any GitHub hosts', status: 1 })
    await flush()
    // A status that is not signed in is kept 30 s, and never answers stale: the next ask after that waits for gh.
    expect(await exec.detectCli('C:/repo-a')).toMatchObject({ authenticated: false })
    clock += 30_001
    const again = exec.detectCli('C:/repo-a')
    await flush()
    expect(gh.count('auth status')).toBe(3)
    expect(await again).toMatchObject({ authenticated: true })
  })

  it('pull request status is single-flight, cached and backs off after a timeout', async () => {
    let clock = 1_700_000_000_000
    const gh = fakeGh()
    const exec = new GhExec({ spawnCommand: gh.spawn, now: () => clock })
    const review = new GitHubReviewService(exec)
    const input = { workspaceId: 'ws-1', rootPath: 'C:/repo' }
    gh.hold('pr view')
    const asks = [review.getPullRequestStatus(input, 'poll'), review.getPullRequestStatus(input, 'poll'), review.getPullRequestStatus(input)]
    await flush()
    expect(gh.count('pr view')).toBe(1)
    expect(gh.optionsOf('pr view')?.timeout).toBe(20_000)
    gh.release('pr view', ok(JSON.stringify({ number: 7, title: 'Fix', state: 'OPEN', statusCheckRollup: [] })))
    for (const status of await Promise.all(asks)) expect(status).toMatchObject({ number: 7, state: 'OPEN' })

    // Within 20 s: memory, no process.
    clock += 19_000
    await review.getPullRequestStatus(input, 'poll')
    expect(gh.count('pr view')).toBe(1)

    // Older: the poll answers at once with the last reading; one read runs behind it.
    clock += 2_000
    gh.hold('pr view')
    expect(await review.getPullRequestStatus(input, 'poll')).toMatchObject({ number: 7 })
    await flush()
    expect(gh.count('pr view')).toBe(2)
    // That read times out: the last reading keeps answering, and gh is not asked again for 30 s.
    gh.release('pr view', { stdout: '', stderr: '', status: null, error: new Error('Comando excedeu 20000ms.') })
    await flush()
    clock += 1_000
    expect(await review.getPullRequestStatus(input, 'poll')).toMatchObject({ number: 7 })
    await flush()
    expect(gh.count('pr view')).toBe(2)
    clock += 30_000
    gh.setPrView(() => ok(JSON.stringify({ number: 7, title: 'Fix', state: 'MERGED', statusCheckRollup: [] })))
    await review.getPullRequestStatus(input, 'poll')
    await flush()
    expect(gh.count('pr view')).toBe(3)
    expect(await review.getPullRequestStatus(input, 'poll')).toMatchObject({ state: 'MERGED' })

    // An agent's ask never gets a reading older than 20 s.
    clock += 25_000
    const fresh = review.getPullRequestStatus(input)
    await flush()
    expect(gh.count('pr view')).toBe(4)
    await fresh

    // Auto-merge changes the pull request: its next ask reads gh again.
    await review.setPullRequestAutoMerge({ workspaceId: 'ws-1', rootPath: 'C:/repo', number: 7, enable: true })
    await review.getPullRequestStatus(input, 'poll')
    expect(gh.count('pr view')).toBe(5)

    // A root with nothing read yet, whose read failed: the failure answers until the backoff passes.
    const other = { workspaceId: 'ws-2', rootPath: 'C:/other' }
    gh.setPrView(() => ({ stdout: '', stderr: 'HTTP 502', status: 1 }))
    await expect(review.getPullRequestStatus(other, 'poll')).rejects.toThrow(/502/)
    await expect(review.getPullRequestStatus(other, 'poll')).rejects.toThrow(/502/)
    expect(gh.count('pr view')).toBe(6)
  })
})

describe('OXE-516 · credits polls never wait on the source', () => {
  it('a credits poll answers within a second while the source is slow', async () => {
    vi.useFakeTimers()
    const reading = (usedPct: number): AgentCreditsSnapshot => ({ ...emptyAgentCredits('claude'), available: true, installed: true, display: { kind: 'weekly', usedPct, resetsAtMs: null }, windows: [{ kind: 'weekly', usedPct, resetsAtMs: null }] })
    let used = 10
    const getCredits = vi.fn(() => new Promise<AgentCreditsSnapshot>(resolve => setTimeout(() => resolve(reading(used)), 5_000)))
    const service = new AgentCreditsService([{ provider: 'claude', getCredits }])

    // Nothing read yet: `pending` after CREDITS_POLL_COLD_MS, and the read goes on.
    let cold: AgentCreditsSnapshot | undefined
    void service.getCredits('claude', false, true).then(value => { cold = value })
    await vi.advanceTimersByTimeAsync(CREDITS_POLL_COLD_MS)
    expect(CREDITS_POLL_COLD_MS).toBeLessThan(1_000)
    expect(cold).toMatchObject({ provider: 'claude', available: false, pending: true })
    expect(getCredits).toHaveBeenCalledTimes(1)
    // Another poll meanwhile joins that read; none starts a second one.
    void service.getCredits('claude', false, true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getCredits).toHaveBeenCalledTimes(1)

    // With a reading in hand: a slow source answers with it after CREDITS_POLL_GRACE_MS.
    used = 20
    let warm: AgentCreditsSnapshot | undefined
    void service.getCredits('claude', false, true).then(value => { warm = value })
    await vi.advanceTimersByTimeAsync(CREDITS_POLL_GRACE_MS)
    expect(warm?.display?.usedPct).toBe(10)
    await vi.advanceTimersByTimeAsync(5_000)
    let next: AgentCreditsSnapshot | undefined
    void service.getCredits('claude', false, true).then(value => { next = value })
    await vi.advanceTimersByTimeAsync(CREDITS_POLL_GRACE_MS)
    expect(next?.display?.usedPct).toBe(20)

    // "Read now" and every non-poll caller still wait for the source.
    await vi.advanceTimersByTimeAsync(5_000)
    let forced: AgentCreditsSnapshot | undefined
    used = 30
    void service.getCredits('claude', true).then(value => { forced = value })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(forced).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(forced?.display?.usedPct).toBe(30)
  })

  it('codex credits read the rollouts asynchronously and reuse an unchanged file', async () => {
    const source = readFileSync(join(__dirname, '../../electron/main/services/agentCredits/codexCredits.service.ts'), 'utf8')
    expect(source).not.toMatch(/\b\w+Sync\(/)
    const root = mkdtempSync(join(tmpdir(), 'oxe-516-codex-'))
    roots.push(root)
    const now = Date.now()
    const day = join(root, '2026', '11', '28')
    mkdirSync(day, { recursive: true })
    const line = (used: number) => JSON.stringify({ payload: { type: 'token_count', rate_limits: { plan_type: 'plus', primary: { used_percent: used, window_minutes: 300, resets_in_seconds: 3_600 }, secondary: { used_percent: used + 1, window_minutes: 10_080, resets_in_seconds: 86_400 } } } }) + '\n'
    const older = join(day, 'rollout-older.jsonl')
    const newest = join(day, 'rollout-newest.jsonl')
    writeFileSync(older, line(40) + line(42))
    utimesSync(older, new Date(now - 60_000), new Date(now - 60_000))
    writeFileSync(newest, JSON.stringify({ payload: { type: 'message', text: 'no limits here' } }) + '\n')
    const codex = new CodexCreditsService(root)

    opened.length = 0
    const first = await codex.getCredits(true)
    // The newest rollout has no limits: the latest event of the next one answers.
    expect(first).toMatchObject({ available: true, display: { kind: 'weekly', usedPct: 43 } })
    expect(opened.sort()).toEqual([newest, older].sort())

    // Nothing changed: no file is opened again.
    opened.length = 0
    expect((await codex.getCredits(true)).display?.usedPct).toBe(43)
    expect(opened).toEqual([])

    // The newest rollout gets limits: only it is read again.
    appendFileSync(newest, line(70))
    utimesSync(newest, new Date(now + 1_000), new Date(now + 1_000))
    expect((await codex.getCredits(true)).display?.usedPct).toBe(71)
    expect(opened).toEqual([newest])
  })

  it('normalizes Codex profile labels and preserves a weekly-only allowance', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oxe-codex-prolite-'))
    roots.push(root)
    const day = join(root, '2026', '12', '11')
    mkdirSync(day, { recursive: true })
    writeFileSync(join(day, 'rollout-current.jsonl'), JSON.stringify({ payload: { type: 'token_count', rate_limits: {
      plan_type: 'prolite', primary: { used_percent: 0, window_minutes: 10_080, resets_in_seconds: 86_400 }, secondary: null
    } } }) + '\n')

    const snapshot = await new CodexCreditsService(root).getCredits(true)
    expect(snapshot).toMatchObject({ available: true, planLabel: 'Pro Lite', display: { kind: 'weekly', usedPct: 0 } })
    expect(snapshot.windows).toHaveLength(1)
  })

  it('an absent antigravity sign-in is not asked again for ten minutes', async () => {
    let now = Date.parse('2026-11-28T12:00:00Z')
    const readStored = vi.fn(async () => null)
    const credits = new AntigravityCreditsService({ readStored, renew: async () => undefined, cliVersion: async () => '1.5.7', fetch: vi.fn() as unknown as typeof fetch, now: () => now })
    expect(await credits.getCredits()).toMatchObject({ available: false, installed: false })
    now += 61_000
    await credits.getCredits()
    expect(readStored).toHaveBeenCalledTimes(1)
    await credits.getCredits(true)
    expect(readStored).toHaveBeenCalledTimes(2)
    now += 10 * 60_000
    await credits.getCredits()
    expect(readStored).toHaveBeenCalledTimes(3)
  })
})

describe('OXE-516 · git branch reads', () => {
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' })

  it('a detached HEAD is answered without a process while HEAD does not change', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'oxe-516-git-'))
    roots.push(parent)
    process.env.GIT_CEILING_DIRECTORIES = parent
    const root = join(parent, 'repo')
    mkdirSync(root)
    git(root, 'init', '-q', '-b', 'main')
    writeFileSync(join(root, 'a.txt'), 'one\n')
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'base')
    writeFileSync(join(root, 'a.txt'), 'two\n')
    git(root, 'commit', '-qam', 'second')
    git(root, 'checkout', '-q', '--detach')
    const calls: string[][] = []
    const spawnGit = (args: string[], cwd: string): Promise<SpawnGitResult> => {
      calls.push(args)
      return new Promise(resolve => execFile('git', args, { cwd, encoding: 'utf8' }, (error, stdout, stderr) => {
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), status: error ? (typeof error.code === 'number' ? error.code : 1) : 0 })
      }))
    }
    const service = new GitService({ spawnGit })
    const first = await service.getBranch(root)
    expect(first).toMatchObject({ branch: null, detached: true, error: null })
    const spawned = calls.length
    expect(spawned).toBeGreaterThan(0)
    expect(await service.getBranch(root)).toEqual(first)
    expect(await service.getBranch(root)).toEqual(first)
    expect(calls).toHaveLength(spawned)

    // HEAD moves to another commit: the answer follows.
    git(root, 'checkout', '-q', 'HEAD~1')
    const moved = await service.getBranch(root)
    expect(moved.detached).toBe(true)
    expect(moved.shortSha).not.toBe(first.shortSha)
    expect(git(root, 'rev-parse', 'HEAD').startsWith(moved.shortSha ?? '-')).toBe(true)
    // Back on a branch: the branch, from the HEAD file.
    git(root, 'checkout', '-q', 'main')
    expect(await service.getBranch(root)).toEqual({ branch: 'main', detached: false, shortSha: null, error: null })
  })
})
