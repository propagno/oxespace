import { getActivePtyDaemonClient } from './daemon-pty-module'
import type {
  PtyDaemonBm25SearchResult,
  PtyDaemonFuzzyRankResult,
  PtyDaemonMcpParseFramesResult,
  PtyDaemonMcpToolValidationResult,
  PtyDaemonPatchApplyResult,
  PtyDaemonPatchPreviewResult,
  PtyDaemonWorkflowPlanResult,
  PtyDaemonWorkflowTaskSpec
} from './oxed-mcp-patch-types'

export async function parseMcpFramesNative(buffer: string): Promise<PtyDaemonMcpParseFramesResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonMcpParseFramesResult>({ type: 'parseMcpFrames', buffer }, 2_000)
  } catch {
    return null
  }
}

export async function validateMcpToolCallNative(
  toolName: string,
  schema: Record<string, unknown>,
  argumentsObj: Record<string, unknown>
): Promise<PtyDaemonMcpToolValidationResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonMcpToolValidationResult>(
      { type: 'validateMcpToolCall', toolName, schema, arguments: argumentsObj },
      2_000
    )
  } catch {
    return null
  }
}

export async function previewUnifiedPatchNative(
  original: string,
  patch: string
): Promise<PtyDaemonPatchPreviewResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonPatchPreviewResult>({ type: 'previewUnifiedPatch', original, patch }, 3_000)
  } catch {
    return null
  }
}

export async function applyUnifiedPatchNative(input: {
  workspaceRoot: string
  relativePath: string
  patch: string
  expectedSha256?: string
  dryRun?: boolean
}): Promise<PtyDaemonPatchApplyResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonPatchApplyResult>(
      { type: 'applyUnifiedPatch', ...input },
      5_000
    )
  } catch {
    return null
  }
}

export async function planWorkflowWavesNative(tasks: PtyDaemonWorkflowTaskSpec[]): Promise<PtyDaemonWorkflowPlanResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonWorkflowPlanResult>({ type: 'planWorkflowWaves', tasks }, 3_000)
  } catch {
    return null
  }
}

export async function fuzzyRankNative(query: string, candidates: string[], limit?: number): Promise<PtyDaemonFuzzyRankResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonFuzzyRankResult>(
      { type: 'fuzzyRank', query, candidates, ...(limit ? { limit } : {}) },
      2_000
    )
  } catch {
    return null
  }
}

export async function bm25SearchNative(
  query: string,
  documents: Array<{ id: string; text: string }>,
  limit?: number
): Promise<PtyDaemonBm25SearchResult | null> {
  const daemon = getActivePtyDaemonClient()
  if (!daemon) return null
  try {
    return await daemon.requestRpc<PtyDaemonBm25SearchResult>(
      { type: 'bm25Search', query, documents, ...(limit ? { limit } : {}) },
      3_000
    )
  } catch {
    return null
  }
}
