import { getActivePtyDaemonClient } from './daemon-pty-module'
import type { PtyDaemonSnapshotResult } from './pty-daemon-protocol'
import type {
  PtyDaemonCommandRiskResult,
  PtyDaemonCronNextRunsResult,
  PtyDaemonDockerParseResult,
  PtyDaemonExtractMediaResult,
  PtyDaemonExtractPrRefsResult,
  PtyDaemonPgIntrospectSqlResult,
  PtyDaemonPolicyDecisionResult,
  PtyDaemonRedactResult,
  PtyDaemonRemoteFingerprintResult,
  PtyDaemonWalAppendResult,
  PtyDaemonWalReplayResult
} from './oxed-wave2-types'

export async function remoteFingerprintNative(
  secret: string,
  encoding?: 'utf8' | 'raw' | 'hex' | 'base64'
): Promise<PtyDaemonRemoteFingerprintResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonRemoteFingerprintResult>(
      { type: 'remoteFingerprint', secret, ...(encoding ? { encoding } : {}) },
      2_000
    )
  } catch {
    return null
  }
}

export async function pgIntrospectSqlNative(
  kind: 'schemas' | 'tables' | 'columns' | 'indexes' | 'foreignKeys',
  opts?: { schema?: string; table?: string }
): Promise<PtyDaemonPgIntrospectSqlResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonPgIntrospectSqlResult>(
      { type: 'pgIntrospectSql', kind, ...(opts?.schema ? { schema: opts.schema } : {}), ...(opts?.table ? { table: opts.table } : {}) },
      2_000
    )
  } catch {
    return null
  }
}

export async function dockerParseContainersNative(json: string): Promise<PtyDaemonDockerParseResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonDockerParseResult>({ type: 'dockerParseContainers', json }, 3_000)
  } catch {
    return null
  }
}

export async function walAppendNative(
  path: string,
  kind: string,
  payload: unknown
): Promise<PtyDaemonWalAppendResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonWalAppendResult>({ type: 'walAppend', path, kind, payload }, 3_000)
  } catch {
    return null
  }
}

export async function walReplayNative(path: string): Promise<PtyDaemonWalReplayResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonWalReplayResult>({ type: 'walReplay', path }, 5_000)
  } catch {
    return null
  }
}

export async function cronNextRunsNative(
  expression: string,
  fromEpochSecs: number,
  count?: number
): Promise<PtyDaemonCronNextRunsResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonCronNextRunsResult>(
      { type: 'cronNextRuns', expression, fromEpochSecs, ...(count !== undefined ? { count } : {}) },
      2_000
    )
  } catch {
    return null
  }
}

export async function extractThreadMediaNative(events: readonly unknown[]): Promise<PtyDaemonExtractMediaResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonExtractMediaResult>({ type: 'extractThreadMedia', events }, 3_000)
  } catch {
    return null
  }
}

export async function extractLinkedPrsNative(events: readonly unknown[]): Promise<PtyDaemonExtractPrRefsResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonExtractPrRefsResult>({ type: 'extractLinkedPrs', events }, 2_000)
  } catch {
    return null
  }
}

export async function redactSensitiveTextNative(input: string): Promise<PtyDaemonRedactResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonRedactResult>({ type: 'redactSensitiveText', input }, 2_000)
  } catch {
    return null
  }
}

export async function analyzeCommandRiskNative(command: string): Promise<PtyDaemonCommandRiskResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonCommandRiskResult>({ type: 'analyzeCommandRisk', command }, 2_000)
  } catch {
    return null
  }
}

export async function evaluateApprovalPolicyNative(
  policy: Record<string, unknown>,
  request: Record<string, unknown>
): Promise<PtyDaemonPolicyDecisionResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonPolicyDecisionResult>({ type: 'evaluateApprovalPolicy', policy, request }, 2_000)
  } catch {
    return null
  }
}

export async function readSnapshotCappedNative(
  sessionId: string,
  opts?: { maxBytes?: number; maxScrollbackLines?: number; cols?: number; rows?: number }
): Promise<PtyDaemonSnapshotResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonSnapshotResult>(
      { type: 'readSnapshotCapped', sessionId, ...opts },
      3_000
    )
  } catch {
    return null
  }
}
