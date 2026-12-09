export interface PtyDaemonMcpFrameEntry {
  id?: unknown
  method?: string
  isResponse: boolean
  isNotification: boolean
  payload: unknown
}

export interface PtyDaemonMcpParseFramesResult {
  frames: PtyDaemonMcpFrameEntry[]
  remainingOffset: number
  errors: string[]
}

export interface PtyDaemonMcpToolValidationResult {
  valid: boolean
  errors: string[]
}

export interface PtyDaemonPatchPreviewResult {
  ok: boolean
  patched: string
  hunksApplied: number
  additions: number
  deletions: number
  error?: string
}

export interface PtyDaemonPatchApplyResult {
  ok: boolean
  dryRun: boolean
  beforeSha256?: string
  afterSha256?: string
  hunksApplied: number
  additions: number
  deletions: number
  error?: string
}
