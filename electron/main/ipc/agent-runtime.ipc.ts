import { ipcMain } from 'electron'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import type { AgentRuntimeTarget, AgentRuntimeChoice, AgentSwitchCommand } from '../../../shared/types/agent-runtime'
import type { ThreadManager } from '../services/conversation/thread-manager'

function record(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw Error('agent.invalidInput')
  return value as Record<string, unknown>
}
function key(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\x00-\x1f\x7f]/.test(value)) throw Error('agent.invalidId')
  return value
}
export function runtimeTarget(raw: unknown): AgentRuntimeTarget {
  const v = record(raw, ['kind', 'conversationId', 'channelId', 'agentId'])
  if (v.kind === 'direct' && !('channelId' in v || 'agentId' in v)) return { kind: 'direct', conversationId: key(v.conversationId) }
  if (v.kind === 'channelMember' && !('conversationId' in v)) return { kind: 'channelMember', channelId: key(v.channelId), agentId: key(v.agentId) }
  throw Error('agent.invalidTarget')
}
export function parseChoice(raw: unknown): AgentRuntimeChoice {
  const v = record(raw, ['provider', 'accountRef', 'model', 'effort', 'profileId'])
  if (v.provider !== 'codex' && v.provider !== 'claude' && v.provider !== 'antigravity') throw Error('agent.invalidProvider')
  return { provider: v.provider, accountRef: v.accountRef === null ? null : key(v.accountRef),
    model: v.model === undefined ? undefined : key(v.model), effort: v.effort === undefined ? undefined : key(v.effort),
    profileId: v.profileId === undefined ? undefined : key(v.profileId) }
}
function command(v: Record<string, unknown>): AgentSwitchCommand {
  if (typeof v.expectedRevision !== 'number' || !Number.isSafeInteger(v.expectedRevision) || v.expectedRevision < 0) throw Error('agent.invalidRevision')
  return { target: runtimeTarget(v.target), operationId: key(v.operationId), expectedRevision: v.expectedRevision }
}

export function registerAgentRuntimeIpc(manager: Promise<ThreadManager>): void {
  const base = ['target', 'operationId', 'expectedRevision']
  ipcMain.handle(IPC_CHANNELS.agentRuntime.getRuntime, async (_, target: unknown) => (await manager).agentRuntime.get(runtimeTarget(target)))
  ipcMain.handle(IPC_CHANNELS.agentRuntime.listChoices, async (_, target: unknown) => (await manager).agentRuntime.choices(runtimeTarget(target)))
  ipcMain.handle(IPC_CHANNELS.agentRuntime.previewSwitch, async (event, target: unknown, choice: unknown) =>
    (await manager).previewAgentSwitch(runtimeTarget(target), parseChoice(choice), event.sender.id))
  ipcMain.handle(IPC_CHANNELS.agentRuntime.requestSwitch, async (event, input: unknown) => {
    const v = record(input, [...base, 'choice', 'previewId', 'consent'])
    if (typeof v.consent !== 'boolean') throw Error('agent.invalidConsent')
    return (await manager).requestAgentSwitch({ ...command(v), choice: parseChoice(v.choice), previewId: key(v.previewId), consent: v.consent }, event.sender.id)
  })
  ipcMain.handle(IPC_CHANNELS.agentRuntime.cancelSwitch, async (_, input: unknown) => {
    const v = record(input, [...base, 'pendingOperationId'])
    return (await manager).cancelAgentSwitch({ ...command(v), pendingOperationId: key(v.pendingOperationId) })
  })
}
