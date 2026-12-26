export type ResourceKind = 'app' | 'daemon' | 'terminal' | 'agent' | 'mcp' | 'job' | 'instance' | 'other'

export interface ResourceTotals {
  processes: number
  memoryBytes: number
  /** Omitted when any included process lacks the corresponding counter. */
  privateResidentBytes?: number
  privateCommitBytes?: number
  /** Linux diagnostics. Totals require full coverage. Timestamp is the oldest contributing reading. */
  pssBytes?: number
  swapPssBytes?: number
  pssProcesses?: number
  pssSampledAt?: number
  cpuPercent: number
  readBps: number
  writeBps: number
}

export const IDLE_REASONS = ['disabled', 'recent', 'starting', 'running', 'approval', 'queue', 'request', 'cli', 'background', 'subagent', 'grant', 'finalizing', 'configuring', 'observing', 'unavailable', 'closing', 'eligible', 'stopping'] as const
export type IdleReason = typeof IDLE_REASONS[number]

// Hints within the owning agent group. Never add these to its totals or use them for process control.
export const AGENT_PROCESS_ROLES = ['provider', 'shell', 'consoleHost', 'packageManager', 'node', 'compiler', 'browser',
  'mcpOxeSpace', 'mcpPlaywright', 'mcpAzureDevOps', 'mcpRelay', 'unknown'] as const
export type AgentProcessRole = typeof AGENT_PROCESS_ROLES[number]

export interface ResourceGroup extends ResourceTotals {
  kind: ResourceKind
  rootPid: number
  provider?: string
  threadId?: string
  workspaceId?: string
  jobId?: string
  paneId?: string
  pids: number[]
  /** Live PTY owned by the daemon without a matching local pane. Display only. */
  detachedTerminal?: { startedAt?: number }
  idleReason?: IdleReason
  agentRoles?: Array<ResourceTotals & { role: AgentProcessRole }>
}

export interface ResourceSnapshot extends ResourceTotals {
  at: number
  partial: boolean
  warming: boolean
  ioAvailable: boolean
  groups: ResourceGroup[]
  availableMemory: number
  systemMemory: number
}
