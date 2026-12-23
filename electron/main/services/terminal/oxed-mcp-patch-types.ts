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

export interface PtyDaemonWorkflowTaskSpec {
  id: string
  dependsOn?: string[]
  mutationScope?: string[]
  estimatedMs?: number
}

export interface PtyDaemonWorkflowPlanResult {
  ok: boolean
  waves: Array<{ index: number; taskIds: string[]; estimatedMs: number }>
  criticalPath: string[]
  sequentialMs: number
  parallelMs: number
  error?: string
}

export interface PtyDaemonFuzzyRankResult {
  matches: Array<{ index: number; text: string; score: number; positions: number[] }>
}

export interface PtyDaemonBm25SearchResult {
  hits: Array<{ id: string; score: number; matchedTerms: string[] }>
}
