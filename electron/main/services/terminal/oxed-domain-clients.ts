import { getActivePtyDaemonClient } from './daemon-pty-module'
import type {
  PtyDaemonAgentScreenStateResult,
  PtyDaemonCronEvalResult,
  PtyDaemonDdlSchemaResult,
  PtyDaemonDockerContainersResult,
  PtyDaemonEnvParseResult,
  PtyDaemonExplainPlanResult,
  PtyDaemonExportRowsResult,
  PtyDaemonGitCommitDetailResult,
  PtyDaemonGitLogResult,
  PtyDaemonGitMergeBaseResult,
  PtyDaemonGitRefsResult,
  PtyDaemonGitTreeListResult,
  PtyDaemonHttpAuditResult,
  PtyDaemonLatencyStatsResult,
  PtyDaemonMarkdownOutlineResult,
  PtyDaemonParsedSseBatchResult,
  PtyDaemonPathGuardResult,
  PtyDaemonPgQueryResult,
  PtyDaemonPolicyEvalResult,
  PtyDaemonRemoteScrubResult,
  PtyDaemonSafeLimitResult,
  PtyDaemonSecretScanResult,
  PtyDaemonSqlFormatResult,
  PtyDaemonTextDiffResult,
  PtyDaemonUsageAggregateResult,
  PtyDaemonWorkspaceSymbolsResult,
  PtyDaemonWorkspaceTreeSnapshotResult,
  PtyDaemonWorktreeDiffSummaryResult
} from './pty-daemon-protocol'

/** Native oxed-runtime helpers (Docker socket, Cron evaluator, SSE batch parser). */
export async function evaluateCronNative(
  expression: string,
  fromMs = Date.now(),
  count = 5
): Promise<PtyDaemonCronEvalResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonCronEvalResult>(
      { type: 'evaluateCron', expression, fromMs, count },
      2_000
    )
  } catch {
    return null
  }
}

export async function listDockerContainersNative(
  all = false,
  socketPath?: string
): Promise<PtyDaemonDockerContainersResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonDockerContainersResult>(
      { type: 'listDockerContainers', all, ...(socketPath ? { socketPath } : {}) },
      4_000
    )
  } catch {
    return null
  }
}

export async function parseSseBatchNative(chunk: string): Promise<PtyDaemonParsedSseBatchResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonParsedSseBatchResult>({ type: 'parseSseBatch', chunk }, 2_000)
  } catch {
    return null
  }
}

export async function scrubRemoteTextNative(text: string, roots: string[]): Promise<PtyDaemonRemoteScrubResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonRemoteScrubResult>({ type: 'scrubRemoteText', text, roots }, 2_000)
  } catch {
    return null
  }
}

export async function diffTextNative(oldText: string, newText: string, contextLines = 3): Promise<PtyDaemonTextDiffResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonTextDiffResult>({ type: 'diffText', oldText, newText, contextLines }, 3_000)
  } catch {
    return null
  }
}

export async function worktreeDiffSummaryNative(root: string): Promise<PtyDaemonWorktreeDiffSummaryResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon?.supportsCheckedWorktreeDiff || process.env.OXESPACE_NATIVE_GIT_SUMMARY === '0') return null
  try {
    const result = await daemon.requestRpc<PtyDaemonWorktreeDiffSummaryResult>({ type: 'worktreeDiffSummary', root }, 10_000)
    if (!Array.isArray(result?.files)) return null
    let additions = 0
    let deletions = 0
    for (const file of result.files) {
      if (typeof file?.path !== 'string' || !file.path || !['A', 'D', 'M'].includes(file.status) ||
        typeof file.binary !== 'boolean' || !Number.isSafeInteger(file.additions) || file.additions < 0 ||
        !Number.isSafeInteger(file.deletions) || file.deletions < 0) return null
      additions += file.additions
      deletions += file.deletions
    }
    return additions === result.additions && deletions === result.deletions ? result : null
  } catch {
    return null
  }
}

export async function aggregateUsageNative(input: { claudeRoot?: string; codexRoot?: string; sinceMs?: number } = {}): Promise<PtyDaemonUsageAggregateResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonUsageAggregateResult>({ type: 'aggregateUsage', ...input }, 10_000)
  } catch {
    return null
  }
}

export async function evaluateShellPolicyNative(line: string, allowRules: string[], denyRules: string[]): Promise<PtyDaemonPolicyEvalResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonPolicyEvalResult>({ type: 'evaluateShellPolicy', line, allowRules, denyRules }, 2_000)
  } catch {
    return null
  }
}

export async function executePgQueryNative(connectionUrl: string, sql: string, maxRows = 500, timeoutMs = 15_000): Promise<PtyDaemonPgQueryResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonPgQueryResult>({ type: 'pgQuery', connectionUrl, sql, maxRows, timeoutMs }, timeoutMs + 2_000)
  } catch {
    return null
  }
}

export async function gitLogNative(root: string, options: { rev?: string; limit?: number } = {}): Promise<PtyDaemonGitLogResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonGitLogResult>({ type: 'gitLog', root, ...options }, 5_000)
  } catch {
    return null
  }
}

export async function gitRefsNative(root: string): Promise<PtyDaemonGitRefsResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonGitRefsResult>({ type: 'gitRefs', root }, 5_000)
  } catch {
    return null
  }
}

export async function formatSqlNative(sql: string, dialect?: string): Promise<PtyDaemonSqlFormatResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonSqlFormatResult>({ type: 'formatSql', sql, ...(dialect ? { dialect } : {}) }, 3_000)
  } catch {
    return null
  }
}

export async function exportRowsNative(
  columns: string[],
  rows: unknown[][],
  format: 'csv' | 'jsonl' | 'markdown'
): Promise<PtyDaemonExportRowsResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonExportRowsResult>({ type: 'exportRows', columns, rows, format }, 10_000)
  } catch {
    return null
  }
}

export async function classifyAgentScreenNative(
  lines: string[],
  agentHint?: string
): Promise<PtyDaemonAgentScreenStateResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonAgentScreenStateResult>(
      { type: 'classifyAgentScreen', lines, ...(agentHint ? { agentHint } : {}) },
      2_000
    )
  } catch {
    return null
  }
}

export async function auditHttpCommandNative(line: string): Promise<PtyDaemonHttpAuditResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonHttpAuditResult>({ type: 'auditHttpCommand', line }, 2_000)
  } catch {
    return null
  }
}

export async function extractDdlSchemaNative(sql: string, dialect?: string): Promise<PtyDaemonDdlSchemaResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonDdlSchemaResult>({ type: 'extractDdlSchema', sql, ...(dialect ? { dialect } : {}) }, 3_000)
  } catch {
    return null
  }
}

export async function injectSafeLimitNative(sql: string, maxRows: number, dialect?: string): Promise<PtyDaemonSafeLimitResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonSafeLimitResult>({ type: 'injectSafeLimit', sql, maxRows, ...(dialect ? { dialect } : {}) }, 3_000)
  } catch {
    return null
  }
}

export async function snapshotWorkspaceTreeNative(root: string, maxFiles?: number): Promise<PtyDaemonWorkspaceTreeSnapshotResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonWorkspaceTreeSnapshotResult>({ type: 'snapshotWorkspaceTree', root, ...(maxFiles ? { maxFiles } : {}) }, 10_000)
  } catch {
    return null
  }
}

export async function showGitCommitNative(root: string, rev = 'HEAD'): Promise<PtyDaemonGitCommitDetailResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonGitCommitDetailResult>({ type: 'showGitCommit', root, rev }, 5_000)
  } catch {
    return null
  }
}

export async function scanWorkspaceSecretsNative(root: string, maxFindings?: number): Promise<PtyDaemonSecretScanResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonSecretScanResult>(
      { type: 'scanWorkspaceSecrets', root, ...(maxFindings ? { maxFindings } : {}) },
      10_000
    )
  } catch {
    return null
  }
}

export async function indexWorkspaceSymbolsNative(
  root: string,
  options: { query?: string; limit?: number } = {}
): Promise<PtyDaemonWorkspaceSymbolsResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonWorkspaceSymbolsResult>({ type: 'indexWorkspaceSymbols', root, ...options }, 10_000)
  } catch {
    return null
  }
}

export async function computeLatencyStatsNative(samples: number[]): Promise<PtyDaemonLatencyStatsResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonLatencyStatsResult>({ type: 'computeLatencyStats', samples }, 2_000)
  } catch {
    return null
  }
}

export async function gitMergeBaseNative(root: string, revA: string, revB: string): Promise<PtyDaemonGitMergeBaseResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonGitMergeBaseResult>({ type: 'gitMergeBase', root, revA, revB }, 5_000)
  } catch {
    return null
  }
}

export async function listGitTreeNative(root: string, rev = 'HEAD', subPath?: string): Promise<PtyDaemonGitTreeListResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonGitTreeListResult>({ type: 'listGitTree', root, rev, ...(subPath ? { subPath } : {}) }, 5_000)
  } catch {
    return null
  }
}

export async function analyzeExplainPlanNative(planJson: string): Promise<PtyDaemonExplainPlanResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonExplainPlanResult>({ type: 'analyzeExplainPlan', planJson }, 3_000)
  } catch {
    return null
  }
}

export async function parseEnvFileNative(content: string): Promise<PtyDaemonEnvParseResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonEnvParseResult>({ type: 'parseEnvFile', content }, 2_000)
  } catch {
    return null
  }
}

export async function parseMarkdownOutlineNative(content: string): Promise<PtyDaemonMarkdownOutlineResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonMarkdownOutlineResult>({ type: 'parseMarkdownOutline', content }, 2_000)
  } catch {
    return null
  }
}

export async function validateWorkspacePathNative(workspaceRoot: string, candidate: string): Promise<PtyDaemonPathGuardResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonPathGuardResult>({ type: 'validateWorkspacePath', workspaceRoot, candidate }, 2_000)
  } catch {
    return null
  }
}
