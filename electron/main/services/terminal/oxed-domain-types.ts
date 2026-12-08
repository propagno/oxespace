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

export interface PtyDaemonGitCommitEntry {
  hash: string
  shortHash: string
  author: string
  email: string
  timestampMs: number
  subject: string
  parents: string[]
}

export interface PtyDaemonGitLogResult {
  commits: PtyDaemonGitCommitEntry[]
  truncated: boolean
  error?: string
}

export interface PtyDaemonGitRefEntry {
  name: string
  fullName: string
  kind: 'branch' | 'remote' | 'tag' | string
  targetHash: string
  isHead: boolean
}

export interface PtyDaemonGitRefsResult {
  head: string | null
  refs: PtyDaemonGitRefEntry[]
  error?: string
}

export interface PtyDaemonSqlFormatResult {
  ok: boolean
  formatted: string
  statementCount: number
  error?: string
}

export interface PtyDaemonExportRowsResult {
  ok: boolean
  format: string
  rowCount: number
  content: string
  error?: string
}

export interface PtyDaemonAgentScreenStateResult {
  state: 'working' | 'waiting_input' | 'permission_prompt' | 'idle' | 'error' | string
  agent?: string
  prompt?: string
  confidence: number
}
