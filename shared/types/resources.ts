export type ResourceKind = 'app' | 'daemon' | 'terminal' | 'agent' | 'mcp' | 'job' | 'instance' | 'other'

export interface ResourceTotals {
  processes: number
  memoryBytes: number
  cpuPercent: number
  readBps: number
  writeBps: number
}

export interface ResourceGroup extends ResourceTotals {
  kind: ResourceKind
  rootPid: number
  provider?: string
  threadId?: string
  workspaceId?: string
  jobId?: string
  paneId?: string
  pids: number[]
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
