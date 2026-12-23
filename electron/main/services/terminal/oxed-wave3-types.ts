export interface PtyDaemonQueryPlan {
  dialect: string
  allowed: boolean
  readOnly: boolean
  rewritten: boolean
  sql?: string
  appliedLimit?: number | null
  appliedOffset?: number | null
  [key: string]: unknown
}

export interface PtyDaemonPlanSafeQueryResult {
  ok: boolean
  plan?: PtyDaemonQueryPlan
  error?: string
}

export interface PtyDaemonConnectionProfile {
  dialect?: string
  host?: string
  port?: number
  username?: string
  hasPassword?: boolean
  database?: string
  [key: string]: unknown
}

export interface PtyDaemonConnectionValidation {
  valid?: boolean
  errors?: string[]
  warnings?: string[]
  [key: string]: unknown
}

export interface PtyDaemonParseConnectionUrlResult {
  ok: boolean
  profile?: PtyDaemonConnectionProfile
  validation?: PtyDaemonConnectionValidation
  error?: string
}

export interface PtyDaemonScrubConnectionUrlResult {
  ok: boolean
  scrubbed?: string
  error?: string
}

export interface PtyDaemonGitWorktreeInfo {
  name?: string
  path?: string
  branch?: string | null
  isPrunable?: boolean
  [key: string]: unknown
}

export interface PtyDaemonListGitWorktreesResult {
  ok: boolean
  worktrees?: PtyDaemonGitWorktreeInfo[]
  error?: string
}

export interface PtyDaemonWorktreePrunePlan {
  totalWorktrees?: number
  healthyCount?: number
  prunable?: PtyDaemonGitWorktreeInfo[]
  [key: string]: unknown
}

export interface PtyDaemonPlanWorktreePruneResult {
  ok: boolean
  plan?: PtyDaemonWorktreePrunePlan
  error?: string
}

export interface PtyDaemonSourceChunk {
  language?: string
  content?: string
  startLine?: number
  endLine?: number
  [key: string]: unknown
}

export interface PtyDaemonChunkSourceFileResult {
  ok: boolean
  chunks?: PtyDaemonSourceChunk[]
  error?: string
}

export interface PtyDaemonMergeThreeWayResult {
  ok: boolean
  merged?: string
  hasConflicts?: boolean
  conflictCount?: number
  error?: string
}

export interface PtyDaemonStripAnsiLogResult {
  ok: boolean
  clean?: string
  severity?: string
  error?: string
}

export interface PtyDaemonDiagnosticsReport {
  errorCount?: number
  warningCount?: number
  diagnostics?: Array<{
    file?: string
    line?: number
    column?: number
    code?: string
    severity?: string
    message?: string
    [key: string]: unknown
  }>
  [key: string]: unknown
}

export interface PtyDaemonParseDiagnosticsResult {
  ok: boolean
  report?: PtyDaemonDiagnosticsReport
  error?: string
}

export interface PtyDaemonImportGraph {
  adjacency?: Record<string, string[]>
  externalPackages?: Record<string, string[]>
  [key: string]: unknown
}

export interface PtyDaemonBuildImportGraphResult {
  ok: boolean
  graph?: PtyDaemonImportGraph
  error?: string
}

export interface PtyDaemonEvaluateSandboxAccessResult {
  ok: boolean
  allowed?: boolean
  reason?: string
  error?: string
}

export interface PtyDaemonResultSetProfile {
  rowCount?: number
  columnCount?: number
  columns?: Array<{
    name?: string
    semanticType?: string
    nullCount?: number
    [key: string]: unknown
  }>
  [key: string]: unknown
}

export interface PtyDaemonProfileResultSetResult {
  ok: boolean
  profile?: PtyDaemonResultSetProfile
  error?: string
}

export interface PtyDaemonInvertUnifiedPatchResult {
  ok: boolean
  inverted?: string
  error?: string
}

export interface PtyDaemonResolveShellEnvResult {
  ok: boolean
  env?: Record<string, string>
  strippedKeys?: string[]
  error?: string
}

export interface PtyDaemonClassifyRetryErrorResult {
  ok: boolean
  errorClass?: string
  error?: string
}

export interface PtyDaemonCompressBlockResult {
  ok: boolean
  compressedHex?: string
  originalBytes?: number
  compressedBytes?: number
  savingsPercent?: number
  error?: string
}

export interface PtyDaemonDecompressBlockResult {
  ok: boolean
  text?: string
  error?: string
}
