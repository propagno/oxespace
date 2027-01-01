import type { AgentConversationAdapter, ConversationThread } from '../../../../shared/types/thread'
import { matchesResource } from '../../../../shared/policy'
import { OXESPACE_BRIDGE_KEY } from './read-only-mcp-tools'

const launches = new WeakMap<AgentConversationAdapter, ReadonlySet<string>>()

/** Kept in main, never part of the provider request or a persisted replay. */
export function bindBridgeTools(adapter: AgentConversationAdapter, offered: readonly string[]): void {
  launches.set(adapter, new Set(offered))
}

export function mcpRequestScope(adapter: AgentConversationAdapter | undefined, thread: ConversationThread) {
  const principal = () => JSON.stringify([thread.id, thread.generation, thread.provider, thread.nativeSessionId,
    thread.accountId, thread.agentProfileId, thread.workspaceId, thread.projectId, thread.rootPath,
    thread.mode, thread.access, thread.approvalPolicy, thread.customAgentId])
  const owner = principal()
  const offered = adapter && launches.get(adapter)
  return (server: string, tool: string): boolean => {
    if (!adapter || adapter.closed || principal() !== owner) return false
    if (server === OXESPACE_BRIDGE_KEY && offered && !offered.has(tool)) return false
    const names = server === OXESPACE_BRIDGE_KEY ? [server, 'oxespace'] : [server]
    return !(thread.disabledMcpTools ?? []).some(pattern => names.some(name => matchesResource(pattern, name + '/' + tool)))
  }
}
