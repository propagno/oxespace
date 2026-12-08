import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { userInfo } from 'node:os'
import { join } from 'node:path'

/** Wire protocol version negotiated in the mandatory `hello` handshake. */
export const PTY_DAEMON_PROTOCOL_VERSION = 1

/** Maximum NDJSON frame length accepted by the daemon or client (16 MiB). */
export const PTY_DAEMON_MAX_FRAME_BYTES = 16 * 1024 * 1024

/** Default idle auto-shutdown timeout once zero PTY sessions remain. */
export const PTY_DAEMON_DEFAULT_IDLE_SHUTDOWN_MS = 5 * 60 * 1000

export interface PtyDaemonSessionInfo {
  sessionId: string
  pid: number
  cols: number
  rows: number
  cwd: string
  startedAt: number
  alive: boolean
  process?: string
}

export interface PtyDaemonAttachResult {
  session: PtyDaemonSessionInfo
  snapshot: string
  prologue: string
  ringTail: string
}

export interface PtyDaemonReadScreenResult {
  screen: string
  oscTitle: string
  oscProgress: string
  cols: number
  rows: number
}

export interface PtyDaemonSnapshotResult {
  ansi: string
  plain: string
  cols: number
  rows: number
  cursorX: number
  cursorY: number
}

export interface PtyDaemonOsProcessSample {
  pid: number
  ppid: number
  name: string
  cpuPercent: number
  memoryBytes: number
}

export interface PtyDaemonGitBranchResult {
  branch: string | null
  topLevel: string | null
  detachedHead?: string | null
}

export interface PtyDaemonFileHashEntry {
  path: string
  exists: boolean
  bytes: number
  sha256: string | null
  lineCount: number
  binary?: boolean
}

export interface PtyDaemonGitShowBlobResult {
  content: string
  missing: boolean
  binary: boolean
  size: number
  truncated: boolean
}

export interface PtyDaemonGitStatusEntry {
  path: string
  indexStatus: string
  worktreeStatus: string
  staged: boolean
  unstaged: boolean
  untracked: boolean
}

export interface PtyDaemonGitStatusResult {
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  files: PtyDaemonGitStatusEntry[]
}

export interface PtyDaemonNativeSessionFile {
  agent: 'claude' | 'codex' | string
  path: string
  size: number
  mtimeMs: number
}

export interface PtyDaemonTranscriptSearchHit {
  agent: 'claude' | 'codex' | string
  sessionId: string
  path: string
  cwd: string | null
  snippet: string
  matches: number
  updatedAt: number
}

export interface PtyDaemonSearchFilesListResult {
  files: string[]
  truncated: boolean
  error?: string
}

export interface PtyDaemonSearchWorkspaceResult {
  files: Array<{
    path: string
    matches: Array<{
      lineNumber: number
      line: string
      submatches: Array<{ text: string; start: number; end: number }>
    }>
  }>
  totalMatches: number
  totalFiles: number
  truncated: boolean
  elapsedMs: number
  error?: string
}

export interface PtyDaemonParsedShellResult {
  commands: string[]
  writes: string[]
  unanalysable: boolean
}

export interface PtyDaemonShellRiskResult extends PtyDaemonParsedShellResult {
  risk: 'low' | 'medium' | 'high' | string
  reversible: boolean
  guarded: boolean
}

export interface PtyDaemonRedactSecretsResult {
  text: string
  redacted: number
}

export interface PtyDaemonSqlAnalysisResult {
  valid: boolean
  readOnly: boolean
  statements: Array<{ kind: string; readOnly: boolean; tables: string[]; sql: string }>
  error?: string
}

export interface PtyDaemonCronEvalResult {
  valid: boolean
  nextRunsMs: number[]
  error?: string
}

export interface PtyDaemonDockerContainerSummary {
  id: string
  name: string
  image: string
  state: string
  status: string
  created: number
}

export interface PtyDaemonDockerContainersResult {
  available: boolean
  containers: PtyDaemonDockerContainerSummary[]
  error?: string
}

export interface PtyDaemonParsedSseBatchResult {
  eventCount: number
  eventTypes: string[]
  textDelta: string
  done: boolean
}

export interface PtyDaemonRemoteScrubResult {
  text: string
  redacted: number
}

export interface PtyDaemonTextDiffResult {
  additions: number
  deletions: number
  hunks: Array<{
    oldStart: number
    oldLines: number
    newStart: number
    newLines: number
    lines: Array<{ kind: 'context' | 'add' | 'del' | string; oldLine: number | null; newLine: number | null; content: string }>
  }>
}

export interface PtyDaemonWorktreeDiffSummaryResult {
  branch: string | null
  files: Array<{ path: string; status: string; additions: number; deletions: number; binary: boolean }>
  additions: number
  deletions: number
}

export interface PtyDaemonUsageAggregateResult {
  sessionsScanned: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  models: Array<{ model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }>
}

export interface PtyDaemonPolicyEvalResult {
  decision: 'allow' | 'ask' | 'deny' | string
  risk: string
  reason: string
  guarded: boolean
  unanalysable: boolean
}

export interface PtyDaemonPgQueryResult {
  ok: boolean
  columns: string[]
  rows: unknown[][]
  rowCount: number
  truncated: boolean
  elapsedMs: number
  error?: string
}

export interface PtyDaemonProcessGroupUsage {
  groupId: string
  kind: 'terminal' | 'agent' | 'mcp' | string
  label: string
  rootPid: number
  processCount: number
  pids: number[]
  memoryBytes: number
  cpuPercent: number
}

export interface PtyDaemonResourceUsageResult {
  daemonPid: number
  daemonMemoryBytes: number
  totalMemoryBytes: number
  totalCpuPercent: number
  totalProcesses: number
  groups: PtyDaemonProcessGroupUsage[]
}

export type PtyDaemonRequest =
  | { id: number; type: 'hello'; token: string; protocolVersion: number }
  | { id: number; type: 'listSessions' }
  | {
    id: number
    type: 'spawnSession'
    sessionId: string
    file: string
    args: string[]
    cwd: string
    cols: number
    rows: number
    env?: Record<string, string>
  }
  | { id: number; type: 'attachSession'; sessionId: string }
  | { id: number; type: 'detachSession'; sessionId: string }
  | { id: number; type: 'write'; sessionId: string; data: string }
  | { id: number; type: 'resize'; sessionId: string; cols: number; rows: number }
  | { id: number; type: 'killSession'; sessionId: string; signal?: string }
  | { id: number; type: 'readScreen'; sessionId: string }
  | { id: number; type: 'readSnapshot'; sessionId: string }
  | { id: number; type: 'sampleOsProcesses' }
  | { id: number; type: 'killProcessTree'; pid: number }
  | { id: number; type: 'gitBranch'; cwd: string; home?: string }
  | { id: number; type: 'hashFiles'; root: string; paths: string[] }
  | { id: number; type: 'gitShowBlob'; root: string; rev: string; path: string }
  | { id: number; type: 'gitStatus'; root: string }
  | { id: number; type: 'discoverNativeSessions'; claudeRoot?: string; codexRoot?: string }
  | { id: number; type: 'searchTranscripts'; query: string; claudeRoot?: string; codexRoot?: string; limit?: number }
  | { id: number; type: 'listFiles'; root: string; maxFiles?: number }
  | { id: number; type: 'searchFiles'; root: string; query: string; caseSensitive?: boolean; isRegex?: boolean; includeIgnored?: boolean; globs?: string[] }
  | { id: number; type: 'parseShell'; line: string }
  | { id: number; type: 'classifyShellRisk'; line: string }
  | { id: number; type: 'redactSecrets'; text: string }
  | { id: number; type: 'analyzeSql'; sql: string; dialect?: string }
  | { id: number; type: 'evaluateCron'; expression: string; fromMs: number; count?: number }
  | { id: number; type: 'listDockerContainers'; all?: boolean; socketPath?: string }
  | { id: number; type: 'parseSseBatch'; chunk: string }
  | { id: number; type: 'scrubRemoteText'; text: string; roots: string[] }
  | { id: number; type: 'diffText'; oldText: string; newText: string; contextLines?: number }
  | { id: number; type: 'worktreeDiffSummary'; root: string }
  | { id: number; type: 'aggregateUsage'; claudeRoot?: string; codexRoot?: string; sinceMs?: number }
  | { id: number; type: 'evaluateShellPolicy'; line: string; allowRules: string[]; denyRules: string[] }
  | { id: number; type: 'pgQuery'; connectionUrl: string; sql: string; maxRows?: number; timeoutMs?: number }
  | { id: number; type: 'trackProcess'; groupId: string; kind: 'terminal' | 'agent' | 'mcp' | string; label: string; pid: number }
  | { id: number; type: 'killGroup'; groupId: string }
  | { id: number; type: 'getResourceUsage' }
  | { id: number; type: 'shutdown' }

export type PtyDaemonResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string }

export type PtyDaemonEvent =
  | { event: 'data'; sessionId: string; data: string }
  | { event: 'exit'; sessionId: string; exitCode: number; signal?: number }
  | { event: 'process'; sessionId: string; process: string }

export type PtyDaemonServerMessage = PtyDaemonResponse | PtyDaemonEvent

/** Generates a 32-byte cryptographically random auth token encoded as 64 lowercase hex chars. */
export function generateDaemonToken(): string {
  return randomBytes(32).toString('hex')
}

/** Deterministic per-user hash fragment used to scope Windows Named Pipe names. */
export function daemonUserHash(seed?: string): string {
  let identity = seed
  if (!identity) {
    try {
      const info = userInfo()
      identity = `${info.username}:${info.uid}:${info.homedir}`
    } catch {
      identity = process.env.USERNAME || process.env.USER || 'default'
    }
  }
  return createHash('sha256').update(identity).digest('hex').slice(0, 16)
}

/**
 * Local-only daemon IPC endpoint:
 * - Windows: Named Pipe `\\.\pipe\oxespace-pty-<userHash>`
 * - POSIX:   Unix Domain Socket `<runtimeDir>/oxespace-pty.sock`
 */
export function defaultPtyDaemonEndpoint(
  userHash: string,
  runtimeDir: string,
  platform: NodeJS.Platform = process.platform
): string {
  const safeHash = userHash.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 48) || 'user'
  if (platform === 'win32') return `\\\\.\\pipe\\oxespace-pty-${safeHash}`
  return join(runtimeDir, 'oxespace-pty.sock')
}

/**
 * Enforces that the PTY daemon NEVER listens on TCP or any network address.
 * Throws unless `endpoint` is a Windows Named Pipe (win32) or a local Unix Domain Socket path (POSIX).
 */
export function assertLocalDaemonEndpoint(endpoint: string, platform: NodeJS.Platform = process.platform): void {
  const trimmed = endpoint.trim()
  if (!trimmed) throw new Error('PTY daemon endpoint must not be empty')
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    throw new Error(`PTY daemon refuses URL/network endpoint: ${trimmed}`)
  }
  if (/^(0\.0\.0\.0|127\.0\.0\.1|localhost|\[?::1?\]?)(:\d+)?$/i.test(trimmed) || /^[^\\/]+:\d+$/.test(trimmed)) {
    throw new Error(`PTY daemon refuses TCP host:port endpoint: ${trimmed}`)
  }
  if (platform === 'win32') {
    if (!/^\\\\\.\\pipe\\[A-Za-z0-9._-]+$/.test(trimmed)) {
      throw new Error(`PTY daemon requires a Windows Named Pipe (\\\\.\\pipe\\...): ${trimmed}`)
    }
    return
  }
  if (!trimmed.startsWith('/') || trimmed.includes('..') || trimmed.includes('\0')) {
    throw new Error(`PTY daemon requires an absolute local Unix Domain Socket path: ${trimmed}`)
  }
}

/** Constant-time token comparison to prevent timing side-channel leaks. */
export function tokensEqual(candidate: unknown, expected: string): boolean {
  if (typeof candidate !== 'string' || !expected) return false
  const a = Buffer.from(candidate, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}
