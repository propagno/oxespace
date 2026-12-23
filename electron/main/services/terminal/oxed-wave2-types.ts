export interface PtyDaemonRemoteFingerprintResult {
  ok: boolean
  hex?: string
  formatted?: string
  error?: string
}

export interface PtyDaemonPgIntrospectSqlResult {
  ok: boolean
  sql?: string
  error?: string
}

export interface PtyDaemonDockerPort {
  ip?: string
  privatePort: number
  publicPort?: number
  protocol: string
}

export interface PtyDaemonDockerContainer {
  id: string
  shortId: string
  names: string[]
  image: string
  state: string
  status: string
  created: number
  ports: PtyDaemonDockerPort[]
  labels: Record<string, string>
}

export interface PtyDaemonDockerParseResult {
  ok: boolean
  containers?: PtyDaemonDockerContainer[]
  error?: string
}

export interface PtyDaemonWalAppendResult {
  ok: boolean
  seq?: number
  crc32?: number
  error?: string
}

export interface PtyDaemonWalEntry {
  seq: number
  kind: string
  payload: unknown
}

export interface PtyDaemonWalReplayResult {
  ok: boolean
  entries?: PtyDaemonWalEntry[]
  corruptedCount?: number
  error?: string
}

export interface PtyDaemonCronNextRunsResult {
  ok: boolean
  timestamps?: number[]
  error?: string
}

export interface PtyDaemonExtractPrRefsResult {
  ok: boolean
  prs?: Array<{ repo: string; number: number; url: string }>
  error?: string
}

export interface PtyDaemonExtractMediaResult {
  ok: boolean
  turnPaths?: string[]
  attachments?: Array<{
    id: string
    name: string
    mimeType: string
    bytes: number
    eventId: string
    turnId?: string
    createdAt?: number
  }>
  toolTargets?: Array<{
    target: string
    eventId: string
    turnId?: string
    toolName: string
    createdAt?: number
  }>
  markdownTargets?: Array<{
    target: string
    eventId: string
    turnId?: string
    createdAt?: number
  }>
  error?: string
}

export interface PtyDaemonRedactResult {
  ok: boolean
  redacted?: string
  redactionCount?: number
  categories?: string[]
  error?: string
}

export interface PtyDaemonCommandRiskResult {
  ok: boolean
  risk?: 'safe' | 'caution' | 'high' | 'blocked'
  reasons?: string[]
  normalizedTokens?: string[]
  touchesProtectedPath?: boolean
  isGitMutating?: boolean
  isDestructive?: boolean
  error?: string
}

export interface PtyDaemonPolicyDecisionResult {
  ok: boolean
  decision?: 'allow' | 'ask' | 'deny'
  reason?: string
  silent?: boolean
  error?: string
}
