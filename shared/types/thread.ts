import type { LineHunk } from '../lineDiff'
import type { CustomAgentDefinition } from './custom-agents'
export type { CustomAgentDefinition, CustomAgentHandoff, CustomAgentMode, CustomAgentSource } from './custom-agents'
/** Conversation identity is distinct from native session, memory run and pane IDs. */
export type ThreadProvider = 'claude' | 'codex' | 'antigravity'

/**
 * Who wrote a `user` message that the person did not type. Absent means the person (the window, the phone, a stored
 * prompt sent again). `agent` is another conversation speaking through OXESpace tools: its text reaches the model
 * inside a teammate envelope and can never act with the person's authority. `system` is text OXESpace itself wrote.
 */
export type MessageAuthor =
  | { kind: 'agent'; label: string; threadId?: string; provider?: ThreadProvider }
  | { kind: 'system'; source: 'delegation' }
export type ThreadStatus = 'idle' | 'running' | 'approval' | 'interrupted' | 'failed'
export type ThreadOperationState = 'created' | 'sent' | 'acknowledged' | 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown'
export type ThreadOperationKind = 'turn' | 'queue' | 'request' | 'configuration' | 'command' | 'recovery'
/** What the user can rely on for a message, derived from its operation. Never claims more than was observed. */
export type ThreadDeliveryState = 'sending' | 'delivered' | 'unconfirmed' | 'rejected'
export interface ThreadDelivery { state: ThreadDeliveryState; error?: string; updatedAt: number }
export type ThreadConnectionState = 'starting' | 'connected' | 'degraded' | 'reconnecting' | 'closed'
export interface ThreadConnectionStatus {
  state: ThreadConnectionState
  attempt: number
  changedAt: number
  lastHeartbeatAt?: number
  /** Last data received from the native provider while a turn was active. */
  lastNativeSignalAt?: number
  nextRetryAt?: number
  detail?: string
  /** Set when OXESpace closed an idle session to free memory; the next message resumes it. */
  suspendedAt?: number
}

/** Durable identity around a provider or local operation. Visual events remain payloads. */
export interface ThreadOperation {
  id: string
  threadId: string
  turnId?: string
  generation: number
  kind: ThreadOperationKind
  state: ThreadOperationState
  createdAt: number
  updatedAt: number
  error?: string
}

/** Versioned storage/transport envelope. V1 event payloads remain readable. */
export interface ThreadEventEnvelope<T extends ThreadEvent = ThreadEvent> {
  schemaVersion: 2
  eventId: string
  operationId?: string
  threadId: string
  turnId?: string
  generation: number
  sequence: number
  createdAt: number
  updatedAt: number
  payload: T
}

export interface ThreadCommand {
  name: string
  description: string
  source: ThreadProvider | 'oxe'
  argumentHint?: string
  execution?: 'conversation' | 'cli' | 'desktop' | 'unavailable'
  unavailableReason?: string
}
export interface ThreadCommandCatalog { commands: ThreadCommand[]; warning?: string; /** `warning` as a message code (C3). */ messageCode?: import('../messages').MainMessage }
export interface ThreadModel { id: string; label: string; description: string; efforts: string[]; defaultEffort?: string; isDefault?: boolean }
export interface ThreadConfiguration {
  model?: string
  reasoningEffort?: string
  access?: 'read-only' | 'workspace-write' | 'full-access'
  networkAccess?: boolean
  approvalPolicy?: 'untrusted' | 'on-request' | 'never'
  /** `acceptEdits` (Claude): file edits in the project are approved without asking. `ask`: read-only Q&A mode. */
  mode?: 'default' | 'plan' | 'acceptEdits' | 'ask'
  /** Active custom agent id from `.oxe/agents` or `.github/agents`; `null` clears it in `configure`. */
  customAgentId?: string | null
  /** Native provider hooks. Disabled by default and never allowed in read-only. */
  hooksEnabled?: boolean
  /** Per-conversation MCP tool denials (`<serverKey>/*` or `<serverKey>/<toolName>`), merged with project rules at launch. */
  disabledMcpTools?: string[]
  /** Isolated native provider account id; null or omitted uses the provider default account. */
  accountId?: string | null
}
/** `defaultKnown: false` means project or user settings may choose another model, so no default is named. */
export interface ThreadModelCatalog { models: ThreadModel[]; defaultModel?: string; defaultEffort?: string; defaultKnown?: boolean }
export type ThreadCapabilityAvailability = 'supported' | 'unavailable' | 'experimental'
export interface ThreadCapability {
  /** The sentence above as a message code the window translates (C3); the text stays for logs and older clients. */
  messageCode?: import('../messages').MainMessage
  availability: ThreadCapabilityAvailability
  enabled: boolean
  authorized: boolean
  implemented: boolean
  verified: 'none' | 'fixture' | 'native' | 'pilot'
  reason?: string
}
export interface ThreadCapabilityManifest {
  commandRevision?: string
  provider: ThreadProvider
  providerVersion?: string
  protocolVersion?: string
  platform: NodeJS.Platform
  authentication: 'subscription' | 'api' | 'unknown'
  features: {
    fork?: ThreadCapability
    branch?: ThreadCapability
    alwaysAllowBeyondSession?: ThreadCapability
    paneConversation?: ThreadCapability
    effort?: ThreadCapability
  } & Record<string, ThreadCapability>
}
export interface ThreadUsageWindow { label: string; usedPercent: number; resetsAt?: number; windowMinutes?: number }
export interface ThreadUsage { windows: ThreadUsageWindow[]; checkedAt: number }
/** One provider, account and model a conversation can run on. An absent model is the provider's default. */
export interface ThreadModelChoice { provider: ThreadProvider; model?: string; accountId?: string | null; reasoningEffort?: string }
/** B4 · account pool: `fillFirst` fills accounts in order, `spread` evens them out. */
export type AccountPoolStrategy = 'off' | 'fillFirst' | 'spread'
export interface ThreadFailoverState {
  /** The backup the conversation runs on now, and the choice it left. */
  active?: ThreadModelChoice
  original?: ThreadModelChoice
  reason?: 'usage' | 'provider-error'
  /** When a usage limit move goes back to `original`. */
  returnAt?: number
  /** Choices that failed recently and are passed over until `until`. */
  cooldowns?: { key: string; until: number }[]
  /** The message being retried and the choices already tried for it: each runs it at most once. */
  retry?: { hash: string; tried: string[]; at: number }
}
export interface ThreadFailure { id: string; occurredAt: number; code: 'authentication' | 'usage' | 'rate-limit' | 'context' | 'budget' | 'server' | 'network' | 'sandbox' | 'configuration' | 'session-busy' | 'unknown'; message: string; detail?: string; providerCode?: string; httpStatus?: number; usage?: ThreadUsage; usageUnavailable?: boolean }
export interface ThreadCommandResult {
  codexGoal?: { objective: string; status: string; tokensUsed?: number; tokenBudget?: number | null; timeUsedSeconds?: number } | null
  codexFast?: { tier: string | null; offered: boolean; effort?: string }
  codexPlugins?: { id: string; name: string; marketplace: string; installed: boolean; enabled: boolean; canInstall: boolean; version?: string; reason?: string }[]
  kind: 'applied' | 'panel' | 'navigate' | 'confirm'; confirm?: import('../threadConfirmations').ThreadConfirmation; title?: string; text?: string; externalUrl?: string; surface?: 'model' | 'effort' | 'permissions' | 'accounts' | 'commands' | 'sessions' | 'rename' | 'settings' | 'delegations' | 'changes' | 'rules' | 'spending' | 'work' | 'events' | 'usage' | 'background'; settingsPage?: 'general' | 'appearance' | 'providers' | 'keyboard' | 'terminal' | 'mcp' | 'privacy' | 'diagnostics'; threadId?: string; usage?: ThreadUsage; rows?: { label: string; detail?: string; id?: string; turnId?: string }[] }
/** Resolved in the main process; skill paths are never accepted from the renderer. */
export interface ThreadAttachment {
  id: string
  name: string
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
  bytes: number
  /** Main-process only. Never accepted from the renderer. */
  path?: string
}
export interface ThreadAgentInput { text: string; skill?: { name: string; path: string }; attachments?: ThreadAttachment[]; nativeCli?: boolean }

export interface ThreadExecutionContext extends ThreadConfiguration {
  threadId: string
  workspaceId: string
  projectId: string
  rootPath: string
  nativeSessionId: string | null
  generation: number
  authentication: 'subscription' | 'api'
}

export interface ThreadRequestOption { label: string; description?: string; value?: string }
export interface ThreadRequestQuestion {
  id: string
  header?: string
  question: string
  options?: ThreadRequestOption[]
  multiple?: boolean
  secret?: boolean
  required?: boolean
}
/** What OXESpace observed, not a claim that the provider completed the tool. */
export type ThreadRequestResolution = 'answered' | 'approved' | 'declined' | 'cancelled-by-user' | 'turn-completed' | 'turn-failed' | 'interrupted' | 'connection-lost' | 'unknown'
export interface ThreadPreviewApproval {
  origin: string
  scope: 'session' | 'action'
  agentName?: string
  action: {
    kind: 'click' | 'fill' | 'navigate' | 'scroll'
    label: string
    target?: string
  }
}

export type ThreadRequestImpactKind = 'db' | 'command' | 'file' | 'container' | 'push'
export type ThreadRequestImpactUnit = 'rows' | 'files' | 'resources'
export type ThreadRequestImpactRisk = 'low' | 'medium' | 'high' | 'critical'
export type ThreadRequestImpactLang = 'shell' | 'sql' | 'diff' | 'text'

export interface ThreadRequestImpact {
  why?: string
  where: string
  whereSub?: string
  affects: { count: number | null; unit: ThreadRequestImpactUnit }
  reversible: boolean
  undoHow?: 'checkpoint' | 'start' | string
  risk: ThreadRequestImpactRisk
  kind: ThreadRequestImpactKind
  text: string
  lang: ThreadRequestImpactLang
}
export type RequestImpact = ThreadRequestImpact
export interface ThreadRequest {
  id: string
  nativeId: string
  nativeMethod: string
  kind: 'approval' | 'question' | 'permissions' | 'elicitation' | 'tool'
  title: string
  detail?: string
  command?: string
  cwd?: string
  reason?: string
  threadId?: string
  turnId?: string
  /** OXE-585: the background task (a Claude subagent) that asked. Its prompt outlives the turn and ends with the agent process. */
  taskId?: string
  generation: number
  createdAt: number
  expiresAt?: number
  state: 'pending' | 'resolved' | 'cancelled' | 'expired'
  resolution?: ThreadRequestResolution
  resolvedAt?: number
  questions?: ThreadRequestQuestion[]
  availableDecisions?: ('accept' | 'acceptForSession' | 'decline' | 'cancel')[]
  requestedPermissions?: { fileSystem?: unknown; network?: unknown }
  schema?: Record<string, unknown>
  url?: string
  /** Provider tool behind an approval (`Bash`, `Edit`, `command`, `fileChange`). */
  toolName?: string
  /** Files an approval would write, when the provider says. */
  paths?: string[]
  /** One approval of an exact provider-supplied patch set. No reference for path-only requests. */
  artifactReview?: { itemId?: string; version: string; artifacts: string[]; preview: string; truncated: boolean }
  /** What OXESpace's permission rules say about this approval. */
  policy?: ThreadRequestPolicy
  preview?: ThreadPreviewApproval
  /** F7 A25: impact facts built in main. */
  impact?: ThreadRequestImpact
  /** F7 A26: Always allow offer or refusal reason built in main. */
  alwaysAllow?: ThreadAlwaysAllowOffer
  /** OXE-530: ExitPlanMode (Claude): the modes an approved plan can run in here; empty or absent, a plain approval. */
  planModes?: ('default' | 'acceptEdits' | 'bypassPermissions')[]
}
export type ThreadAlwaysAllowReasonKind = 'destructive' | 'network' | 'push' | 'code' | 'elevation' | 'broad' | 'compound' | 'redirect'
export interface ThreadAlwaysAllowRule {
  provider: 'claude' | 'codex'
  text: string
  scope: 'project' | 'session'
}
export type ThreadAlwaysAllowOffer =
  | { offered: true; rule: ThreadAlwaysAllowRule; runsProjectCode?: true; definedIn?: string }
  | { offered: false; reasonKind: ThreadAlwaysAllowReasonKind; rule?: undefined }
export interface ThreadMcpServerStatus { name: string; status: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled' | 'unknown' }
/** One change block of a turn's file, undoable on its own; `id` pins the exact change. */
export interface ThreadFileHunk extends LineHunk { id: string }
/** A rule OXESpace answers approval prompts with; `projectRoot` null means every project. */
export interface ThreadPermissionRule {
  id: string
  projectRoot: string | null
  /** `tool`: an MCP tool, as `server/tool` or `server/*`. */
  kind: 'command' | 'path' | 'tool'
  pattern: string
  decision: 'allow' | 'deny'
  createdAt: number
}
export interface ThreadPermissionSuggestion { kind: ThreadPermissionRule['kind']; pattern: string; label: string }
/** `allow`/`deny` are answered without asking; `ask` leaves the prompt to the person. */
export interface ThreadRequestPolicy {
  decision: 'allow' | 'deny' | 'ask'
  reasons: string[]
  /** Built-in high-risk command (rm, curl, ssh…) that no rule allows. */
  risk?: 'high'
  /** How much the command could change: reads only, changes something, or deletes/escalates/publishes. */
  level?: 'green' | 'orange' | 'red'
  /** Approved by the built-in read-only list rather than by a rule someone saved. */
  safeList?: true
  /** Facts worth a second look, such as web content that may carry prompt injection. */
  warnings?: string[]
  /** Touches the files that steer agents (instructions, MCP settings, hooks): only a person approves it, whatever the access level. */
  guarded?: true
  /** The reasons that have a C3 code (protected config), beside the English `reasons`; for the window's own language. */
  reasonCodes?: import('../messages').MainMessage[]
  /** The warnings that have a C3 code, beside the English `warnings`. */
  warningCodes?: import('../messages').MainMessage[]
  suggestions?: ThreadPermissionSuggestion[]
}
/** The answer of the command analysis for one command line. */
export interface ThreadShellCheck {
  /** 'bash-grammar' when the tree-sitter grammar read the line; 'text' when the text splitter did. */
  parser: 'bash-grammar' | 'text'
  decision: ThreadRequestPolicy['decision']
  reasons: string[]
  level?: 'green' | 'orange' | 'red'
  warnings?: string[]
  safeList: boolean
}
/** One saved event of a conversation as the debug inspector shows it. */
export interface ThreadDebugRow {
  execution?: { sequence: number; eventId: string }
  seq: number
  eventId?: string
  operationId?: string
  turnId?: string
  createdAt: number
  type: string
  label: string
  state?: string
  durationMs?: number
  exitCode?: number
  /** The event as indented JSON, clipped to a size the inspector can show. */
  payload: string
  payloadTruncated?: boolean
}
export interface ThreadDebugPage {
  /** Oldest first. */
  rows: ThreadDebugRow[]
  /** Rows that matched in the part of the history that was read. */
  matched: number
  /** More matching rows exist before the first one returned. */
  hasMore: boolean
  /** The search stopped at its limit before reaching the start of the history. */
  scanLimited: boolean
}
export interface ThreadAuditEntry {
  id: number
  threadId?: string
  projectRoot?: string
  at: number
  action: 'approval' | 'policy' | 'rule-added' | 'rule-removed' | 'undo-file' | 'rewind' | 'configuration'
  actor: 'user' | 'policy' | 'system'
  summary: string
  detail?: string
}
/** Spending of one group (a day, a model or a conversation) in the usage ledger. */
export interface ThreadUsageBucket {
  key: string
  label: string
  turns: number
  /** Turns whose provider reported a cost; Codex reports tokens only. */
  pricedTurns: number
  usd: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
}
export interface ThreadUsageSummary {
  scope: 'thread' | 'project' | 'all'
  since: number
  total: ThreadUsageBucket
  byDay: ThreadUsageBucket[]
  byModel: ThreadUsageBucket[]
  byThread: ThreadUsageBucket[]
  /** The conversation's latest turns, newest first; only for the 'thread' scope. */
  turns?: ThreadTurnUsage[]
}
/** One finished turn: what the provider read (the context, sent again on every step), wrote and did. */
export interface ThreadTurnUsage {
  at: number
  model?: string
  /** Input, cache read and cache write tokens: the context the turn sent, summed over its steps. */
  contextTokens: number
  outputTokens: number
  /** Tool calls the turn made; each one is another request with the whole context. Unknown for turns recorded before 1.4. */
  steps?: number
  usd?: number
}
export interface ThreadRequestResponse {
  decision?: 'accept' | 'acceptForSession' | 'decline' | 'cancel'
  answers?: Record<string, string[]>
  content?: Record<string, unknown>
  permissions?: { fileSystem?: unknown; network?: unknown }
  scope?: 'turn' | 'session'
  /** Told to the agent when the request is declined, where the provider supports it. */
  reason?: string
  /** Edited tool input (e.g. `{ command }` after inline editing) merged by providers that support updatedInput. */
  updatedInput?: Record<string, unknown>
  /** OXE-530: an approved plan runs approving each edit (`default`) or accepting them (`acceptEdits`), when offered. */
  planMode?: 'default' | 'acceptEdits'
}

export interface ThreadQueuedInput {
  /** The sentence above as a message code the window translates (C3); the text stays for logs and older clients. */
  messageCode?: import('../messages').MainMessage
  id: string
  operationId?: string
  nativeId?: string
  text: string
  attachmentIds?: string[]
  attachments?: Omit<ThreadAttachment, 'path'>[]
  configuration?: ThreadConfiguration
  /** Set by main when the person's window queued it: the only items that may run a desktop command when they drain. */
  origin?: 'window'
  /** Set when an agent or OXESpace queued it; it keeps its envelope when it drains. */
  author?: MessageAuthor
  createdAt: number
  state: 'queued' | 'sending' | 'failed' | 'unknown'
  error?: string
}

export interface ThreadContextCategory { name: string; tokens: number; kind: 'used' | 'deferred' | 'buffer' | 'free' }
/** What fills the model's context window right now, as reported by the provider. */
/** Accumulated provider-reported cost of a conversation; an estimate, never a bill. */
export interface ThreadCostReport {
  totalUsd: number
  turns: number
  lastTurnUsd?: number
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  updatedAt: number
  /** claude-result: written before 0.17.2, summed running totals; claude-result-step: each turn's own step. */
  source: 'claude-result' | 'claude-result-step' | 'codex-token-usage' | 'antigravity-usage'
}

export interface ThreadContextReport {
  model?: string
  usedTokens: number
  windowTokens: number
  percentage: number
  autoCompactAtTokens?: number
  categories: ThreadContextCategory[]
  capturedAt: number
  source: 'claude-control' | 'codex-token-usage' | 'antigravity-usage'
}

export type PromptCacheBreakReason =
  | 'model-changed'
  | 'mcp-tools-changed'
  | 'configuration-changed'
  | 'prefix-drop'

/** Per-thread prompt cache liveness & prefix-invalidation telemetry (OXE-487). */
export interface ThreadPromptCacheState {
  fingerprint: string
  lastCachedAt: number
  ttlMs: number
  lastCacheReadTokens: number
  lastCacheCreationTokens?: number
  baselineCacheReadTokens: number
  breakReason?: PromptCacheBreakReason
  brokenAt?: number
}

export interface ThreadQueuePause {
  reason: 'interrupted' | 'failed'
  since: number
  turnId?: string
}

/** A tool's evidence, distinct from the current working tree. Patches are loaded separately. */
export interface ThreadFileChange {
  path: string
  previousPath?: string
  kind: 'add' | 'update' | 'delete' | 'rename'
  source: 'native-patch' | 'tool-input' | 'working-tree-observation'
  /** Only native provider patches prove provider authorship. */
  authorship?: 'provider' | 'indeterminate'
  state: 'running' | 'completed' | 'failed' | 'unknown' | 'cancelled'
  additions?: number
  deletions?: number
  artifactId?: string
  truncated?: boolean
  /** Adapter-to-main only; removed before saving or exposing the snapshot. */
  patch?: string
}
export interface ThreadArtifact { id: string; content: string; hash: string; bytes: number; truncated: boolean; source: ThreadFileChange['source'] }
export interface ThreadSubagent {
  threadId: string
  status: 'pending' | 'running' | 'interrupted' | 'completed' | 'failed' | 'closed' | 'not-found' | 'unknown'
  message?: string
}
export interface ThreadTurn { id: string; undoIncomplete?: true; dispatchedAt?: number; acceptedAt?: number; firstTextAt?: number; inputAcknowledged?: boolean; operationId?: string; nativeId?: string; sequence: number; startedAt?: number; completedAt?: number; status: 'running' | 'completed' | 'failed' | 'interrupted'; configuration: ThreadConfiguration; attachmentIds?: string[]; /** Set when the person edited this turn's prompt: the id of the turn that sent the edited text (OXE-167). */ editedInto?: string }

/** A worktree created for one conversation; the record that lets archiving clean it up. */
export interface OwnedThreadWorktree {
  /** Folder of the worktree; also the conversation's root. */
  path: string
  branch: string
  /** The repository checkout it was made from. */
  projectRoot: string
  /** Commit the branch started at, to tell new work from the starting point. */
  baseSha: string
  createdAt: number
  /**
   * What creating it reported (C3, as `GitHubMessageResult.notices`: worktree.createdFrom, git.hooks.skipped,
   * worktree.copyFiles.*, worktree.setup.*). Kept with the conversation, since the dialog closes as it opens.
   */
  notices?: import('../messages').MainMessage[]
  /** OXE-444: structured provisioning report returned when creating the conversation worktree. */
  report?: import('./repo-config').WorktreeProvisionReport
}

/** What the new-conversation dialog may ask for when the conversation gets its own worktree. */
export interface ThreadWorktreeRequestInput {
  branch?: string
  baseRef?: string
  /** The person saw that uncommitted changes in the project are not carried over and went on. */
  allowDirtyBase?: boolean
}

export type ThreadPrState = 'open' | 'merged' | 'closed' | 'draft'

export interface ThreadLinkedPr {
  repo: string
  number: number
  url: string
  title?: string
  state?: ThreadPrState
  additions?: number
  deletions?: number
  fetchedAt?: number
}

export interface ConversationThread {
  nativeHistoryCursor?: { before: number; size: number; identity: string; skipSuffix?: boolean; fingerprint?: string; modifiedAt?: number; claudeLineage?: 'linked' | 'legacy'; claudeParent?: string }
  agentProfileId?: string
  id: string
  workspaceId: string
  projectId: string
  rootPath: string
  /**
   * Set while the provider reports working in another checkout than `rootPath` (a worktree of the same
   * repository, or a directory outside it). Absent when it works in `rootPath`. `rootPath` itself never
   * changes: checkpoints and the provider's own session records are tied to it.
   */
  observedLocation?: import('./agent-hooks').SessionLocation
  /**
   * Set when this conversation was started in a worktree of its own (the "isolated worktree" option).
   * Archiving or deleting the conversation then offers to clean that worktree up.
   */
  ownedWorktree?: OwnedThreadWorktree
  provider: ThreadProvider
  /** Isolated native provider account id bound to this conversation; null or omitted uses the provider default. */
  accountId?: string | null
  nativeSessionId: string | null
  /** Parent native session ID to branch from on the first Claude turn (`--resume <parent> --fork-session --session-id <new>`). */
  forkFromNativeSessionId?: string
  /** One-shot redacted continuation context prepended to the first prompt on a transcript-forked conversation. */
  pendingForkContext?: string
  title: string
  pinned: boolean
  /**
   * T40: pull requests (by number) whose close or merge the person chose to keep this conversation through. Only the
   * window writes it (keepAfterPr); while a number is here, closing that PR never offers to archive the conversation.
   */
  keptAfterPr?: number[]
  /** GitHub PRs created or referenced in this conversation (hydrated lazily for sidebar hover badge). */
  linkedPrs?: ThreadLinkedPr[]
  status: ThreadStatus
  /** Last finished turn, used to distinguish a new idle thread from completed work in navigation. */
  lastTurnStatus?: ThreadTurn['status']
  /** Failure code of the last failed turn, so the sidebar row can name why it failed (OXE-166). */
  lastFailureCode?: ThreadFailure['code']
  /**
   * Background tasks (shells, agents) the provider reported as started and not yet finished, so lists that
   * do not read the events still know the conversation is busy after its turn ended.
   */
  background?: { running: number; since: number; signals?: number[]; unconfirmed?: boolean }
  createdAt: number
  updatedAt: number
  /** A native interactive CLI exclusively owns this conversation until it exits. */
  cliActive?: boolean
  cliNotice?: string
  model?: string
  reasoningEffort?: string
  /** Ordered models to move to when the provider refuses a turn before it did any work (see provider-failover). At most 8. */
  backupModels?: ThreadModelChoice[]
  /** Set while the conversation runs on a backup model, and the failures that led there. */
  failover?: ThreadFailoverState
  access?: ThreadConfiguration['access']
  networkAccess?: boolean
  approvalPolicy?: ThreadConfiguration['approvalPolicy']
  /** `acceptEdits` (Claude): file edits in the project are approved without asking. `ask`: read-only Q&A mode. */
  mode?: 'default' | 'plan' | 'acceptEdits' | 'ask'
  /** Active custom agent id from `.oxe/agents` or `.github/agents`. */
  customAgentId?: string
  hooksEnabled?: boolean
  disabledMcpTools?: string[]
  configurationRevision?: number
  pendingConfiguration?: ThreadConfiguration
  archived?: boolean
  /** OXE-170: on a parallel chat, the id of its session's main chat; absent on a main chat (every older conversation). The sections list reads it too (a child follows its parent's section). */
  parentThreadId?: string
  /** OXE-170: a parallel chat's place in its session, in the order of creation. */
  childOrder?: number
  /** OXE-170: on a main chat, the chat of its session the window shows; absent means the main chat. */
  openChatId?: string
  generation?: number
  queue?: ThreadQueuedInput[]
  /** Set when a turn ended without completing while input was queued; the next item waits for the user. */
  queuePause?: ThreadQueuePause
  /** The model the provider said the session runs when it last started; what the model chip shows for "default". */
  sessionModel?: string
  /** Latest context-window report; never part of the timeline. */
  contextReport?: ThreadContextReport
  /** Running cost estimate; never part of the timeline. */
  costReport?: ThreadCostReport
  /** Prompt-cache TTL & prefix-break telemetry; never part of the timeline (OXE-487). */
  promptCache?: ThreadPromptCacheState
  /** MCP servers the provider reported when its session started. */
  mcpServers?: { servers: ThreadMcpServerStatus[]; checkedAt: number }
  capabilities?: ThreadCapabilityManifest
  connection?: ThreadConnectionStatus
  providerObservation?: ThreadProviderObservation
}

export interface ThreadProviderObservation {
  /** The sentence above as a message code the window translates (C3); the text stays for logs and older clients. */
  messageCode?: import('../messages').MainMessage
  state: 'running' | 'awaiting-input' | 'completed' | 'interrupted' | 'failed' | 'idle' | 'unknown'
  observedAt: number
  source: 'codex-app-server' | 'unavailable'
  nativeTurnId?: string
  detail: string
}

export type ThreadEvent =
  | { type: 'continuation-started'; id: string; at: number }
  | { type: 'session'; nativeSessionId: string; mcpServers?: ThreadMcpServerStatus[]; /** The model the provider says this session runs. */ model?: string }
  /** Transport liveness only; the orchestrator updates metadata without saving a timeline row. */
  | { type: 'native-signal'; at: number }
  /** Metadata only: stored on the thread, never added to the timeline. */
  | { type: 'context-usage'; report: ThreadContextReport }
  /** Metadata only: one turn's reported cost, folded into the thread's running total. */
  /**
   * Metadata only: the directory the provider reports the session working in (Claude's init `cwd`, a
   * worktree it entered, Codex's command `cwd`). The orchestrator checks it before storing it.
   */
  | { type: 'location'; cwd: string }
  | { type: 'turn-cost'; usd?: number; inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheCreationTokens?: number }
  | { type: 'connection-closed'; at: number }
  | { type: 'turn-accepted'; nativeTurnId: string; at: number }
  | { type: 'activity'; id: string; phase: 'preparing' | 'connecting' | 'reasoning' | 'responding'; at: number; summary?: string }
  | { type: 'message'; id: string; role: 'user' | 'assistant'; text: string; phase?: 'steer' | 'intermediate' | 'final'; turnId?: string; textTruncated?: boolean; originalLength?: number; historicalQuestions?: { title: string; options: string[] | null }[]; attachments?: Omit<ThreadAttachment, 'path'>[]; context?: { path: string; bytes: number; truncated?: boolean }[]; brief?: string; /** Set when the prompt came from Run plan (OXE-167). */ origin?: 'execute-plan'; /** Set when an agent or OXESpace wrote it, not the person. */ author?: MessageAuthor }
  | { type: 'delta'; id: string; text: string; originalLength?: number; offset?: number }
  /** The agent's visible reasoning (Claude thinking, Codex summaries), re-emitted whole as it grows. */
  | { type: 'reasoning'; id: string; text: string; startedAt: number; completedAt?: number }
  | { type: 'tool'; id: string; name: string; reconcileOnly?: boolean; agentId?: string; attempt?: number; state: 'running' | 'completed' | 'failed' | 'unknown' | 'cancelled'; detail: string; output?: string; outputTruncated?: boolean; evidenceRedactions?: number; exitCode?: number; startedAt?: number; completedAt?: number; turnId?: string; files?: ThreadFileChange[]; /** Set when the app closed while this ran; the effect may or may not have happened. */ interrupted?: boolean; interruptedHandled?: 'continued' | 'dismissed' }
  | { type: 'subagent'; id: string; action: string; state: 'running' | 'completed' | 'failed' | 'interrupted' | 'unknown'; senderThreadId?: string; receiverThreadIds: string[]; agents: ThreadSubagent[]; prompt?: string; model?: string; reasoningEffort?: string; startedAt?: number; completedAt?: number; signalAt?: number; turnId?: string }
  | { type: 'approval'; id: string; title: string; detail: string }
  | { type: 'approval-resolved'; id: string }
  | { type: 'request'; id: string; request: ThreadRequest }
  | { type: 'request-resolved'; id: string; state: ThreadRequest['state']; resolution?: ThreadRequestResolution; resolvedAt?: number }
  | { type: 'queue'; id: string; item: ThreadQueuedInput }
  | { type: 'model-picker'; id: string; models: ThreadModel[]; selectedModel?: string; selectedEffort?: string }
  | { type: 'configuration'; model?: string; reasoningEffort?: string; access?: ThreadConfiguration['access']; networkAccess?: boolean; approvalPolicy?: ThreadConfiguration['approvalPolicy']; hooksEnabled?: boolean; mode?: ThreadConfiguration['mode']; confirmed?: boolean }
  | { type: 'turn-diff'; id: string; turnId: string; files: ThreadFileChange[] }
  | { type: 'plan'; id: string; turnId?: string; explanation?: string; revision?: number; steps: { id?: string; label: string; status: 'pending' | 'inProgress' | 'completed' | 'blocked' | 'skipped' | 'failed' }[] }
  | { type: 'cli-command'; id: string; command: string }
  | { type: 'completed'; turnId?: string; status: 'completed' | 'interrupted' | 'failed'; error?: string; errorCode?: ThreadFailure['code']; failure?: ThreadFailure }
  | { type: 'failure-details'; id: string; usage?: ThreadUsage; usageUnavailable?: boolean }
  /** F4 A15: a place's branch moved under the conversation; saved once per change. `by` is a hint, never certain. */
  | { type: 'place-drift'; placeId: string; from: import('./thread-places').ThreadPlaceHead; to: import('./thread-places').ThreadPlaceHead; by: { kind: 'pane'; id: string; title: string }[]; certain: false; seenAt: number }

export interface ConversationCapabilities {
  resume: boolean
  approvals: boolean
  attachments: boolean
  modelSelection: boolean
  questions?: boolean
  permissions?: boolean
  elicitation?: boolean
  queue?: boolean
  steering?: boolean
  redirectsTurn?: boolean
  artifacts?: boolean
  compact?: boolean
  localQueueOnly?: boolean
  /** Kept in the live adapter only. Never restore executable commands from the saved conversation. */
  sessionCommands?: readonly string[]
  commandRevision?: string
  nativeSessions?: boolean
  /** Legacy per-task stop operation. A tracking-only stop cannot cancel provider work. */
  stopTasks?: boolean
  taskStopScope?: 'tracking' | 'native'
}

export interface ConversationProtocolEvidence {
  transport: string
  protocolVersion?: string
  providerVersion?: string
  verified: 'fixture' | 'native' | 'pilot'
}

export interface AgentConversationAdapter {
  readonly capabilities: ConversationCapabilities
  readonly evidence: ConversationProtocolEvidence
  readonly closed?: boolean
  canReuse?(): boolean | Promise<boolean>
  /** True while the adapter awaits a reactive wakeup (scheduled timer or async subagent) and must not be idle-suspended. */
  hasPendingBackground?(now?: number): boolean
  start(context: { rootPath: string; nativeSessionId: string | null } & ThreadConfiguration, emit: (event: ThreadEvent) => void): Promise<void>
  configure?(configuration: ThreadConfiguration): Promise<void>
  command?(name: string, argument: string): Promise<ThreadCommandResult>
  observe?(nativeTurnId?: string): Promise<ThreadProviderObservation>
  /** Synchronously persist a confirmed recovery before releasing local ownership. */
  commitRecoveredTurn?(nativeTurnId: string, state: 'completed' | 'failed', commit: () => void): boolean
  send(text: string, skill?: ThreadAgentInput['skill'], attachments?: ThreadAttachment[]): Promise<void>
  steer?(text: string, attachments?: ThreadAttachment[]): Promise<void>
  enqueue?(item: ThreadQueuedInput, attachments?: ThreadAttachment[]): Promise<string | undefined>
  startQueued?(nativeId?: string): Promise<void>
  updateQueued?(nativeId: string, item: ThreadQueuedInput, attachments?: ThreadAttachment[]): Promise<void>
  deleteQueued?(nativeId: string): Promise<void>
  reorderQueued?(nativeIds: string[]): Promise<void>
  /** Ask the provider what fills the context window. Resolves null when unavailable. */
  contextUsage?(): Promise<ThreadContextReport | null>
  /** Stops one provider background task (a shell or agent the session started). */
  stopTask?(taskId: string): Promise<void>
  interrupt(): Promise<void>
  approve(requestId: string, decision: 'accept' | 'decline'): Promise<void>
  respondRequest?(requestId: string, response: ThreadRequestResponse): Promise<void>
  dispose(): Promise<void>
}

export interface ThreadSnapshot {
  thread: ConversationThread
  events: ThreadEvent[]
  /** Actionable requests remain available independently of paginated history. */
  pendingRequests?: ThreadRequest[]
  turns?: ThreadTurn[]
  /** v1 carries recent turns plus owners referenced by the loaded events. Match patches by ID. */
  turnWindow?: 1
  /** Delivery state by user-message id (turn or queued item id). Absent for imported history. */
  deliveries?: Record<string, ThreadDelivery>
  page?: { before?: number; hasMore: boolean; total: number; /** Persisted live events; the window's tail maps to seq live-n..live-1. */ live?: number }
  /** Cursor for readSince. The epoch changes when history is truncated or re-based. */
  sync?: ThreadSyncCursor
}

export interface ThreadSyncCursor {
  epoch: string
  revision: number
  /** Renderer holds a complete vector or a negotiated ID-based window at this revision. */
  turnPatches?: true
}

export type ThreadDelta =
  | { ok: true; epoch: string; revision: number; live: number; thread: ConversationThread; events: { seq: number; event: ThreadEvent }[]; turns: ThreadTurn[]; turnsFromRevision?: number; deliveries: Record<string, ThreadDelivery>; pendingRequests: ThreadRequest[] }
  | { ok: false; reset: 'epoch' | 'unknown' | 'limit' }

export interface ThreadHistoryPage { events: ThreadEvent[]; turns?: ThreadTurn[]; epoch?: string; before?: number; hasMore: boolean; total: number }

export interface ThreadProjectSummary {
  projectId: string
  displayName: string
  identityLabel: string
  hidden: boolean
  contexts: { rootPath: string; label: string }[]
}

export interface ThreadProjectCatalog {
  projects: ThreadProjectSummary[]
  unavailable: string[]
}

/**
 * One request still waiting for a person: enough to point at it and, for a plain permission, to answer it once. It
 * carries the command an approval would run and the permission rules' verdict (OXE-166, the sidebar's mini card), never
 * the tool's other arguments. Desktop IPC only; the phone's protocol does not read it.
 */
export interface ThreadPendingRequestSummary {
  threadId: string
  workspaceId: string
  threadTitle: string
  requestId: string
  kind: ThreadRequest['kind']
  title: string
  createdAt: number
  /** The conversation generation the request belongs to; an answer must name it (`respondPending`). */
  generation: number
  /** F7 impact summary when main assessed the request; absent otherwise. */
  impact?: { risk: ThreadRequestImpactRisk; reversible: boolean }
  /** The command an approval would run, when the provider said. */
  command?: string
  /** What OXESpace's permission rules said: the verdict, its risk and level, and whether it is guarded. */
  policy?: Pick<ThreadRequestPolicy, 'decision' | 'risk' | 'level' | 'guarded'>
}

/** An answer to a request listed by `pendingRequestsAll`, from any window or device. */
export interface ThreadPendingResponseInput {
  threadId: string
  requestId: string
  generation: number
  response: ThreadRequestResponse
}

/** Why an answer was refused; each is also a message code (`thread.request.<reason>`, C3). */
export const THREAD_PENDING_REFUSALS = ['notPending', 'staleGeneration', 'alreadyResponding', 'unanswered', 'guardedDecision'] as const
export type ThreadPendingRefusal = typeof THREAD_PENDING_REFUSALS[number]

/** The first answer for a generation wins; a repeated, late or stale one is refused, never applied twice. */
export type ThreadPendingResponseResult =
  | { ok: true; threadId: string; requestId: string; resolution: ThreadRequestResolution }
  | { ok: false; refusal: ThreadPendingRefusal; message: import('../messages').MainMessage }

/** How a side chat attaches to context: native session fork/copy, ephemeral conversation brief, or OxeCode terminal screen. */
export type ThreadSideMode = 'native-fork' | 'ephemeral-context' | 'terminal-context'

/** Optional parameters when opening a side chat (OXE-466): cross-provider override or OxeCode terminal ScreenMirror source. */
export interface ThreadSideOpenOptions {
  provider?: ThreadProvider
  model?: string
  /** Optional utility model preference (`''`/`'auto'` = fast default, `'primary'` = primary model, or explicit model id; OXE-487). */
  utilityModel?: string
  source?: 'thread' | 'terminal'
  paneId?: string
  workspaceId?: string
  rootPath?: string
}

/**
 * A side chat (B1.2, OXE-466): an ephemeral read-only copy or context-briefed session to ask about a conversation or
 * active terminal without changing it. It never writes to the main conversation, PTY or database, and is thrown away
 * when closed, when the main conversation closes, and when the app quits.
 */
export interface ThreadSideChat {
  sideId: string
  threadId: string
  provider: ThreadProvider
  readOnly: true
  mode?: ThreadSideMode
  source?: 'thread' | 'terminal'
  sourceProvider?: ThreadProvider
  paneId?: string
  /** Effective model started for this side chat, when explicitly routed (OXE-487). */
  model?: string
  /** True when the utility model failed and side chat gracefully fell back to the primary model (OXE-487). */
  utilityModelFallback?: boolean
}

/** What a side chat sends to the window: the same events a conversation shows, usage included so its cost is visible. */
export interface ThreadSideEvent { sideId: string; event: ThreadEvent }
/** OXE-520: streamed text of an assistant message, `at` characters into it as main has it. */
export interface ThreadStreamChunk { id: string; at: number; text: string }
/** owner binds this entire frame to the generation and local turn at enqueue time. */
export interface ThreadStreamEvent { threadId: string; owner?: string; chunks: ThreadStreamChunk[]; sentAt?: number }

/** Opening refused: the provider cannot fork its session, or the conversation has no native session yet. */
export type ThreadSideOpenResult = { ok: true; side: ThreadSideChat } | { ok: false; message: import('../messages').MainMessage }

export interface ThreadApi {
  artifact?(id: string, artifactId: string): Promise<ThreadArtifact>
  exportDraft?(text: string): Promise<'saved' | 'cancelled' | 'exists' | 'too-large'>
  exportPortable?(id: string): Promise<string | null>
  importPortable?(id: string): Promise<ThreadSnapshot | null>
  projectDiff?(id: string): Promise<import('./git').GitDiff>
  models?(id: string, refresh?: boolean): Promise<ThreadModelCatalog>
  providerModels?(provider: ThreadProvider, rootPath?: string, refresh?: boolean): Promise<ThreadModelCatalog>
  configure?(id: string, configuration: ThreadConfiguration, revision: number): Promise<ThreadSnapshot>
  /** Ordered backup models (at most 8); an empty list turns automatic failover off for the conversation. */
  setBackupModels?(id: string, backups: ThreadModelChoice[]): Promise<ThreadSnapshot>
  command?(id: string, text: string): Promise<ThreadCommandResult>
  recover?(id: string): Promise<void>
  observe?(id: string, interruptedReference?: string): Promise<ThreadProviderObservation>
  commands(id: string, forceRefresh?: boolean): Promise<ThreadCommandCatalog>
  /** Read-only discovery of custom agents in `.oxe/agents`, `.github/agents`, `.claude/agents`, and `~/.oxe/agents`. */
  listCustomAgents?(rootPath: string): Promise<CustomAgentDefinition[]>
  projects(): Promise<ThreadProjectCatalog>
  addProject(rootPath: string): Promise<ThreadProjectSummary>
  relinkProject(projectId: string, rootPath: string): Promise<ThreadProjectSummary>
  setProjectHidden(projectId: string, hidden: boolean): Promise<void>
  list(ids?: string[]): Promise<ConversationThread[]>
  runningForClose?(): Promise<Pick<ConversationThread, 'id' | 'title'>[]>
  /** Requests still pending in every conversation that waits for approval. Read-only. */
  pendingRequestsAll?(): Promise<ThreadPendingRequestSummary[]>
  /** Side chat (B1.2, OXE-466): open a read-only copy or ephemeral session, send to it, close it. Nothing reaches the main conversation. */
  sideOpen?(id: string, options?: ThreadSideOpenOptions): Promise<ThreadSideOpenResult>
  sideSend?(sideId: string, text: string): Promise<void>
  sideClose?(sideId: string): Promise<void>
  onSideEvent?(listener: (event: ThreadSideEvent) => void): () => void
  /** Answers one of those requests by id and generation. Approvals stay with the person: never an MCP tool. */
  respondPending?(input: ThreadPendingResponseInput): Promise<ThreadPendingResponseResult>
  /**
   * With `worktree`, a new branch is created in its own worktree next to the repository and the conversation
   * starts there. Refusals carry a cause the dialog can show (branch exists, invalid base…).
   */
  create(input: { projectId: string; rootPath?: string; provider: ThreadProvider; access?: ThreadConfiguration['access']; accountId?: string | null; worktree?: ThreadWorktreeRequestInput }): Promise<ThreadSnapshot>
  read(id: string, turnWindow?: 1): Promise<ThreadSnapshot>
  history?(id: string, before?: number, limit?: number, turnWindow?: 1): Promise<ThreadHistoryPage>
  attach?(id: string, input: { name: string; mimeType: ThreadAttachment['mimeType']; data: ArrayBuffer }): Promise<ThreadAttachment>
  removeAttachment?(id: string, attachmentId: string): Promise<void>
  /** Text nobody vouches for (a resend, a retry, a programmatic send): it never runs as a desktop command. */
  send(id: string, text: string, attachmentIds?: string[]): Promise<void>
  sendReview?(id: string, text: string, request: import('../threadReview').ThreadReviewRequest): Promise<import('../threadReview').ReviewReceipt>
  steer?(id: string, text: string, attachmentIds?: string[]): Promise<void>
  /** Only for text the person just typed: it may run a desktop command. See tests/unit/thread-send-callers.test.ts. */
  sendTyped?(id: string, text: string, attachmentIds?: string[]): Promise<void>
  steerTyped?(id: string, text: string, attachmentIds?: string[]): Promise<void>
  updateQueued?(id: string, itemId: string, text: string): Promise<void>
  deleteQueued?(id: string, itemId: string, preserveAttachments?: boolean): Promise<void>
  reorderQueued?(id: string, itemIds: string[]): Promise<void>
  contextUsage?(id: string): Promise<ThreadContextReport | null>
  stopTask?(id: string, taskId: string): Promise<void>
  turnFiles?(id: string, turnId: string): Promise<ThreadTurnFileStatus[]>
  turnsFiles?(id: string, turnIds: string[]): Promise<Record<string, ThreadTurnFileStatus[]>>
  undoTurnFile?(id: string, turnId: string, path: string): Promise<void>
  turnFileHunks?(id: string, turnId: string, path: string): Promise<ThreadFileHunk[]>
  undoTurnHunk?(id: string, turnId: string, path: string, hunkId: string): Promise<void>
  /** F13: the sections of a conversation workspace (a conversation's `workspaceId`, e.g. `thread:<project id>`). */
  sections?(workspaceId: string): Promise<import('./thread-sections').ThreadSections>
  /** F13: replaces the whole state; returns what was stored, or a C3 refusal that stored nothing. */
  saveSections?(workspaceId: string, state: import('./thread-sections').ThreadSections): Promise<import('./thread-sections').ThreadSectionsSaveResult>
  /** OXE-170: every session (a main chat and its parallel chats), archived ones too. The person's window only. */
  sessions?(): Promise<import('./thread-session').SessionView[]>
  /** OXE-170: one session, by its main chat's id. */
  session?(sessionId: string): Promise<import('./thread-session').SessionView>
  /** OXE-170: a parallel chat in the session's folder or worktree, with any installed agent; the checkout never changes. */
  createChat?(sessionId: string, input: { provider: ThreadProvider }): Promise<ThreadSnapshot>
  /** OXE-170: records the chat the window shows; returns the session with it open. */
  openChat?(sessionId: string, chatId: string): Promise<import('./thread-session').SessionView>
  permissionRules?(id: string): Promise<ThreadPermissionRule[]>
  addPermissionRule?(id: string, rule: { kind: ThreadPermissionRule['kind']; pattern: string; decision: ThreadPermissionRule['decision']; scope: 'project' | 'global' }): Promise<ThreadPermissionRule>
  removePermissionRule?(id: string, ruleId: string): Promise<void>
  auditLog?(id: string, options?: { scope?: 'thread' | 'project'; before?: number; limit?: number }): Promise<ThreadAuditEntry[]>
  debugEvents?(id: string, options?: { filter?: string; before?: number; limit?: number }): Promise<ThreadDebugPage>
  /** Whether commands on the built-in read-only list are approved without asking. */
  autoApproveReads?(): Promise<boolean>
  setAutoApproveReads?(enabled: boolean): Promise<boolean>
  /** Minutes without activity after which a conversation's agent process is closed; 0 never closes it. */
  idleSuspendMinutes?(): Promise<number>
  setIdleSuspendMinutes?(minutes: number): Promise<number>
  /** B4: how a provider's accounts share the work (off by default). */
  accountPool?(): Promise<AccountPoolStrategy>
  setAccountPool?(strategy: AccountPoolStrategy): Promise<AccountPoolStrategy>
  /** Whether Claude conversations request artifact tools. Defaults on for eligible connections. */
  claudeArtifacts?(): Promise<boolean>
  setClaudeArtifacts?(enabled: boolean): Promise<boolean>
  /** The access a conversation the person creates starts with (Settings > Agents). */
  newConversationAccess?(): Promise<NonNullable<ThreadConfiguration['access']>>
  setNewConversationAccess?(access: NonNullable<ThreadConfiguration['access']>): Promise<NonNullable<ThreadConfiguration['access']>>
  /** What Thread would do with a command, using the real analysis and no saved rules. */
  shellCheck?(command: string): Promise<ThreadShellCheck>
  usageSummary?(id: string, options?: { scope?: 'thread' | 'project' | 'all'; days?: number }): Promise<ThreadUsageSummary>
  workRuns?(id: string): Promise<import('./work').WorkRun[]>
  cancelWork?(id: string, runId: string): Promise<import('./work').WorkRun>
  /** Sends a finished turn's prompt again, after undoing that turn's file changes when `restoreFiles` is set. */
  retryTurn?(id: string, turnId: string, options?: { restoreFiles?: boolean }): Promise<{ restoredFiles: number }>
  /** Edits the latest prompt (OXE-167): the edited text as the next turn; the edited turn gets `editedInto`. */
  editPrompt?(id: string, turnId: string, text: string, options?: { restoreFiles?: boolean }): Promise<{ restoredFiles: number }>
  /** Runs the plan of the latest Plan turn (OXE-167): Plan → Agent, then the run text as the next turn. */
  executePlan?(id: string, turnId: string): Promise<void>
  readSince?(id: string, cursor: ThreadSyncCursor): Promise<ThreadDelta>
  resumeQueue?(id: string): Promise<void>
  sendQueuedNow?(id: string, itemId: string): Promise<void>
  interrupt(id: string): Promise<void>
  approve(id: string, requestId: string, decision: 'accept' | 'decline'): Promise<void>
  respond?(id: string, requestId: string, response: ThreadRequestResponse): Promise<void>
  pin(id: string, pinned: boolean): Promise<void>
  /** T40: the person keeps this conversation although its pull request `prNumber` closed or merged (see keptAfterPr). */
  keepAfterPr?(id: string, prNumber: number): Promise<void>
  clearArchived?(projectId?: string): Promise<{ deleted: number }>
  /** Hydrates linked GitHub PR summaries (title, state, additions/deletions) in batch for sidebar hover cards. */
  prSummaries?(threadIds?: string[]): Promise<Record<string, ThreadLinkedPr[]>>
  /** What Git says about the worktree this conversation was started in; null when it has none. */
  worktreeInspect?(id: string): Promise<import('../threadWorktree').ThreadWorktreeInspection | null>
  /** Archives or deletes the conversation, then cleans up its worktree as the choice allows. */
  worktreeFinish?(id: string, action: import('../threadWorktree').ThreadWorktreeFinishAction, choice: import('../threadWorktree').ThreadWorktreeChoice): Promise<import('../threadWorktree').ThreadWorktreeFinishResult>
  /** F4 places (CR-F4-7, ccr-f4-places-pr.md §Contract): where this conversation worked, from tool evidence (A13). */
  places?(id: string): Promise<import('./thread-places').ThreadPlaces>
  /** A14: one place's changes against its own base; an outside folder lists what was written. */
  placeDiff?(id: string, placeId: string): Promise<import('./thread-places').ThreadPlaceDiff>
  /** A17: one file of a place from tool evidence, read only. The person's window only: never an MCP tool. */
  placeRead?(id: string, placeId: string, relativePath: string): Promise<import('./thread-places').ThreadPlaceReadResult>
  /** A16: where a path the conversation named opens; `turnId` picks that turn's cwd, the default is the newest turn. */
  resolvePath?(id: string, raw: string, at?: { turnId?: string }): Promise<import('./thread-places').ThreadPathResolution>
  /** A15: Switch back, Follow or Dismiss a branch drift. Person-only. */
  placeDriftAnswer?(id: string, placeId: string, answer: import('./thread-places').ThreadPlaceDriftAnswer): Promise<{ ok: true; place: import('./thread-places').ThreadPlace } | { ok: false; refusal: import('../messages').MainMessage }>
  /** A14 Undo / Restore / Discard: person-only, audited per attempt; main refuses an unconfirmed discard. */
  placeUndo?(id: string, placeId: string, input: import('./thread-places').ThreadPlaceUndoInput): Promise<import('./thread-places').ThreadPlaceUndoResult>
  placeRestore?(id: string, restoreToken: string): Promise<import('./thread-places').ThreadPlaceActionResult>
  placeDiscard?(id: string, placeId: string, input: { confirmed?: boolean }): Promise<import('./thread-places').ThreadPlaceActionResult>
  /** A18: panes whose newest known cwd is in one of this conversation's places. */
  panes?(id: string): Promise<import('./thread-places').ThreadPane[]>
  /** A54: files this conversation and another one both wrote and left dirty in the same checkout. */
  collisions?(id: string): Promise<import('./thread-places').ThreadCollision[]>
  /** AG-07 (OXE-189): running conversations and Code panes with write access in `rootPath`. */
  activeWriters?(rootPath: string): Promise<import('./thread-places').ThreadActiveWriter[]>
  /** FE-P9: the Pull request tab's summary of what the agent did. */
  agentSummary?(id: string): Promise<import('./thread-places').ThreadAgentSummary | null>
  /** Main pushes thread:places-changed when a conversation's places, drift or writes change. */
  onPlacesChanged?(listener: (event: { threadId: string }) => void): () => void
  onChanged(listener: (value: { threadId: string }) => void): () => void
  setStreamTargets?(targets: { id: string; workspaceId: string }[]): Promise<void>
  /** OXE-520: main pushes thread:stream within a frame of a provider's text, ahead of the batched thread:changed. */
  onStream?(listener: (event: ThreadStreamEvent) => void): () => void
}

/** One file changed by a turn, against the working tree now. */
/** `path` is relative to `root`, the checkout the turn changed (absent from older builds). */
export interface ThreadTurnFileStatus {
  path: string; root?: string; state: 'pending' | 'reverted' | 'modified'; preExists: boolean; postExists: boolean
  /** Lines this turn added and removed, for a text file still as the turn left it. */
  additions?: number; deletions?: number
}

export interface ThreadCliState {
  running: boolean
  nativeSessionId: string | null
  pendingCommand?: string
}
