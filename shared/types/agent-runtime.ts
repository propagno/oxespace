import type { ThreadProvider } from './thread'

export type AgentRuntimeTarget =
  | { kind: 'direct'; conversationId: string }
  | { kind: 'channelMember'; channelId: string; agentId: string }

export interface AgentRuntimeChoice {
  provider: ThreadProvider
  accountRef: string | null
  model?: string
  effort?: string
  profileId?: string
}

export interface AgentRuntimeState {
  target: AgentRuntimeTarget
  revision: number
  active: AgentRuntimeChoice
  pending?: AgentRuntimeChoice
  pendingOperationId?: string
  phase: 'ready' | 'afterTurn' | 'needsConsent' | 'applying' | 'blocked' | 'outcomeUnknown'
  reason?: string
  activeTurnId?: string
  context?: { sourceCount: number; truncated: boolean; characters: number }
}

export interface AgentSwitchCommand {
  target: AgentRuntimeTarget
  expectedRevision: number
  operationId: string
}
export interface AgentSwitchRequest extends AgentSwitchCommand {
  choice: AgentRuntimeChoice
  previewId: string
  consent: boolean
}
export interface AgentSwitchPreview {
  previewId: string
  revision: number
  disclosure: string[]
  requiresConsent: boolean
  context?: AgentRuntimeState['context']
}
export interface AgentRuntimeOption {
  choice: AgentRuntimeChoice
  label: string
  enabled: boolean
  reason?: string
}
export interface AgentRuntimeApi {
  getRuntime(target: AgentRuntimeTarget): Promise<AgentRuntimeState>
  listChoices(target: AgentRuntimeTarget): Promise<AgentRuntimeOption[]>
  previewSwitch(target: AgentRuntimeTarget, choice: AgentRuntimeChoice): Promise<AgentSwitchPreview>
  requestSwitch(input: AgentSwitchRequest): Promise<AgentRuntimeState>
  cancelSwitch(input: AgentSwitchCommand & { pendingOperationId: string }): Promise<AgentRuntimeState>
}
