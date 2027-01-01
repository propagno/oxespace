import type { ChannelAccessMode } from '../../../../shared/types/channel'
import type { ThreadProvider } from '../../../../shared/types/thread'
import type { ChannelService } from './channel-application.service'

/**
 * The running channel service, for the MCP tools (they live outside the bootstrap that builds it). Null while the
 * beta is off or before start, and the tools then refuse.
 */
let current: ChannelService | null = null
export function setChannelService(value: ChannelService | null): void { current = value }
export function channelService(): ChannelService | null { return current }

export interface ChannelAgentTarget { channelId: string; agentId: string }
export interface ChannelRuntimeSelection { provider: ThreadProvider; model?: string }
export interface ChannelAgentRuntimeTarget extends ChannelAgentTarget, ChannelRuntimeSelection {
  memberId: string
  threadId: string
  accessMode: ChannelAccessMode
}

/** Main only. Caller owns the preview, consent and thread revision checks. */
export async function resolveChannelAgentRuntimeTarget(input: ChannelAgentTarget): Promise<ChannelAgentRuntimeTarget> {
  const service = channelService()
  if (!service) throw new Error('Channels are disabled')
  const target = await service.resolveAgentRuntimeTarget(input)
  if (service !== channelService()) throw new Error('Channel service changed')
  return target
}

/** Call only once the thread switch has applied. Account, profile and effort belong to the thread. */
export function persistChannelAgentRuntimeSelection(target: ChannelAgentRuntimeTarget, selection: ChannelRuntimeSelection): void {
  const service = channelService()
  if (!service) throw new Error('Channels are disabled')
  service.persistAgentRuntimeSelection(target, selection)
}

/** Front C/D2: who hears a channel change outside the window (the phone gateway's channel topics). */
const listeners = new Set<(channelId: string) => void>()
export function onChannelChanged(listener: (channelId: string) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function channelChanged(channelId: string): void {
  for (const listener of [...listeners]) { try { listener(channelId) } catch { /* one listener never stops the others */ } }
}
