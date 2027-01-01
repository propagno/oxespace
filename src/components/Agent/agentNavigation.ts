import type { ConversationThread } from '../../../shared/types/thread'
import type { OxePersonalAgentView } from '../../store/oxe-agents.store'

export const keyOf = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ')

export function directThreads(threads: ConversationThread[], agents: OxePersonalAgentView[]) {
  const owners = new Map<string, string>()
  for (const agent of agents) {
    owners.set(agent.slug, agent.id)
    owners.set(agent.id, agent.id)
  }
  const grouped = new Map<string, ConversationThread[]>()
  for (const thread of threads) {
    if (thread.archived || !thread.projectId.startsWith('oxeagent:')) continue
    const owner = owners.get(thread.projectId.slice('oxeagent:'.length))
    if (!owner || thread.agentOwnerId && thread.agentOwnerId !== owner) continue
    const list = grouped.get(owner) ?? []
    list.push(thread)
    grouped.set(owner, list)
  }
  for (const rows of grouped.values()) rows.sort((left, right) => right.updatedAt - left.updatedAt)
  return grouped
}

const key = 'oxe.agent.selection.v1'
export function readSelection() {
  try {
    const data = JSON.parse(sessionStorage.getItem(key) || '{}')
    return { agentId: typeof data.agentId === 'string' ? data.agentId : null,
      channelId: typeof data.channelId === 'string' ? data.channelId : null,
      conversationId: typeof data.conversationId === 'string' ? data.conversationId : null }
  } catch { return { agentId: null, channelId: null, conversationId: null } }
}
export function rememberSelection(agentId: string | null, conversationId?: string, channelId?: string) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ agentId, conversationId, channelId }))
    if (agentId && conversationId) sessionStorage.setItem(key + '.' + agentId, conversationId)
  } catch { /* restricted storage */ }
}

export function lastConversation(agentId: string) {
  try { return sessionStorage.getItem(key + '.' + agentId) } catch { return null }
}
