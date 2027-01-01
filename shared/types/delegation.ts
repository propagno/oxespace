export type DelegationState = 'preparing' | 'starting' | 'accepted' | 'blocked' | 'interrupted' | 'failed' | 'review' | 'approved' | 'cancelled'
export type DelegationBranchStrategy = 'existing' | 'create' | 'generated'
export type DelegationSurface = 'thread' | 'terminal'
export type DelegationRecoveryAction = 'open' | 'continue' | 'resume' | 'retry' | 'new-session' | 'cancel' | 'approve'

export interface DelegationBranchIntent {
  strategy: DelegationBranchStrategy
  /** Exact local branch for existing/create. Never rewritten by OXESpace. */
  name?: string
  /** Start point for create/generated. Defaults to the repository default branch. */
  baseRef?: string
  /** Optional remote used to resolve an existing remote branch. */
  remote?: string
  /** Refresh the selected remote before applying the checkout plan. */
  fetchBase?: boolean
  /** Reuse an already checked-out worktree instead of treating it as a conflict. */
  reuseExistingWorktree?: boolean
  /** Human work item used by generated templates; integration-provider agnostic. */
  reference?: string
  /** Optional label used in the generated slug. Falls back to the objective. */
  workLabel?: string
  /** Supported placeholders: {reference}, {slug}, {shortId}, {date}. */
  template?: string
}

export interface DelegationCheckout {
  strategy: DelegationBranchStrategy
  requestedBranch?: string
  branch: string
  baseRef: string
  baseSha: string
  remoteRef?: string
  path: string
  createBranch: boolean
  reuseExistingWorktree: boolean
  fetchBase: boolean
  resolvedAt: number
}

export interface DelegationNativeSession {
  provider: 'claude' | 'codex' | 'antigravity'
  nativeSessionId: string
  canonicalRoot: string
  generation: number
  observedAt: number
  resumable: boolean
}

export interface KnowledgeTransferSource {
  kind: 'handoff' | 'acceptance' | 'evidence' | 'memory' | 'code' | 'checkpoint' | 'session'
  label: string
  sha256: string
  bytes: number
  /** Size of the redacted source before the delivery budget was applied. */
  availableBytes?: number
  truncated?: boolean
}

export interface KnowledgeTransferBundle {
  version: 1
  revision: number
  objective: string
  acceptance: string
  handoff: string
  context: string
  sources: KnowledgeTransferSource[]
  createdAt: number
  sha256: string
}
export interface DelegationInput {
  key: string; agentProfileId: string; objective: string; handoff: string; acceptance: string
  schemaVersion?: 2
  previewId?: string
  targetWorkspaceId?: string
  mode?: 'analysis' | 'isolated-change'
  surface?: DelegationSurface
  branchIntent?: DelegationBranchIntent
  evidenceFiles?: string[]
  /** Explicitly selected saved Thread conversations from the origin project (max 5). */
  sourceThreadIds?: string[]
  /** R0d: ignored since 1.5.0 (no AI Memory enrichment); kept on the wire for one release so older callers don't fail. */
  includeMemory?: boolean
  dependsOn?: string[]
  /** Explicit subset whose clean approved commits must already be in this checkout. */
  codeDependencies?: string[]
}
export interface DelegationSessionContext {
  threadId: string
  title: string
  provider: 'claude' | 'codex' | 'antigravity'
  capturedAt: number
  text: string
}
export interface AdmissionV1 {
  version: 1
  revision: number
  phase: 'waiting' | 'eligible' | 'claimed' | 'held'
  reason?: 'dependency' | 'unavailable' | 'capacity' | 'authorization' | 'revision' | 'outcome_unknown'
  pendingCount: number
  attempt?: number
}

export interface DelegationTask extends DelegationInput {
  /** Absent on legacy tasks. Only the main process can attest to a wait. */
  admission?: AdmissionV1
  /** Observed from Git at approval. Never accepted from a caller. */
  approvedSha?: string
  id: string; workspaceId: string; project: string; originPaneId: string; originExecutionId: string
  destinationExecutionId?: string; paneId?: string; cwd: string; path: string; branch: string; baseSha: string
  localChanges: string; state: DelegationState; error?: string; context?: string; lastReport?: string; lastMessage?: string; createdAt: number; updatedAt: number
  originWorkspaceId?: string; originProjectId?: string; originCwd?: string
  checkout?: DelegationCheckout
  nativeSession?: DelegationNativeSession
  destinationThreadId?: string
  knowledgeBundle?: KnowledgeTransferBundle
  recoveryActions?: DelegationRecoveryAction[]
  evidence?: { path: string; commit: string; sha256: string; text: string }[]
  /** Bounded public-message snapshot captured at creation, stable across retry/restart. */
  sessionContext?: DelegationSessionContext[]
  dependencies?: Array<{ id: string; objective: string; state: DelegationState }>
  /** OXE-444: structured worktree provisioning report and C3 notices captured during git-checkout. */
  provisionReport?: import('./repo-config').WorktreeProvisionReport
  provisionNotices?: import('../messages').MainMessage[]
}
export interface DelegationEvent { consumed?: boolean; cursor: number; taskId: string; kind: string; text: string; createdAt: number }
export interface DelegationCheckpoint { cursor: number; text: string; createdAt: number }
export interface DelegationReceipt { stage: string; createdAt: number }
export interface DelegationDiffSummary { filesChanged: number; insertions: number; deletions: number; summary: string }
export interface DelegationTaskDetails {
  task: DelegationTask
  events: DelegationEvent[]
  checkpoints: DelegationCheckpoint[]
  receipts: DelegationReceipt[]
  diffSummary: DelegationDiffSummary | null
}
export interface DelegationTarget { workspaceId: string; name: string; rootPath: string; expiresAt: number; allowEvidence: boolean }
export interface DelegationPreflight { previewId?: string; targetWorkspaceId: string; targetName: string; ready: boolean; reason: string | null; checkout: DelegationCheckout; effects: string[] }
export interface DelegationSnapshot { enabled: boolean; tasks: DelegationTask[]; targets?: DelegationTarget[]; nextCursor?: string | null }
export interface DelegationCreateDraft {
  workspaceId?: string
  targetWorkspaceId?: string
  agentProfileId?: string
  provider?: 'claude' | 'codex' | 'antigravity'
  objective?: string
  handoff?: string
  acceptance?: string
  surface?: DelegationSurface
  mode?: 'analysis' | 'isolated-change'
  branchIntent?: DelegationBranchIntent
  evidenceFiles?: string[]
  sourceThreadIds?: string[]
  origin?: { kind: 'pane' | 'thread'; id: string }
}
export interface DelegationApi {
  create(workspaceId: string, origin: { kind: 'pane' | 'thread'; id: string }, input: DelegationInput): Promise<DelegationTask>
  status(workspaceId: string, cursor?: string, limit?: number): Promise<DelegationSnapshot>
  preview(workspaceId: string, objective: string, branchIntent?: DelegationBranchIntent): Promise<DelegationPreflight>
  configure(workspaceId: string, enabled: boolean): Promise<void>
  control(workspaceId: string, taskId: string, action: DelegationRecoveryAction): Promise<void>
  message(workspaceId: string, taskId: string, text: string): Promise<void>
  details(workspaceId: string, taskId: string): Promise<DelegationTaskDetails>
  configureTarget(workspaceId: string, rootPath: string, enabled: boolean, allowEvidence: boolean): Promise<void>
  adopt(workspaceId: string, taskId: string, paneId: string): Promise<void>
  onChanged(listener: (event: { workspaceId: string; taskId: string }) => void): () => void
  onOpenCreateDialog?(listener: (draft: DelegationCreateDraft) => void): () => void
}
