/**
 * Everything the GitHub collaborators need to reach git and gh, plus the caches
 * that make that affordable.
 *
 * This is deliberately ONE instance shared by all four collaborators. detectCli
 * costs three gh spawns and getRepositorySummary is a network round trip; the
 * 30s/60s TTLs are what keep switching tabs in the GitHub panel from re-running
 * them. Giving each collaborator its own kernel would compile, pass every test,
 * and quietly multiply that cost by four.
 */
import { spawn, type SpawnOptions } from 'node:child_process'
import { existsSync } from 'node:fs'
import type {
  GitHubCliStatus,
  GitHubRepositorySummary
} from '../../../../shared/types/github'
import {
  emptyRepositorySummary,
  getGhCandidates,
  isCommandScript,
  nullableString,
  parseGitHubRemote,
  readLogin,
  readName,
  sanitizeError
} from './parsers'
import { ghEnv, layeredEnv, neutralizeRepositoryCommands, prepareGit, readCommandKeys, verifyAfter, type ConfigReader, type PreparedGit } from '../../utils/safe-git'
import { shellSafeInvocation } from '../../utils/windows-command-line'
import { PersonGitRefused, preparePersonGit, refusedKeys, type PersonGit } from '../../utils/safe-git-person'
import { BackgroundRead, type BackgroundReadMode } from '../../utils/background-read'

export interface SpawnResult {
  stdout: string
  stderr: string
  status: number | null
  error?: Error
}

export type SpawnAsyncFn = (command: string, args: string[], options: SpawnAsyncOptions) => Promise<SpawnResult>

export interface SpawnAsyncOptions {
  cwd: string
  input?: string
  shell?: boolean
  timeout?: number
  windowsHide?: boolean
  env?: NodeJS.ProcessEnv
  /** Characters kept per stream; the rest is dropped as it arrives, so a large output never grows memory past it. */
  maxOutputBytes?: number
}

/** P9's cap on gh's output for the pull request provider: a large PR diff or log stays bounded (CR-F4-5b). */
export const GH_OUTPUT_CAP = 8 * 1024 * 1024

interface CheckpointRow {
  id: string
  workspace_id: string
  name: string
  description: string | null
  branch: string | null
  base_commit: string | null
  patch: string
  untracked_files: string
  created_at: number
}

interface ConnectedRepositoryRow {
  id: string
  workspace_id: string
  full_name: string
  url: string | null
  created_at: number
}

const DEFAULT_CLI_STATUS: GitHubCliStatus = {
  available: false,
  authenticated: false,
  user: null,
  host: null,
  message: 'GitHub CLI not found. Install it from https://cli.github.com/ and run gh auth login.',
  messageCode: { code: 'github.cli.missing', params: {} },
  path: null
}

export function defaultSpawnAsync(command: string, args: string[], options: SpawnAsyncOptions): Promise<SpawnResult> {
  return new Promise((resolve) => {
    const spawnOpts: SpawnOptions = {
      cwd: options.cwd,
      shell: options.shell ?? false,
      windowsHide: options.windowsHide ?? true,
      // GhExec hands over the whole environment (safe-git's or gh's), never main's own.
      env: options.env ?? process.env
    }
    const child = spawn(command, args, spawnOpts)
    let stdout = ''
    let stderr = ''
    let settled = false
    let timer: NodeJS.Timeout | undefined

    const finish = (status: number | null, error?: Error): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve({ stdout, stderr, status, error })
    }

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    const cap = options.maxOutputBytes && options.maxOutputBytes > 0 ? options.maxOutputBytes : Infinity
    const keep = (kept: string, chunk: string): string => kept.length >= cap ? kept : kept + chunk.slice(0, cap - kept.length)
    child.stdout?.on('data', (chunk: string) => { stdout = keep(stdout, chunk) })
    child.stderr?.on('data', (chunk: string) => { stderr = keep(stderr, chunk) })
    child.on('error', (err) => finish(null, err))
    child.on('close', (code) => finish(code))

    if (options.timeout && options.timeout > 0) {
      timer = setTimeout(() => {
        try { child.kill() } catch { /* already exited */ }
        finish(null, new Error(`Comando excedeu ${options.timeout}ms.`))
      }, options.timeout)
    }

    if (options.input !== undefined && child.stdin) {
      child.stdin.end(options.input)
    } else {
      child.stdin?.end()
    }
  })
}

export class GhExec {
  private readonly spawnCommand: SpawnAsyncFn
  readonly now: () => number

  // detectCli runs gh --version + gh auth status + gh api user (3 spawns, one of them over the network). OXE-516: the
  // answer is the CLI's, not a folder's, so one reading serves every workspace; signed in it is kept 5 minutes and,
  // once older, answers at once while one new read runs (a poll never waits on gh); a status that is not signed in is
  // kept 30 s and never served stale, so a `gh auth login` shows on the next check. Concurrent asks share one read.
  private readonly cli = new BackgroundRead<GitHubCliStatus>({
    freshMs: status => status.available && status.authenticated ? GhExec.CLI_SIGNED_IN_TTL : GhExec.CLI_TTL,
    staleMs: 30 * 60_000,
    serveStale: status => status.available && status.authenticated,
    backoffMs: 30_000,
    maxBackoffMs: 5 * 60_000,
    now: () => this.now()
  })

  // getRepositorySummary runs gh repo view (network call, 1-3s).
  // Cache with a 60s TTL — repo name/URL never changes mid-session.
  private readonly repoCache = new Map<string, { summary: GitHubRepositorySummary; expiresAt: number }>()
  private readonly repoInFlight = new Map<string, Promise<GitHubRepositorySummary>>()

  private static readonly CLI_TTL = 30_000
  private static readonly CLI_SIGNED_IN_TTL = 5 * 60_000
  private static readonly REPO_TTL = 60_000
  /** OXE-516: every gh process of the status probe ends by this; the probe never holds a poll for a minute. */
  private static readonly PROBE_TIMEOUT = 15_000

  constructor(options: { spawnCommand?: SpawnAsyncFn; now?: () => number } = {}) {
    this.spawnCommand = options.spawnCommand ?? defaultSpawnAsync
    this.now = options.now ?? Date.now
  }

  invalidateCaches(cwd: string): void {
    this.repoCache.delete(cwd)
  }

  detectCli(cwd: string, mode: BackgroundReadMode = 'poll'): Promise<GitHubCliStatus> {
    return this.cli.get('cli', () => this.detectCliUncached(cwd), mode)
  }

  async detectCliUncached(cwd: string): Promise<GitHubCliStatus> {
    const gh = await this.resolveGhExecutable(cwd)
    if (!gh) return DEFAULT_CLI_STATUS

    // gh --version is implicit in resolveGhExecutable; check auth + user in parallel
    const [auth, user] = await Promise.all([
      this.spawn(gh, ['auth', 'status'], cwd, undefined, GhExec.PROBE_TIMEOUT),
      this.spawn(gh, ['api', 'user', '--jq', '.login'], cwd, undefined, GhExec.PROBE_TIMEOUT)
    ])
    if (auth.status !== 0) {
      return {
        available: true,
        authenticated: false,
        user: null,
        host: null,
        message: sanitizeError(auth.stderr || auth.stdout || 'Execute gh auth login para autenticar.'),
        path: gh
      }
    }

    return {
      available: true,
      authenticated: true,
      user: user.status === 0 ? user.stdout.trim() || null : null,
      host: 'github.com',
      message: null,
      path: gh
    }
  }

  getRepositorySummary(cwd: string): Promise<GitHubRepositorySummary> {
    const ts = this.now()
    const cached = this.repoCache.get(cwd)
    if (cached && ts < cached.expiresAt) return Promise.resolve(cached.summary)

    const inFlight = this.repoInFlight.get(cwd)
    if (inFlight) return inFlight

    const promise = this.getRepositorySummaryUncached(cwd).then((summary) => {
      this.repoCache.set(cwd, { summary, expiresAt: this.now() + GhExec.REPO_TTL })
      this.repoInFlight.delete(cwd)
      return summary
    }, (err) => {
      this.repoInFlight.delete(cwd)
      throw err
    })
    this.repoInFlight.set(cwd, promise)
    return promise
  }

  async getRepositorySummaryUncached(cwd: string): Promise<GitHubRepositorySummary> {
    const remoteList = await this.tryGit(['remote'], cwd)
    const remoteName = remoteList.split('\n').find(Boolean) ?? null
    const remoteUrl = remoteName ? (await this.tryGit(['remote', 'get-url', remoteName], cwd)).trim() || null : null
    const parsed = remoteUrl ? parseGitHubRemote(remoteUrl) : null
    const fallback = {
      ...emptyRepositorySummary(),
      owner: parsed?.owner ?? null,
      name: parsed?.name ?? null,
      fullName: parsed ? `${parsed.owner}/${parsed.name}` : null,
      url: parsed ? `https://github.com/${parsed.owner}/${parsed.name}` : null,
      remoteName,
      remoteUrl,
      detected: parsed !== null
    }

    if (!parsed) return fallback

    try {
      const raw = await this.runGh(['repo', 'view', fallback.fullName!, '--json', 'name,owner,url,isPrivate,defaultBranchRef'], cwd)
      const repo = JSON.parse(raw) as Record<string, unknown>
      return {
        owner: readLogin(repo.owner) ?? parsed.owner,
        name: nullableString(repo.name) ?? parsed.name,
        fullName: `${readLogin(repo.owner) ?? parsed.owner}/${nullableString(repo.name) ?? parsed.name}`,
        url: nullableString(repo.url) ?? fallback.url,
        isPrivate: typeof repo.isPrivate === 'boolean' ? repo.isPrivate : null,
        defaultBranch: readName(repo.defaultBranchRef),
        remoteName,
        remoteUrl,
        detected: true
      }
    } catch {
      return fallback
    }
  }

  async isGitRepository(cwd: string): Promise<boolean> {
    return (await this.tryGit(['rev-parse', '--is-inside-work-tree'], cwd)).trim() === 'true'
  }

  async hasWorkingTreeChanges(cwd: string): Promise<boolean> {
    return (await this.tryGit(['status', '--porcelain=v1'], cwd)).trim().length > 0
  }

  async tryGit(args: string[], cwd: string): Promise<string> {
    const result = await this.git(args, cwd, undefined, 12_000)
    return result.status === 0 ? result.stdout ?? '' : ''
  }

  async runGit(args: string[], cwd: string, input?: string): Promise<string> {
    return this.checked(await this.git(args, cwd, input, 30_000))
  }

  /** Git the person started that may reach the network (fetch, pull, push, a checkout); see utils/safe-git-person.ts. Throws like runGit. */
  async runPersonGit(args: string[], cwd: string, person: PersonGit, timeout = 120_000): Promise<string> {
    let prepared: PreparedGit
    try { prepared = await preparePersonGit(cwd, args, person, { readConfig: this.configReader }) }
    catch (error) {
      // The refusal keeps its two lines: the sentence and its C3 code.
      if (error instanceof PersonGitRefused) throw error
      throw new Error(sanitizeError(error instanceof Error ? error.message : String(error)), { cause: error })
    }
    const result = await this.spawnPrepared(prepared, cwd, undefined, timeout)
    await verifyAfter(prepared, cwd, this.configReader)
    return this.checked(result)
  }

  /** Local git through utils/safe-git.ts: no transport, no hooks, nothing the repository's config names. */
  async git(args: string[], cwd: string, input?: string, timeout = 15_000): Promise<SpawnResult> {
    let prepared: PreparedGit
    try { prepared = await prepareGit(cwd, args, { readConfig: this.configReader }) }
    catch (error) { return { stdout: '', stderr: error instanceof Error ? error.message : String(error), status: null, error: error instanceof Error ? error : new Error(String(error)) } }
    const result = await this.spawnPrepared(prepared, cwd, input, timeout)
    await verifyAfter(prepared, cwd, this.configReader)
    return result
  }

  private checked(result: SpawnResult): string {
    if (result.status !== 0 || result.error) throw new Error(sanitizeError(result.stderr || result.stdout || result.error?.message || 'Could not run git.'))
    return result.stdout ?? ''
  }

  private spawnPrepared(prepared: PreparedGit, cwd: string, input: string | undefined, timeout: number): Promise<SpawnResult> {
    return this.spawnCommand(prepared.command, prepared.args, { cwd, input, shell: false, timeout, windowsHide: true, env: prepared.env })
  }

  /** The config read safe-git does first, through the same spawner, so a test's fake sees it too. */
  private readonly configReader: ConfigReader = async (command, args, cwd, env) => {
    const result = await this.spawnCommand(command, args, { cwd, shell: false, timeout: 10_000, windowsHide: true, env })
    return { code: result.error ? null : result.status, stdout: result.stdout ?? '' }
  }

  /**
   * gh runs git itself (`gh pr create` runs `git status`), so first the repository's config is read: a key that would
   * refuse a person's network git refuses gh too, and the drivers it set are emptied for gh's git through
   * `GIT_CONFIG_*` (SECURITY #387 M2).
   */
  async runGh(args: string[], cwd: string, timeout = 60_000): Promise<string> {
    const status = await this.detectCli(cwd)
    if (!status.available || !status.authenticated) throw new Error(status.message ?? 'GitHub CLI unavailable.')
    const base = ghEnv()
    const entries = await readCommandKeys(cwd, base, 'git', undefined, this.configReader)
    const refused = refusedKeys(entries)
    if (refused.length) throw new PersonGitRefused(refused, 'github-panel:gh')
    const command = status.path ?? 'gh'
    // A gh.cmd/gh.bat runs through cmd.exe as one quoted command line, like the other CLIs (OXE-544).
    const run = shellSafeInvocation(command, args, isCommandScript(command))
    const result = await this.spawnCommand(run.file, run.args, {
      cwd, shell: run.shell, timeout, windowsHide: true, env: ghEnv(process.env, neutralizeRepositoryCommands(entries, cwd))
    })
    if (result.status !== 0 || result.error) throw new Error(sanitizeError(result.stderr || result.stdout || result.error?.message || 'Could not run gh.'))
    return result.stdout ?? ''
  }

  /**
   * gh for the pull request provider (A60): runGh's rules (the repository's config read first, a key a person's network
   * git would refuse refuses gh too, its commands neutralized for gh's git), but the exit status is returned, never
   * thrown, so the provider tells "signed out" and "no pull request" apart; a gh that is not installed is `missing`.
   * Each stream keeps at most GH_OUTPUT_CAP characters, as P9 did.
   */
  async ghCommand(args: string[], cwd: string, timeout = 60_000): Promise<{ status: number | null; stdout: string; stderr: string; missing?: boolean }> {
    const entries = await readCommandKeys(cwd, ghEnv(), 'git', undefined, this.configReader)
    const refused = refusedKeys(entries)
    if (refused.length) throw new PersonGitRefused(refused, 'github-panel:gh')
    const result = await this.spawnCommand('gh', args, { cwd, shell: false, timeout, windowsHide: true, maxOutputBytes: GH_OUTPUT_CAP, env: ghEnv(process.env, neutralizeRepositoryCommands(entries, cwd)) })
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return { status: null, stdout: '', stderr: '', missing: true }
    return { status: result.status, stdout: result.stdout, stderr: result.stderr || result.error?.message || '' }
  }

  /**
   * gh and its helpers (where.exe), with safe-git's gh environment; `env` may not set `GIT_*`. Git goes through git()
   * or runPersonGit(), never here.
   */
  spawn(command: string, args: string[], cwd: string, input?: string, timeout = 15_000, env?: NodeJS.ProcessEnv): Promise<SpawnResult> {
    if (/(^|[\\/])git(\.(exe|cmd|com|bat))?$/i.test(command.trim())) throw new Error('GhExec.spawn does not run git; use git() or runPersonGit()')
    const run = shellSafeInvocation(command, args, isCommandScript(command))
    return this.spawnCommand(run.file, run.args, {
      cwd,
      input,
      shell: run.shell,
      timeout,
      windowsHide: true,
      env: layeredEnv(ghEnv(), env)
    })
  }

  async resolveGhExecutable(cwd: string): Promise<string | null> {
    const direct = await this.spawn('gh', ['--version'], cwd, undefined, 10_000)
    if (!direct.error && direct.status === 0) return 'gh'

    const where = await this.spawn('where.exe', ['gh'], cwd, undefined, 10_000)
    // gh.exe first when `where` lists it next to a script shim: then no cmd.exe runs in between (OXE-544).
    const found = where.status === 0 ? where.stdout.split(/\r?\n/).map((line) => line.trim()).filter(line => line && existsSync(line)) : []
    const wherePath = found.find(line => !isCommandScript(line)) ?? found[0]
    if (wherePath) return wherePath

    for (const candidate of getGhCandidates()) {
      if (candidate && existsSync(candidate)) return candidate
    }
    return null
  }
}
