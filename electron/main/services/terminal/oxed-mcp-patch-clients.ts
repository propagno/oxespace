import { getActivePtyDaemonClient } from './daemon-pty-module'
import type {
  PtyDaemonMcpParseFramesResult,
  PtyDaemonMcpToolValidationResult,
  PtyDaemonPatchApplyResult,
  PtyDaemonPatchPreviewResult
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
