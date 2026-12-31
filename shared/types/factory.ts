export type RunState = 'proposed' | 'awaiting_approval' | 'queued' | 'running' | 'paused' | 'blocked' | 'interrupted' | 'awaiting_merge' | 'merged' | 'failed' | 'cancelled'
export type NodeState = 'waiting' | 'ready' | 'running' | 'review' | 'passed' | 'failed' | 'blocked' | 'stale' | 'cancelled' | 'skipped'
export type NodeKind = 'isolate' | 'implement' | 'integrate' | 'check' | 'review' | 'gate' | 'push' | 'pr' | 'ci' | 'merge'
export interface FactoryRole {
  id: string
  purpose: string
  responsibility: string
  inputs: string[]
  deliverable: string
  acceptance: string[]
  executor: 'agent' | 'deterministic'
  agentProfileId?: string
  persona?: string
  briefingHash?: string
  provider?: string
  model?: string
  mode: 'read' | 'isolated-write'
  skills: string[]
  permissions: string[]
  rationale: string
  maxAttempts: number
  timeoutSeconds: number
  alternatives: string[]
}
export interface FactoryStep {
  id: string
  kind: NodeKind
  check?: 'git-diff' | 'npm-test'
  label: string
  dependsOn: string[]
  codeDependencies?: string[]
  roleId: string
}
export interface FactoryNode extends FactoryStep {
  state: NodeState
  startedAt?: string
  taskId?: string
  threadId?: string
  jobId?: string
  attempt: number
  candidateSha?: string
  reasonCode?: string
  evidenceIds: string[]
}
export interface FactoryPlan {
  title: string
  baseRef: string
  baseSha: string
  roles: FactoryRole[]
  nodes: FactoryStep[]
  mergePolicy: 'human'
}
export interface FactoryGate {
  id: string
  requirementIds: string[]
  evidenceIds: string[]
  state: 'pending' | 'passed' | 'failed' | 'stale'
  candidateSha?: string
  required: number
  approved: number
  reasons: string[]
  ownerId?: string
}
export interface FactoryEvidence {
  id: string
  runId: string
  nodeId: string
  attempt: number
  planRevision: number
  candidateSha: string
  source: 'job' | 'review'
  sourceId: string
  reviewerId?: string
  result: 'passed' | 'failed'
  observedAt: string
  summary: string
}
export interface QueueSummary {
  active: number
  waiting: number
  projectLimit: number
  globalLimit: number
  reasonCode?: string
}
export interface DeliveryStatus {
  push: 'pending' | 'pushed' | 'unknown'
  pr?: { id: string; number: number; url: string; state: 'open' | 'closed' | 'merged' }
  checks: 'pending' | 'passed' | 'failed' | 'unknown' | 'none_required'
  review: 'pending' | 'approved' | 'rejected' | 'unknown'
  queued: boolean
  merge: 'pending' | 'blocked' | 'unknown' | 'merged'
  mergeSha?: string
  reasonCode?: string
}
export interface UsageSummary {
  source: string
  measuredAt: string
  scope: string
  tokens: number
}
export type FactoryAction = 'request_approval' | 'approve' | 'start' | 'pause' | 'resume' | 'retry' | 'request_correction' | 'cancel' | 'reconcile' | 'push' | 'create_pr' | 'request_merge' | 'revise'
export interface AllowedAction {
  action: FactoryAction
  targetId: string
  available: boolean
  reasonCode?: string
  confirmationRequired: boolean
}
export interface FactoryKey { workspaceId: string; runId: string }
export interface FactoryChanged extends FactoryKey { revision: number }
export interface FactorySnapshot extends FactoryChanged, Omit<FactoryPlan, 'nodes'> {
  schemaVersion: 1
  planRevision: number
  cursor: string
  state: RunState
  candidateSha?: string
  nodes: FactoryNode[]
  correction?: { nodeId: string; evidenceId: string; candidateSha: string }
  evidence?: FactoryEvidence[]
  gates: FactoryGate[]
  queue: QueueSummary
  delivery?: DeliveryStatus
  usage?: UsageSummary
  allowedActions: AllowedAction[]
  lastEventAt: string
}
export interface FactoryEvent extends FactoryChanged {
  cursor: string
  kind: string
  at: string
  planRevision: number
  operationId: string
  origin: 'main' | 'session' | 'user'
  summary: string
}
export type FactoryCommand = { workspaceId: string; requestId: string } & (
  | { action: 'propose'; plan: FactoryPlan }
  | (FactoryKey & { expectedRevision: number; planRevision: number } & (
    | { action: 'revise'; plan: FactoryPlan }
    | { action: 'retry'; nodeId: string }
    | { action: 'request_correction'; nodeId: string; candidateSha: string; evidenceId: string }
    | { action: Exclude<FactoryAction, 'revise' | 'retry' | 'request_correction'> }
  ))
)
export interface FactoryReceipt extends FactoryChanged {
  operationId: string
  planRevision: number
  status: 'registered' | 'pending_confirmation' | 'in_progress' | 'completed' | 'unknown'
  summary: string
}
export interface FactoryPage<T> { items: T[]; nextCursor?: string; resyncRequired?: boolean }
export interface FactoryPagination { cursor?: string; limit?: number }
export interface FactoryProject {
  workspaceId: string
  name: string
  rootPath: string
  chatWorkspaceId?: string
  codeId?: string
}

export interface FactoryApi {
  projects?(): Promise<FactoryProject[]>
  template?(input: { workspaceId: string; name: string }): Promise<{ plan: FactoryPlan }>
  saveTemplate?(input: FactoryKey & { name: string; planRevision: number; expectedRevision: number }): Promise<{ name: string; saved: boolean }>
  list(input: { workspaceId: string } & FactoryPagination): Promise<FactoryPage<FactorySnapshot>>
  get(input: FactoryKey): Promise<FactorySnapshot>
  events(input: FactoryKey & FactoryPagination): Promise<FactoryPage<FactoryEvent>>
  onChanged(listener: (change: FactoryChanged) => void): () => void
  command(input: FactoryCommand): Promise<FactoryReceipt>
}
