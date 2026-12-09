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

export interface PtyDaemonHttpAuditTarget {
  url: string
  host?: string
  isPrivateOrMetadata: boolean
}

export interface PtyDaemonHttpAuditResult {
  hasNetworkActivity: boolean
  risk: 'none' | 'medium' | 'high' | 'critical' | string
  tools: string[]
  targets: PtyDaemonHttpAuditTarget[]
  hasExfiltrationFlag: boolean
  hasPipeToShell: boolean
}

export interface PtyDaemonDdlColumnInfo {
  name: string
  dataType: string
  nullable: boolean
  primaryKey: boolean
}

export interface PtyDaemonDdlTableInfo {
  tableName: string
  columns: PtyDaemonDdlColumnInfo[]
}

export interface PtyDaemonDdlSchemaResult {
  ok: boolean
  tables: PtyDaemonDdlTableInfo[]
  error?: string
}

export interface PtyDaemonSafeLimitResult {
  ok: boolean
  sql: string
  modified: boolean
  error?: string
}

export interface PtyDaemonWorkspaceFileMeta {
  path: string
  size: number
  mtimeMs: number
}

export interface PtyDaemonWorkspaceTreeSnapshotResult {
  files: PtyDaemonWorkspaceFileMeta[]
  truncated: boolean
  elapsedMs: number
  error?: string
}

export interface PtyDaemonGitCommitDetailResult {
  found: boolean
  hash: string
  shortHash: string
  author: string
  email: string
  timestampMs: number
  subject: string
  body: string
  parents: string[]
  error?: string
}

export interface PtyDaemonSecretFinding {
  path: string
  lineNumber: number
  rule: string
  preview: string
}

export interface PtyDaemonSecretScanResult {
  findings: PtyDaemonSecretFinding[]
  filesScanned: number
  truncated: boolean
  elapsedMs: number
  error?: string
}

export interface PtyDaemonWorkspaceSymbolEntry {
  name: string
  kind: string
  path: string
  lineNumber: number
}

export interface PtyDaemonWorkspaceSymbolsResult {
  symbols: PtyDaemonWorkspaceSymbolEntry[]
  filesScanned: number
  truncated: boolean
  elapsedMs: number
  error?: string
}

export interface PtyDaemonLatencyStatsResult {
  count: number
  min: number
  max: number
  mean: number
  p50: number
  p90: number
  p95: number
  p99: number
  stddev: number
}

export interface PtyDaemonGitMergeBaseResult {
  found: boolean
  hash?: string
  error?: string
}

export interface PtyDaemonGitTreeListResult {
  entries: Array<{ name: string; kind: 'blob' | 'tree' | 'commit' | string; hash: string }>
  error?: string
}

export interface PtyDaemonExplainPlanResult {
  ok: boolean
  totalCost: number
  executionTimeMs?: number
  planningTimeMs?: number
  seqScans: string[]
  warnings: string[]
  nodes: Array<{ depth: number; nodeType: string; relation?: string; totalCost: number; planRows: number; actualRows?: number; actualTimeMs?: number }>
  error?: string
}

export interface PtyDaemonEnvParseResult {
  entries: Array<{ key: string; lineNumber: number; hasValue: boolean; isSecret: boolean; preview: string }>
  duplicateKeys: string[]
  warnings: string[]
}

export interface PtyDaemonMarkdownOutlineResult {
  headings: Array<{ level: number; slug: string; text: string; lineNumber: number }>
  codeBlocks: Array<{ language: string; startLine: number; endLine: number }>
}

export interface PtyDaemonPathGuardResult {
  allowed: boolean
  normalizedRelative?: string
  isSensitive: boolean
  reason?: string
}
