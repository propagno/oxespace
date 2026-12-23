import type { ChannelService } from './channel-application.service'

/**
 * The running channel service, for the MCP tools (they live outside the bootstrap that builds it). Null while the
 * beta is off or before start, and the tools then refuse.
 */
let current: ChannelService | null = null
export function setChannelService(value: ChannelService | null): void { current = value }
export function channelService(): ChannelService | null { return current }

/** Front C/D2: who hears a channel change outside the window (the phone gateway's channel topics). */
const listeners = new Set<(channelId: string) => void>()
export function onChannelChanged(listener: (channelId: string) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function channelChanged(channelId: string): void {
  for (const listener of [...listeners]) { try { listener(channelId) } catch { /* one listener never stops the others */ } }
}
