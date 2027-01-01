import type { AgentAccess, OxeQueryConnection } from '../../../shared/types/oxequery'

// Legacy connections have only the preference. Do not infer policy from the editor's access.
type ListedConnection = OxeQueryConnection & { effectiveAgentAccess?: AgentAccess | 'blocked-by-policy' }

export function agentAccessLabel(connection: ListedConnection, preference = connection.agentAccess) {
  const effective = connection.effectiveAgentAccess
  return effective === undefined
    ? `form.agentsHint.${preference}` as const
    : `form.effectiveAgents.${effective}` as const
}
