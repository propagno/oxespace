import { existsSync, promises as fsp, watch as fsWatch, type FSWatcher } from 'node:fs'
import { spawn, type SpawnOptions } from 'node:child_process'
import { join, resolve as resolvePath } from 'node:path'
import { MAIN_MESSAGE_PARAM_LIMITS } from '../../../shared/messages'
import { redactSecrets } from '../../../shared/secrets'
import { prepareGit, runGit } from '../utils/safe-git'
import { measureGit } from './perf/perf-journal'
import { getActivePtyDaemonClient } from './terminal/daemon-pty'
import { gitMergeBaseNative, showGitCommitNative, worktreeDiffSummaryNative } from './terminal/oxed-domain-clients'
import { listGitWorktreesNative } from './terminal/oxed-wave3-clients'
import type { GitBranchStatus, GitCompareMode, GitControlFile, GitControlStatus, GitDiff, GitDiffFile, GitDiffInput, GitDiffSummary, GitDiffSummaryFile, GitFileOriginal, GitSummaryStatus } from '../../../shared/types/git'

function comparisonDetail(text: string, fallback: string): string {
  // Git may include absolute paths, URLs or several lines of command output in stderr.
  if (!text.trim() || /[\\/\r\n]/.test(text.trim())) return fallback
  return redactSecrets(text.trim()).slice(0, MAIN_MESSAGE_PARAM_LIMITS.textLength)
}

function unresolvedBase(ref: string, missingRef = false) {
  const base = redactSecrets(ref).slice(0, MAIN_MESSAGE_PARAM_LIMITS.textLength)
  return {
    error: missingRef ? `“${base}” could not be resolved.` : `Base “${base}” could not be resolved or has no common ancestor with HEAD.`,
    messageCode: { code: 'git.base.unresolved' as const, params: { base } }
  }
}

export interface SpawnGitResult {
  stdout: string
  stderr: string
  status: number | null
}

export type SpawnGitFn = (args: string[], cwd: string) => Promise<SpawnGitResult>

export interface GitWorktreeEntry {
  path: string
  name?: string
  branch: string | null
  head?: string | null
  isPrunable?: boolean
}

interface WatchEntry {
  watcher: FSWatcher
  timeout: NodeJS.Timeout | null
}

// Safety rails — review on a thousand-file diff is unusable in the UI and just
// causes the renderer to die under React render cost. We surface what fits and
// drop the rest with a synthetic "too many files" entry so the user knows.
const MAX_FILES = 300
const MAX_LINES_PER_FILE = 2000
const SPAWN_TIMEOUT_MS = 30_000
// New files an agent creates are untracked, so `git diff` never lists them. They are
// added to the summary, bounded: how many are read for a line count and how large.
const UNTRACKED_HASH_BATCH = 500
const MAX_UNTRACKED_COUNT_BYTES = 1024 * 1024
const UNTRACKED_READS_AT_ONCE = 16
/** The summary's one diff process: names, statuses and line counts together (`buildDiffSummaryFilesFromRaw`). */
const SUMMARY_DIFF = ['-c', 'core.quotePath=false', 'diff', '-M', '-z', '--raw', '--numstat']
const RESOLVE_TIMEOUT_MS = 5_000
// Cache strategy: cache POSITIVE resolutions forever (git path doesn't move
// at runtime). Negative results (git not found) cache only for the duration
// of the in-flight resolve and are NOT persisted — the user may install git
// while the app is running and we want the next call to retry. Previously
// `cachedGitCommand = null` was persisted, leaving the entire UI permanently
// reporting "branch unavailable" even after git became available.
let cachedGitCommand: string | undefined
let gitResolveInFlight: Promise<string | null> | null = null

function spawnCommandAsync(command: string, args: string[], cwd: string, timeoutMs: number, maxOutputBytes = Infinity, env?: NodeJS.ProcessEnv): Promise<SpawnGitResult> {
  return new Promise((resolve) => {
    const opts: SpawnOptions = { cwd, shell: false, windowsHide: true, ...(env ? { env } : {}) }
    const child = spawn(command, args, opts)
    let stdout = ''
    let stderr = ''
    let bytes = 0
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill() } catch { /* already exited */ }
      resolve({ stdout, stderr: stderr || `${command} ${args[0]} timed out after ${timeoutMs}ms`, status: null })
    }, timeoutMs)

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      if (settled) return
      // A running count: measuring the whole output again on every chunk was quadratic on a large diff.
      if (maxOutputBytes !== Infinity && (bytes += Buffer.byteLength(chunk)) > maxOutputBytes) {
        settled = true
        clearTimeout(timer)
        try { child.kill() } catch { /* already exited */ }
        resolve({ stdout: '', stderr: 'Git status exceeds the display limit; narrow the worktree changes and refresh.', status: null })
        return
      }
      stdout += chunk
    })
    child.stderr?.on('data', (chunk: string) => { stderr += chunk })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ stdout, stderr: stderr || err.message, status: null })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ stdout, stderr, status: code })
    })
  })
}

async function resolveGitCommand(cwd: string): Promise<string | null> {
  if (cachedGitCommand !== undefined) return cachedGitCommand
  if (gitResolveInFlight) return gitResolveInFlight

  gitResolveInFlight = (async () => {
    const direct = await runGit(cwd, ['--version'], { timeout: RESOLVE_TIMEOUT_MS })
    if (direct.ok) return 'git'

    if (process.platform === 'win32') {
      const where = await spawnCommandAsync('where.exe', ['git'], cwd, RESOLVE_TIMEOUT_MS)
      const found = where.status === 0
        ? where.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean)
        : null
      if (found) return found

      const candidates = [
        process.env.ProgramFiles ? join(process.env.ProgramFiles, 'Git', 'cmd', 'git.exe') : '',
        process.env.ProgramFiles ? join(process.env.ProgramFiles, 'Git', 'bin', 'git.exe') : '',
        process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)']!, 'Git', 'cmd', 'git.exe') : '',
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'cmd', 'git.exe') : ''
      ].filter(Boolean)

      for (const candidate of candidates) {
        if (existsSync(candidate)) return candidate
      }
    }

    return null
  })()

  try {
    const resolved = await gitResolveInFlight
    // Only memoize success. Returning null is treated as "unknown for now"
    // so a subsequent call (after the user installs git, after a Windows
    // PATH refresh, etc.) gets a fresh attempt.
    if (resolved !== null) cachedGitCommand = resolved
    return resolved
  } finally {
    gitResolveInFlight = null
  }
}

/** Test-only: reset the resolved git command cache so each test gets a fresh
 *  resolution attempt. Not exported in production paths. */
export function __resetGitCommandCacheForTests(): void {
  cachedGitCommand = undefined
  gitResolveInFlight = null
}

async function spawnGitAsync(args: string[], cwd: string): Promise<SpawnGitResult> {
  const git = await resolveGitCommand(cwd)
  if (!git) {
    return { stdout: '', stderr: 'Git executable not found', status: null }
  }
  // Every read here is read-only: none may take the index lock an agent's own git may be waiting on (a diff of the
  // work tree would otherwise refresh and rewrite the index).
  const porcelain = args.includes('--porcelain=v2')
  let prepared
  try { prepared = await prepareGit(cwd, ['--no-optional-locks', ...args], { git }) }
  catch (error) { return { stdout: '', stderr: error instanceof Error ? error.message : String(error), status: null } }
  return spawnCommandAsync(prepared.command, prepared.args, cwd, SPAWN_TIMEOUT_MS, porcelain ? 4 * 1024 * 1024 : Infinity, prepared.env)
}

/** Parse one bounded porcelain-v2 snapshot. NUL records preserve unusual file names. */
export function parseGitControlStatus(raw: string): GitControlStatus {
  const files: GitControlFile[] = []
  let branch: string | null = null, upstream: string | null = null, ahead = 0, behind = 0
  const records = raw.split('\0')
  for (let index = 0; index < records.length && files.length <= 1000; index++) {
    const record = records[index]
    if (record.startsWith('# branch.head ')) { branch = record.slice(14) || null; continue }
    if (record.startsWith('# branch.upstream ')) { upstream = record.slice(18) || null; continue }
    if (record.startsWith('# branch.ab ')) {
      const match = /^# branch\.ab \+(\d+) -(\d+)/.exec(record)
      if (match) { ahead = Number(match[1]); behind = Number(match[2]) }
      continue
    }
    if (record.startsWith('? ')) { files.push({ path: record.slice(2), staged: false, unstaged: true, untracked: true, conflicted: false, status: '?' }); continue }
    if (!/^[12u] /.test(record)) continue
    const fields = record.split(' ')
    const kind = record[0], xy = fields[1] ?? '..'
    const pathOffset = kind === '1' ? 8 : kind === '2' ? 9 : 10
    const path = fields.slice(pathOffset).join(' ')
    if (kind === '2') index++ // the following NUL record is the original rename path
    if (!path) continue
    files.push({ path, staged: kind === 'u' || xy[0] !== '.', unstaged: kind === 'u' || xy[1] !== '.', untracked: false, conflicted: kind === 'u', status: xy })
  }
  return { branch, upstream, ahead, behind, files: files.slice(0, 1000), checkedAt: Date.now(), ...(files.length > 1000 ? { truncated: true } : {}) }
}

// Git quotes control characters and may write non-ASCII bytes as octal escapes.
function patchPath(value: string): string {
  if (!value.startsWith('"')) return value
  const escapes: Record<string, string> = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' }
  return value.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\./g, part => {
    if (part.length === 2) return escapes[part[1]] ?? part[1]
    return Buffer.from(part.split('\\').slice(1).map(byte => parseInt(byte, 8))).toString('utf8')
  })
}

export function parseDiffOutput(raw: string): GitDiffFile[] {
  const files: GitDiffFile[] = []
  if (!raw) return files

  let current: GitDiffFile | null = null
  let oldLineNo = 0
  let newLineNo = 0
  let truncated = false

  for (const line of raw.split('\n')) {
    if (line.startsWith('diff --git ')) {
      if (current) files.push(current)
      const match = / ("b\/(?:[^"\\]|\\.)*"|b\/.+)$/.exec(line)
      current = { path: match ? patchPath(match[1]).slice(2) : '', additions: 0, deletions: 0, hunks: [], mtime: null }
      oldLineNo = 0
      newLineNo = 0
      truncated = false
      continue
    }

    if (!current) continue
    if (truncated) continue
    if (!current.hunks.length && (line.startsWith('+++ ') || line.startsWith('--- '))) {
      const name = patchPath(line.slice(4).split('\t')[0])
      if (name.startsWith('a/') || name.startsWith('b/')) current.path = name.slice(2)
      continue
    }
    if (!current.hunks.length && line.startsWith('rename to ')) current.path = patchPath(line.slice(10))

    if (line.startsWith('@@ ')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
      oldLineNo = m ? parseInt(m[1], 10) : 0
      newLineNo = m ? parseInt(m[2], 10) : 0
      current.hunks.push({ header: line, lines: [] })
      continue
    }

    const hunk = current.hunks[current.hunks.length - 1]
    if (!hunk) continue

    // Per-file cap — a single 50k-line lockfile would otherwise produce a
    // table the renderer can't paint without freezing.
    const totalLines = current.additions + current.deletions
    if (totalLines >= MAX_LINES_PER_FILE && (line.startsWith('+') || line.startsWith('-'))) {
      if (!truncated) {
        truncated = true
        hunk.lines.push({
          type: 'context',
          oldLineNo: null,
          newLineNo: null,
          content: `… file truncated at ${MAX_LINES_PER_FILE} changed lines — open it in the editor to view the rest`
        })
      }
      continue
    }

    if (line.startsWith('+')) {
      hunk.lines.push({ type: 'added', oldLineNo: null, newLineNo: newLineNo++, content: line.slice(1) })
      current.additions++
    } else if (line.startsWith('-')) {
      hunk.lines.push({ type: 'removed', oldLineNo: oldLineNo++, newLineNo: null, content: line.slice(1) })
      current.deletions++
    } else if (line.startsWith(' ')) {
      hunk.lines.push({ type: 'context', oldLineNo: oldLineNo++, newLineNo: newLineNo++, content: line.slice(1) })
    }
  }

  if (current) files.push(current)
  return files
}

function mergeFiles(a: GitDiffFile[], b: GitDiffFile[]): GitDiffFile[] {
  const map = new Map<string, GitDiffFile>()
  for (const f of a) map.set(f.path, f)
  for (const f of b) {
    const existing = map.get(f.path)
    if (existing) {
      map.set(f.path, {
        ...existing,
        additions: existing.additions + f.additions,
        deletions: existing.deletions + f.deletions,
        hunks: [...existing.hunks, ...f.hunks]
      })
    } else {
      map.set(f.path, f)
    }
  }
  return [...map.values()]
}

/**
 * One-shot batch mtime fetch. Instead of `git log -1 -- <path>` per file
 * (which used to fan out N spawns and block the main process for seconds on
 * larger diffs), we ask for a single log stream with `--name-only` and a
 * `%ct` marker per commit. As we walk the output, every file we haven't
 * seen yet gets the current commit's timestamp; older commits don't
 * overwrite. Stops as soon as every path has been matched.
 */
function mtimeLog(rootPath: string): Promise<SpawnGitResult> {
  // Cap commits walked so a 1M-commit repo doesn't drag this on forever.
  return spawnGitAsync(['log', '--name-only', '--format=__GIT_LOG__%ct', '--max-count=2000'], rootPath)
}

/** The log does not depend on the diff, so it runs beside the diff processes (one round instead of two). */
function batchMtime(res: SpawnGitResult, paths: string[]): Map<string, number> {
  const out = new Map<string, number>()
  if (paths.length === 0) return out
  const wanted = new Set(paths)
  if (res.status !== 0) return out
  let currentMtime: number | null = null
  for (const line of res.stdout.split('\n')) {
    if (line.startsWith('__GIT_LOG__')) {
      currentMtime = parseInt(line.slice('__GIT_LOG__'.length), 10) || null
      continue
    }
    if (!line || currentMtime === null) continue
    if (wanted.has(line) && !out.has(line)) {
      out.set(line, currentMtime)
      if (out.size === wanted.size) break
    }
  }
  return out
}

/** Largest base-side file returned to the renderer (bytes). */
const MAX_ORIGINAL_BYTES = 2 * 1024 * 1024

/** `git diff --numstat -z`: `added<TAB>deleted<TAB>path<NUL>`, renames as `added<TAB>deleted<TAB><NUL>old<NUL>new<NUL>`. */
export function parseNumstat(raw: string): Map<string, { additions: number; deletions: number; binary: boolean }> {
  const out = new Map<string, { additions: number; deletions: number; binary: boolean }>()
  const records = raw.split('\0')
  for (let index = 0; index < records.length; index++) {
    const record = records[index]
    if (!record) continue
    const match = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(record)
    if (!match) continue
    const binary = match[1] === '-' || match[2] === '-'
    let path = match[3]
    if (!path) { path = records[index + 2] ?? ''; index += 2 }
    if (path) out.set(path, { additions: binary ? 0 : Number(match[1]), deletions: binary ? 0 : Number(match[2]), binary })
  }
  return out
}

/** `git diff --name-status -z -M`: `M<NUL>path<NUL>`, `R087<NUL>old<NUL>new<NUL>`. */
export function parseNameStatus(raw: string): Array<{ status: GitSummaryStatus; path: string; oldPath?: string }> {
  const out: Array<{ status: GitSummaryStatus; path: string; oldPath?: string }> = []
  const records = raw.split('\0')
  for (let index = 0; index < records.length; index++) {
    const code = records[index]
    if (!code) continue
    const letter = code[0]
    if (letter === 'R' || letter === 'C') {
      const oldPath = records[index + 1], path = records[index + 2]
      index += 2
      if (path) out.push({ status: 'R', path, oldPath })
    } else {
      const path = records[index + 1]
      index += 1
      if (path) out.push({ status: letter === 'A' ? 'A' : letter === 'D' ? 'D' : 'M', path })
    }
  }
  return out
}

export function buildDiffSummaryFiles(nameStatus: string, numstat: string): GitDiffSummaryFile[] {
  const counts = parseNumstat(numstat)
  return parseNameStatus(nameStatus).map(entry => {
    const count = counts.get(entry.path)
    return { path: entry.path, oldPath: entry.oldPath, status: entry.status, additions: count?.additions ?? 0, deletions: count?.deletions ?? 0, binary: count?.binary ?? false }
  })
}

/**
 * `git diff --raw --numstat -z`: one process gives what `--name-status` and `--numstat` gave in two (each of them
 * compared the whole work tree). The raw records (`:<modes> <shas> <status>`, then the path, or the old and new paths
 * of a rename or copy) come first, the numstat records after them; both are read by the parsers above.
 */
export function buildDiffSummaryFilesFromRaw(raw: string): GitDiffSummaryFile[] {
  const names: string[] = [], numbers: string[] = []
  const records = raw.split('\0')
  for (let index = 0; index < records.length; index++) {
    const record = records[index]
    if (!record) continue
    if (record.startsWith(':')) {
      const status = record.slice(record.lastIndexOf(' ') + 1)
      const paths = status[0] === 'R' || status[0] === 'C' ? 2 : 1
      names.push(status, ...records.slice(index + 1, index + 1 + paths))
      index += paths
      continue
    }
    const match = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(record)
    if (!match) continue
    if (match[3]) { numbers.push(record); continue }
    numbers.push(record, ...records.slice(index + 1, index + 3))
    index += 2
  }
  return buildDiffSummaryFiles(`${names.join('\0')}\0`, `${numbers.join('\0')}\0`)
}

/** Lines of a text file as the summary counts them: newlines, plus a last line without one. */
export function countTextLines(content: Buffer): number {
  let lines = 0
  for (let at = content.indexOf(10); at !== -1; at = content.indexOf(10, at + 1)) lines++
  if (content.length > 0 && content[content.length - 1] !== 10) lines++
  return lines
}

/** Runs `work` over `items` with at most `limit` at a time; the results keep the items' order. */
async function mapBounded<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const lane = async (): Promise<void> => { while (next < items.length) { const at = next++; out[at] = await work(items[at]) } }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane))
  return out
}

export class GitService {
  private readonly spawnGit: SpawnGitFn
  private readonly customSpawn: boolean
  private readonly watchers = new Map<string, WatchEntry>()
  private readonly lastStatus = new Map<string, { status: GitControlStatus; startedAt: number }>()
  private readonly pendingStatus = new Map<string, Promise<GitControlStatus>>()
  /** Line counts of untracked files by root, valid while the file keeps its size and mtime. */
  private readonly untrackedCounts = new Map<string, Map<string, { size: number; mtimeMs: number; additions: number; binary: boolean }>>()
  /** The absolute git dir of a root whose HEAD named a branch (getBranch's fast path). */
  private readonly gitDirs = new Map<string, string>()
  /** OXE-516: a detached HEAD's answer, kept while the HEAD file still holds the same commit (no process to repeat it). */
  private readonly detachedHeads = new Map<string, { gitDir: string; head: string; status: GitBranchStatus }>()

  constructor(options?: { spawnGit?: SpawnGitFn }) {
    this.customSpawn = options?.spawnGit !== undefined
    this.spawnGit = options?.spawnGit ?? spawnGitAsync
  }

  invalidateStatus(rootPath: string): void {
    this.pendingStatus.delete(rootPath)
    this.lastStatus.delete(rootPath)
  }

  async getStatus(rootPath: string, sharePending = false): Promise<GitControlStatus> {
    const pending = this.pendingStatus.get(rootPath)
    if (sharePending && pending && process.env.OXE_DISABLE_CHANGED_COUNT_DEDUP !== '1') return pending
    const startedAt = Date.now()
    this.lastStatus.delete(rootPath)
    const latest = () => this.pendingStatus.get(rootPath) ?? this.lastStatus.get(rootPath)?.status ?? this.getStatus(rootPath, true)
    const request: Promise<GitControlStatus> = this.spawnGit(['-c', 'core.quotePath=false', 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal'], rootPath).then(result => {
      if (this.pendingStatus.get(rootPath) !== request) return latest()
      if (result.status !== 0) {
        return { branch: null, ahead: 0, behind: 0, files: [], checkedAt: Date.now(), error: result.stderr || 'Git status is unavailable.' }
      }
      const status = parseGitControlStatus(result.stdout)
      this.lastStatus.set(rootPath, { status, startedAt })
      return status
    }, error => {
      if (this.pendingStatus.get(rootPath) !== request) return latest()
      throw error
    })
    this.pendingStatus.set(rootPath, request)
    try {
      return await request
    } finally {
      if (this.pendingStatus.get(rootPath) === request) this.pendingStatus.delete(rootPath)
    }
  }

  /**
   * The last good status `getStatus` read for `rootPath`, when that read started at most `maxAgeMs` ago; null
   * otherwise. Starts no process: other consumers of the same status (the changed-files count) answer from it.
   */
  cachedStatus(rootPath: string, maxAgeMs: number): GitControlStatus | null {
    const kept = this.lastStatus.get(rootPath)
    return kept && Date.now() - kept.startedAt <= maxAgeMs ? kept.status : null
  }

  /**
   * The branch HEAD names, read from the git dir's HEAD file: no process. Null when it cannot say (detached HEAD, a
   * reftable repository whose HEAD file is a stub, an unreadable file, a folder that is gone): git is asked then.
   */
  private async branchFromHead(rootPath: string, gitDir: string): Promise<GitBranchStatus | null> {
    try {
      const [head] = await Promise.all([fsp.readFile(join(gitDir, 'HEAD'), 'utf8'), fsp.access(rootPath)])
      const match = /^ref: refs\/heads\/(.+)$/.exec(head.trim())
      if (!match || match[1] === '.invalid') return null
      return { branch: match[1], detached: false, shortSha: null, error: null }
    } catch { return null }
  }

  async getBranch(rootPath: string): Promise<GitBranchStatus> {
    // The daemon request has no discovery ceiling. Keep Git's boundary and avoid
    // reusing a directory discovered under a different environment.
    const cacheKey = process.env.GIT_CEILING_DIRECTORIES
      ? rootPath + '\0' + process.env.GIT_CEILING_DIRECTORIES
      : rootPath
    // A detached HEAD read before: while its HEAD file holds the same commit, the same answer, with no process.
    const detached = this.detachedHeads.get(cacheKey)
    if (detached) {
      const head = await Promise.all([fsp.readFile(join(detached.gitDir, 'HEAD'), 'utf8'), fsp.access(rootPath)]).then(([text]) => text.trim(), () => null)
      if (head === detached.head) return detached.status
      this.detachedHeads.delete(cacheKey)
    }
    // A git dir found before: the branch comes from its HEAD file, with no process (the bar polls every root).
    const knownDir = this.gitDirs.get(cacheKey)
    if (knownDir) {
      const fast = await this.branchFromHead(rootPath, knownDir)
      if (fast) return fast
      this.gitDirs.delete(cacheKey)
    }
    // Wave 3B fast path: resolve branch or detached HEAD in Rust without spawning git.exe.
    if (!this.customSpawn && !process.env.GIT_CEILING_DIRECTORIES) {
      const daemon = getActivePtyDaemonClient()
      if (daemon) {
        try {
          const fast = await daemon.gitBranch(rootPath)
          if (fast.branch && fast.branch !== '.invalid') {
            return { branch: fast.branch, detached: false, shortSha: null, error: null }
          }
          if (fast.detachedHead) {
            return { branch: null, detached: true, shortSha: fast.detachedHead, error: null }
          }
        } catch {
          // Fall back to git CLI when the daemon is unavailable.
        }
      }
    }
    const inside = await this.spawnGit(['rev-parse', '--is-inside-work-tree', '--absolute-git-dir'], rootPath)
    const [insideFlag = '', gitDir = ''] = inside.stdout.split(/\r?\n/).map(line => line.trim())
    if (inside.status !== 0 || insideFlag !== 'true') {
      return {
        branch: null,
        detached: false,
        shortSha: null,
        error: inside.stderr || 'Not inside a Git work tree'
      }
    }
    if (gitDir) {
      const fast = await this.branchFromHead(rootPath, gitDir)
      if (fast) { this.gitDirs.set(cacheKey, gitDir); return fast }
    }

    const branchCommands = [
      ['branch', '--show-current'],
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      ['symbolic-ref', '--quiet', '--short', 'HEAD']
    ]

    for (const args of branchCommands) {
      const branch = await this.spawnGit(args, rootPath)
      const name = branch.status === 0 ? branch.stdout.trim() : ''
      if (name && name !== 'HEAD') {
        return { branch: name, detached: false, shortSha: null, error: null }
      }
    }

    const sha = await this.spawnGit(['rev-parse', '--short', 'HEAD'], rootPath)
    const shortSha = sha.status === 0 ? sha.stdout.trim() : ''
    const status: GitBranchStatus = {
      branch: null,
      detached: Boolean(shortSha),
      shortSha: shortSha || null,
      error: shortSha ? null : sha.stderr || 'Unable to read Git branch'
    }
    // OXE-516: a worktree on a commit was read with five processes at every poll; its HEAD file names the commit.
    if (shortSha && gitDir) {
      const head = await fsp.readFile(join(gitDir, 'HEAD'), 'utf8').then(text => text.trim(), () => '')
      if (/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(head)) this.detachedHeads.set(cacheKey, { gitDir, head, status })
    }
    return status
  }

  async buildDiff(rootPath: string, base: string, includeUncommitted: boolean, head?: string, mode: GitCompareMode = 'merge-base'): Promise<GitDiff> {
    // Side B as a ref is its committed state, so the work tree has nothing to add.
    if (head || mode === 'staged') includeUncommitted = false
    const target = head ?? 'HEAD'
    // Staged: the index against HEAD, whatever the base.
    const range = mode === 'staged' ? ['--cached'] : mode === 'direct' ? [base, target] : [`${base}...${target}`]
    // Run the two diff spawns and the mtime log in parallel — they're independent and the
    // committed one in particular can be slow on big histories.
    const log = mtimeLog(rootPath)
    const sameSides = includeUncommitted && range.length === 1 && range[0] === 'HEAD...HEAD'
    const [committedRaw, uncommittedRaw] = await Promise.all([
      // `HEAD...HEAD` (the Changes view's default with uncommitted work) is empty by definition: no process for it; the
      // work-tree diff below still fails on a repository without HEAD.
      sameSides
        ? Promise.resolve<SpawnGitResult>({ stdout: '', stderr: '', status: 0 })
        : this.spawnGit(['diff', ...range, '--unified=3', '--', '.'], rootPath),
      includeUncommitted
        ? this.spawnGit(['diff', 'HEAD', '--unified=3', '--', '.'], rootPath)
        : Promise.resolve<SpawnGitResult>({ stdout: '', stderr: '', status: 0 })
    ])

    // An unknown ref used to come back as an empty diff, which reads as "no changes".
    const failed = committedRaw.status !== 0 ? committedRaw : uncommittedRaw.status !== 0 ? uncommittedRaw : null
    if (failed) { await log; throw new Error(comparisonDetail(failed.stderr, 'Git could not compare the selected revisions.')) }
    const committedFiles = parseDiffOutput(committedRaw.stdout)
    const uncommittedFiles = includeUncommitted ? parseDiffOutput(uncommittedRaw.stdout) : []
    let files = includeUncommitted ? mergeFiles(committedFiles, uncommittedFiles) : committedFiles

    // Hard cap on file count — keep the diff usable even on massive PRs.
    if (files.length > MAX_FILES) {
      const dropped = files.length - MAX_FILES
      files = files.slice(0, MAX_FILES)
      files.push({
        path: `__truncated__/+${dropped}-more-files`,
        additions: 0,
        deletions: 0,
        mtime: null,
        hunks: [{
          header: `@@ truncated @@`,
          lines: [{ type: 'context', oldLineNo: null, newLineNo: null, content: `… ${dropped} more changed file(s) hidden — use the search filter or narrow the diff base to see them` }]
        }]
      })
    }

    // Batch mtime resolution (single git log instead of N).
    const mtimes = batchMtime(await log, files.map((f) => f.path).filter((p) => !p.startsWith('__truncated__/')))
    for (const file of files) {
      file.mtime = mtimes.get(file.path) ?? null
    }

    return { files, base, includeUncommitted, compiledAt: Date.now() }
  }

  /**
   * Uncapped change list: the work tree (or HEAD) against the merge base of
   * `base`. Large repositories stay cheap because only numstat/name-status run;
   * file contents are fetched one file at a time by `getFileOriginal`.
   */
  async getDiffSummary(rootPath: string, base: string, includeUncommitted: boolean, head?: string, mode: GitCompareMode = 'merge-base'): Promise<GitDiffSummary> {
    if (mode === 'staged') return measureGit('diff-summary:staged', () => this.getStagedSummary(rootPath, base))
    if (head || mode === 'direct') return measureGit('diff-summary:comparison', () => this.getComparisonSummary(rootPath, base, includeUncommitted, head, mode))
    const compiledAt = Date.now()
    // Zero-spawn native fast path when comparing the worktree against HEAD.
    if (base === 'HEAD' && includeUncommitted && !this.customSpawn &&
      process.env.OXESPACE_NATIVE_GIT_SUMMARY !== '0' && getActivePtyDaemonClient()?.supportsCheckedWorktreeDiff) {
      const [nativeSummary, headCommit] = await measureGit('diff-summary:native-attempt', () => Promise.all([
        worktreeDiffSummaryNative(rootPath),
        showGitCommitNative(rootPath, 'HEAD')
      ]))
      if (nativeSummary && headCommit?.found && headCommit.hash) {
        const files: GitDiffSummaryFile[] = nativeSummary.files.map(file => ({
          path: file.path,
          status: (file.status === 'A' || file.status === 'D' || file.status === 'R' ? file.status : 'M') as GitSummaryStatus,
          additions: file.additions,
          deletions: file.deletions,
          binary: Boolean(file.binary)
        }))
        return {
          files,
          additions: nativeSummary.additions,
          deletions: nativeSummary.deletions,
          base,
          mergeBase: headCommit.hash,
          includeUncommitted,
          compiledAt: Date.now()
        }
      }
      return measureGit('diff-summary:fallback', () => this.getMergeBaseSummary(rootPath, base, includeUncommitted, compiledAt))
    }
    return measureGit('diff-summary:cli', () => this.getMergeBaseSummary(rootPath, base, includeUncommitted, compiledAt))
  }

  private async getMergeBaseSummary(rootPath: string, base: string, includeUncommitted: boolean, compiledAt: number): Promise<GitDiffSummary> {
    const empty = { files: [], additions: 0, deletions: 0, base, mergeBase: null as string | null, includeUncommitted, compiledAt }
    // One round (OXE-501): the merge base (for the answer), the untracked list and the diff itself, which finds the same
    // merge base on its own. Older Git versions take the two-step path below.
    const [from, untracked, together] = await Promise.all([
      this.compareFrom(rootPath, base, 'HEAD', 'merge-base'),
      includeUncommitted ? this.untrackedPaths(rootPath) : Promise.resolve([]),
      this.spawnGit([...SUMMARY_DIFF, '--merge-base', base, ...(includeUncommitted ? [] : ['HEAD']), '--'], rootPath)
    ])
    if (!from) return { ...empty, ...unresolvedBase(base) }
    const range = [from, ...(includeUncommitted ? [] : ['HEAD'])]
    const changes = together.status === 0 ? together : await this.spawnGit([...SUMMARY_DIFF, ...range, '--'], rootPath)
    if (changes.status !== 0) return { ...empty, mergeBase: from, error: comparisonDetail(changes.stderr, 'Git diff is unavailable.') }
    if (typeof untracked === 'string') return { ...empty, mergeBase: from, error: untracked }
    const files = buildDiffSummaryFilesFromRaw(changes.stdout)
    if (includeUncommitted) {
      const known = new Set(files.map(file => file.path))
      for (const added of await this.untrackedSummary(rootPath, untracked)) if (!known.has(added.path)) files.push(added)
    }
    return {
      files,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
      base, mergeBase: from, includeUncommitted, compiledAt: Date.now()
    }
  }

  /**
   * A chosen pair of sides. Side B is a ref when `head` is set (its committed state; the work tree is
   * ignored), else the work tree of `rootPath`. Unlike the default comparison, a ref that does not resolve
   * is an error: falling back to HEAD would show a comparison the user did not ask for.
   */
  private async getComparisonSummary(rootPath: string, base: string, includeUncommitted: boolean, head: string | undefined, mode: GitCompareMode): Promise<GitDiffSummary> {
    const worktreeSide = !head
    const empty = { files: [], additions: 0, deletions: 0, base, mergeBase: null as string | null, includeUncommitted: worktreeSide && includeUncommitted, head, mode, compiledAt: Date.now() }
    if (head && !(await this.resolveCommit(rootPath, head))) return { ...empty, error: `“${redactSecrets(head).slice(0, MAIN_MESSAGE_PARAM_LIMITS.textLength)}” could not be resolved.` }
    const from = await this.compareFrom(rootPath, base, head ?? 'HEAD', mode)
    if (!from) {
      if (mode === 'direct' || !head || head === 'HEAD') return { ...empty, ...unresolvedBase(base, mode === 'direct') }
      // The localized message mentions HEAD. Do not blame it for two unrelated explicit refs.
      if (!(await this.resolveCommit(rootPath, base))) return { ...empty, ...unresolvedBase(base, true) }
      return { ...empty, error: 'The selected revisions have no common ancestor.' }
    }
    const range = head ? [from, head] : [from, ...(includeUncommitted ? [] : ['HEAD'])]
    const withUntracked = worktreeSide && includeUncommitted
    const [changes, untracked] = await Promise.all([
      this.spawnGit([...SUMMARY_DIFF, ...range, '--'], rootPath),
      withUntracked ? this.untrackedPaths(rootPath) : Promise.resolve([])
    ])
    if (changes.status !== 0) return { ...empty, mergeBase: from, error: comparisonDetail(changes.stderr, 'Git diff is unavailable.') }
    if (typeof untracked === 'string') return { ...empty, mergeBase: from, error: untracked }
    const files = buildDiffSummaryFilesFromRaw(changes.stdout)
    if (withUntracked) {
      const known = new Set(files.map(file => file.path))
      for (const added of await this.untrackedSummary(rootPath, untracked)) if (!known.has(added.path)) files.push(added)
    }
    return {
      ...empty,
      files,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
      mergeBase: from
    }
  }

  /**
   * The staged scope (OXE-323): the index against HEAD (`git diff --cached`), what the next commit holds. The
   * work tree and untracked files are never read, whatever the base or `includeUncommitted`.
   */
  private async getStagedSummary(rootPath: string, base: string): Promise<GitDiffSummary> {
    const empty = { files: [], additions: 0, deletions: 0, base, mergeBase: null as string | null, includeUncommitted: false, mode: 'staged' as const, compiledAt: Date.now() }
    // Two processes, as the staged scope's frozen test (OXE-323) pins `--name-status` and `--numstat`; the index
    // against HEAD reads no work tree, so the second process costs little.
    const common = ['-c', 'core.quotePath=false', 'diff', '--cached', '-M', '-z']
    const [names, numbers] = await Promise.all([
      this.spawnGit([...common, '--name-status', '--'], rootPath),
      this.spawnGit([...common, '--numstat', '--'], rootPath)
    ])
    const failed = names.status !== 0 ? names : numbers.status !== 0 ? numbers : null
    if (failed) return { ...empty, error: comparisonDetail(failed.stderr, 'Git staged diff is unavailable.') }
    const files = buildDiffSummaryFiles(names.stdout, numbers.stdout)
    return {
      ...empty,
      files,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0)
    }
  }

  /** Commit side A starts from: the common ancestor of A and B, or A itself in `direct` mode. */
  private async compareFrom(rootPath: string, base: string, head: string, mode: GitCompareMode): Promise<string | null> {
    if (mode === 'direct') return this.resolveCommit(rootPath, base)
    if (!this.customSpawn) {
      const native = await gitMergeBaseNative(rootPath, base, head)
      if (native?.found && native.hash) return native.hash
    }
    const mergeBase = await this.spawnGit(['merge-base', base, head], rootPath)
    return mergeBase.status === 0 && mergeBase.stdout.trim() ? mergeBase.stdout.trim() : null
  }

  private async resolveCommit(rootPath: string, ref: string): Promise<string | null> {
    if (!this.customSpawn) {
      const native = await showGitCommitNative(rootPath, ref)
      if (native?.found && native.hash) return native.hash
    }
    const resolved = await this.spawnGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], rootPath)
    return resolved.status === 0 && resolved.stdout.trim() ? resolved.stdout.trim() : null
  }

  /** Untracked, non-ignored files (`ls-files --others`), as git lists them. */
  private async untrackedPaths(rootPath: string): Promise<string[] | string> {
    const listed = await this.spawnGit(['-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard', '-z'], rootPath)
    return listed.status === 0 ? listed.stdout.split('\0').filter(Boolean) : comparisonDetail(listed.stderr, 'Git could not list untracked files.')
  }

  /**
   * Untracked files as added files, with a line count when they are small text files. Read a few at a time: one after
   * the other, a hundred new files cost a file-system round trip each on the main process's critical path.
   */
  private async untrackedSummary(rootPath: string, paths: string[]): Promise<GitDiffSummaryFile[]> {
    if (!this.customSpawn && paths.length > 0) {
      const daemon = getActivePtyDaemonClient()
      if (daemon) {
        try {
          const entries = []
          for (let offset = 0; offset < paths.length; offset += UNTRACKED_HASH_BATCH) {
            const batch = paths.slice(offset, offset + UNTRACKED_HASH_BATCH)
            const hashes = await daemon.hashFiles(rootPath, batch)
            const expected = new Set(batch)
            if (hashes.length !== batch.length || hashes.some(entry => !expected.delete(entry.path))) {
              throw new Error('Incomplete untracked file batch')
            }
            entries.push(...hashes)
          }
          return entries
            .filter(entry => entry.exists)
            .map(entry => {
              const binary = Boolean(entry.binary) || entry.bytes > MAX_UNTRACKED_COUNT_BYTES
              return { path: entry.path, status: 'A' as const, additions: binary ? 0 : entry.lineCount, deletions: 0, binary }
            })
        } catch {
          // Fall back to Node.js bounded reads when daemon is unavailable.
        }
      }
    }
    // A file whose size and mtime did not move keeps its count: the panel's poll stats it and reads nothing.
    const before = this.untrackedCounts.get(rootPath)
    const after = new Map<string, { size: number; mtimeMs: number; additions: number; binary: boolean }>()
    const counted = await mapBounded(paths, UNTRACKED_READS_AT_ONCE, async (path): Promise<GitDiffSummaryFile | null> => {
      try {
        const absolute = resolvePath(rootPath, path)
        const stat = await fsp.stat(absolute)
        if (!stat.isFile()) return null
        if (stat.size > MAX_UNTRACKED_COUNT_BYTES) return { path, status: 'A', additions: 0, deletions: 0, binary: true }
        const kept = before?.get(path)
        if (kept && kept.size === stat.size && kept.mtimeMs === stat.mtimeMs) {
          after.set(path, kept)
          return { path, status: 'A', additions: kept.additions, deletions: 0, binary: kept.binary }
        }
        const content = await fsp.readFile(absolute)
        const binary = content.subarray(0, 8000).includes(0)
        const additions = binary ? 0 : countTextLines(content)
        after.set(path, { size: stat.size, mtimeMs: stat.mtimeMs, additions, binary })
        return { path, status: 'A', additions, deletions: 0, binary }
      } catch { return null }
    })
    this.untrackedCounts.set(rootPath, after)
    return counted.filter((file): file is GitDiffSummaryFile => file !== null)
  }

  /** Base-side content for one file (`git show <mergeBase>:<path>`). */
  async getFileOriginal(rootPath: string, base: string, path: string, oldPath?: string, head?: string, mode: GitCompareMode = 'merge-base'): Promise<GitFileOriginal> {
    // Staged scope: side A is the file as HEAD has it.
    if (mode === 'staged') return this.showFile(rootPath, 'HEAD', oldPath ?? path)
    const from = await this.compareFrom(rootPath, base, head ?? 'HEAD', mode)
    if (!from) return { content: '', missing: true, binary: false, size: 0, truncated: false }
    return this.showFile(rootPath, from, oldPath ?? path)
  }

  /** Content of one file in the index (`git show :<path>`): side B of the staged scope. */
  async getStagedFile(rootPath: string, path: string): Promise<GitFileOriginal> {
    return this.showFile(rootPath, '', path)
  }

  /** Content of one file at a ref (`git show <ref>:<path>`), for side B when it is a ref. */
  async getFileAtRef(rootPath: string, ref: string, path: string): Promise<GitFileOriginal> {
    return this.showFile(rootPath, ref, path)
  }

  private async showFile(rootPath: string, ref: string, path: string): Promise<GitFileOriginal> {
    if (!this.customSpawn) {
      const daemon = getActivePtyDaemonClient()
      if (daemon) {
        try {
          return await daemon.gitShowBlob(rootPath, ref, path)
        } catch {
          // Fall back to `git show` CLI when daemon is unavailable.
        }
      }
    }
    const shown = await this.spawnGit(['show', `${ref}:${path}`], rootPath)
    if (shown.status !== 0) return { content: '', missing: true, binary: false, size: 0, truncated: false }
    const size = Buffer.byteLength(shown.stdout)
    if (shown.stdout.slice(0, 8000).includes('\0')) return { content: '', missing: false, binary: true, size, truncated: false }
    if (size > MAX_ORIGINAL_BYTES) {
      const bytes = Buffer.from(shown.stdout)
      let end = MAX_ORIGINAL_BYTES
      while ((bytes[end] & 0xc0) === 0x80) end--
      return { content: bytes.toString('utf8', 0, end), missing: false, binary: false, size, truncated: true }
    }
    return { content: shown.stdout, missing: false, binary: false, size, truncated: false }
  }

  watchDiff(rootPath: string, emit: (diff: GitDiff) => void, base: string, includeUncommitted: boolean): void {
    if (this.watchers.has(rootPath)) return

    const gitIndexPath = join(rootPath, '.git', 'index')

    const debounce = (timeout: NodeJS.Timeout | null): NodeJS.Timeout => {
      if (timeout) clearTimeout(timeout)
      return setTimeout(() => {
        this.buildDiff(rootPath, base, includeUncommitted)
          .then(emit)
          .catch(() => { /* ignore watch errors */ })
      }, 300)
    }

    let timeout: NodeJS.Timeout | null = null
    let watcher: FSWatcher

    try {
      watcher = fsWatch(gitIndexPath, () => {
        this.invalidateStatus(rootPath)
        timeout = debounce(timeout)
        const entry = this.watchers.get(rootPath)
        if (entry) entry.timeout = timeout
      })
    } catch {
      return
    }

    this.watchers.set(rootPath, { watcher, timeout: null })
  }

  stopWatching(rootPath: string): void {
    const entry = this.watchers.get(rootPath)
    if (!entry) return
    if (entry.timeout) clearTimeout(entry.timeout)
    try { entry.watcher.close() } catch { /* ignore */ }
    this.watchers.delete(rootPath)
  }

  getDiff(input: GitDiffInput): Promise<GitDiff> {
    return this.buildDiff(input.rootPath, input.base, input.includeUncommitted)
  }

  /** Lists git worktrees with a zero-spawn native fast path via oxed-git, falling back to `git worktree list --porcelain`. */
  async listWorktrees(rootPath: string): Promise<GitWorktreeEntry[]> {
    if (!this.customSpawn) {
      const native = await listGitWorktreesNative(rootPath)
      if (native?.ok && Array.isArray(native.worktrees)) {
        return native.worktrees
          .filter(wt => typeof wt.path === 'string' && wt.path.length > 0)
          .map(wt => ({
            path: wt.path!,
            ...(typeof wt.name === 'string' ? { name: wt.name } : {}),
            branch: typeof wt.branch === 'string' ? wt.branch : null,
            ...(typeof wt.head === 'string' ? { head: wt.head } : {}),
            ...(typeof wt.isPrunable === 'boolean' ? { isPrunable: wt.isPrunable } : {})
          }))
      }
    }
    const res = await this.spawnGit(['worktree', 'list', '--porcelain'], rootPath)
    if (res.status !== 0) return []
    const entries: GitWorktreeEntry[] = []
    let current: GitWorktreeEntry | null = null
    for (const rawLine of res.stdout.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line) {
        if (current) { entries.push(current); current = null }
        continue
      }
      if (line.startsWith('worktree ')) {
        if (current) entries.push(current)
        current = { path: line.slice('worktree '.length).trim(), branch: null }
      } else if (current && line.startsWith('HEAD ')) {
        current.head = line.slice('HEAD '.length).trim() || null
      } else if (current && line.startsWith('branch ')) {
        const ref = line.slice('branch '.length).trim()
        current.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref || null
      } else if (current && (line === 'prunable' || line.startsWith('prunable '))) {
        current.isPrunable = true
      }
    }
    if (current) entries.push(current)
    return entries
  }
}
