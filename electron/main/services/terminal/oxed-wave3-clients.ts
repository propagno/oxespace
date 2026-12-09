import { getActivePtyDaemonClient } from './daemon-pty-module'
import type {
  PtyDaemonBuildImportGraphResult,
  PtyDaemonChunkSourceFileResult,
  PtyDaemonClassifyRetryErrorResult,
  PtyDaemonCompressBlockResult,
  PtyDaemonDecompressBlockResult,
  PtyDaemonEvaluateSandboxAccessResult,
  PtyDaemonInvertUnifiedPatchResult,
  PtyDaemonListGitWorktreesResult,
  PtyDaemonMergeThreeWayResult,
  PtyDaemonParseConnectionUrlResult,
  PtyDaemonParseDiagnosticsResult,
  PtyDaemonPlanSafeQueryResult,
  PtyDaemonPlanWorktreePruneResult,
  PtyDaemonProfileResultSetResult,
  PtyDaemonResolveShellEnvResult,
  PtyDaemonScrubConnectionUrlResult,
  PtyDaemonStripAnsiLogResult
} from './oxed-wave3-types'

async function callDaemon<T>(payload: Parameters<NonNullable<ReturnType<typeof getActivePtyDaemonClient>>['requestRpc']>[0], timeoutMs = 2_000): Promise<T | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<T>(payload, timeoutMs)
  } catch {
    return null
  }
}

export function planSafeQueryNative(
  sql: string,
  opts?: { dialect?: string; maxRows?: number; offset?: number; readOnly?: boolean }
): Promise<PtyDaemonPlanSafeQueryResult | null> {
  return callDaemon<PtyDaemonPlanSafeQueryResult>({
    type: 'planSafeQuery',
    sql,
    ...(opts?.dialect !== undefined ? { dialect: opts.dialect } : {}),
    ...(opts?.maxRows !== undefined ? { maxRows: opts.maxRows } : {}),
    ...(opts?.offset !== undefined ? { offset: opts.offset } : {}),
    ...(opts?.readOnly !== undefined ? { readOnly: opts.readOnly } : {})
  })
}

export function parseConnectionUrlNative(url: string): Promise<PtyDaemonParseConnectionUrlResult | null> {
  return callDaemon<PtyDaemonParseConnectionUrlResult>({ type: 'parseConnectionUrl', url })
}

export function scrubConnectionUrlNative(url: string): Promise<PtyDaemonScrubConnectionUrlResult | null> {
  return callDaemon<PtyDaemonScrubConnectionUrlResult>({ type: 'scrubConnectionUrl', url })
}

export function listGitWorktreesNative(root: string): Promise<PtyDaemonListGitWorktreesResult | null> {
  return callDaemon<PtyDaemonListGitWorktreesResult>({ type: 'listGitWorktrees', root }, 3_000)
}

export function planWorktreePruneNative(root: string): Promise<PtyDaemonPlanWorktreePruneResult | null> {
  return callDaemon<PtyDaemonPlanWorktreePruneResult>({ type: 'planWorktreePrune', root }, 3_000)
}

export function chunkSourceFileNative(
  path: string,
  content: string,
  maxChunkTokens?: number
): Promise<PtyDaemonChunkSourceFileResult | null> {
  return callDaemon<PtyDaemonChunkSourceFileResult>(
    { type: 'chunkSourceFile', path, content, ...(maxChunkTokens !== undefined ? { maxChunkTokens } : {}) },
    3_000
  )
}

export function mergeThreeWayNative(
  base: string,
  ours: string,
  theirs: string,
  strategy?: 'markers' | 'ours' | 'theirs' | 'union'
): Promise<PtyDaemonMergeThreeWayResult | null> {
  return callDaemon<PtyDaemonMergeThreeWayResult>(
    { type: 'mergeThreeWay', base, ours, theirs, ...(strategy ? { strategy } : {}) },
    3_000
  )
}

export function stripAnsiLogNative(text: string, isStderr?: boolean): Promise<PtyDaemonStripAnsiLogResult | null> {
  return callDaemon<PtyDaemonStripAnsiLogResult>({
    type: 'stripAnsiLog',
    text,
    ...(isStderr !== undefined ? { isStderr } : {})
  })
}

export function parseDiagnosticsNative(
  output: string,
  tool?: string
): Promise<PtyDaemonParseDiagnosticsResult | null> {
  return callDaemon<PtyDaemonParseDiagnosticsResult>(
    { type: 'parseDiagnostics', output, ...(tool ? { tool } : {}) },
    3_000
  )
}

export function buildImportGraphNative(
  files: Array<{ path: string; content: string }>
): Promise<PtyDaemonBuildImportGraphResult | null> {
  return callDaemon<PtyDaemonBuildImportGraphResult>({ type: 'buildImportGraph', files }, 5_000)
}

export function evaluateSandboxAccessNative(
  kind: 'fs' | 'net' | 'env',
  workspaceRoot: string,
  target: string,
  opts?: { fsKind?: 'read' | 'write' | 'exec'; port?: number }
): Promise<PtyDaemonEvaluateSandboxAccessResult | null> {
  return callDaemon<PtyDaemonEvaluateSandboxAccessResult>({
    type: 'evaluateSandboxAccess',
    kind,
    workspaceRoot,
    target,
    ...(opts?.fsKind ? { fsKind: opts.fsKind } : {}),
    ...(opts?.port !== undefined ? { port: opts.port } : {})
  })
}

export function profileResultSetNative(
  columns: string[],
  rows: unknown[][]
): Promise<PtyDaemonProfileResultSetResult | null> {
  return callDaemon<PtyDaemonProfileResultSetResult>({ type: 'profileResultSet', columns, rows }, 3_000)
}

export function invertUnifiedPatchNative(patch: string): Promise<PtyDaemonInvertUnifiedPatchResult | null> {
  return callDaemon<PtyDaemonInvertUnifiedPatchResult>({ type: 'invertUnifiedPatch', patch })
}

export function resolveShellEnvNative(
  base: Record<string, string>,
  overrides: Record<string, string>,
  opts?: { platform?: 'windows' | 'posix'; stripSensitive?: boolean }
): Promise<PtyDaemonResolveShellEnvResult | null> {
  return callDaemon<PtyDaemonResolveShellEnvResult>({
    type: 'resolveShellEnv',
    base,
    overrides,
    ...(opts?.platform ? { platform: opts.platform } : {}),
    ...(opts?.stripSensitive !== undefined ? { stripSensitive: opts.stripSensitive } : {})
  })
}

export function classifyRetryErrorNative(
  message: string,
  opts?: { statusCode?: number; code?: string }
): Promise<PtyDaemonClassifyRetryErrorResult | null> {
  return callDaemon<PtyDaemonClassifyRetryErrorResult>({
    type: 'classifyRetryError',
    message,
    ...(opts?.statusCode !== undefined ? { statusCode: opts.statusCode } : {}),
    ...(opts?.code !== undefined ? { code: opts.code } : {})
  })
}

export function compressBlockNative(text: string): Promise<PtyDaemonCompressBlockResult | null> {
  return callDaemon<PtyDaemonCompressBlockResult>({ type: 'compressBlock', text }, 3_000)
}

export function decompressBlockNative(
  compressedHex: string,
  maxOutputBytes?: number
): Promise<PtyDaemonDecompressBlockResult | null> {
  return callDaemon<PtyDaemonDecompressBlockResult>(
    {
      type: 'decompressBlock',
      compressedHex,
      ...(maxOutputBytes !== undefined ? { maxOutputBytes } : {})
    },
    3_000
  )
}
