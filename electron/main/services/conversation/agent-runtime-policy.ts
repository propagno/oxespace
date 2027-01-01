import type { AppDatabase } from '../../db'
import type { ConversationThread } from '../../../../shared/types/thread'
import type { AgentRuntimeChoice } from '../../../../shared/types/agent-runtime'
import { threadProductName } from '../../../../shared/threadProviders'
import { AgentService } from '../agent.service'
import { assertProviderAllowed } from '../policy'
import { resolveChannelAgentRuntimeTarget } from '../channels/channel-runtime'
import type { AgentRuntimePolicy } from './agent-runtime'
import type { NativeAccountService } from './native-account.service'
import type { ProviderAccountsService } from './provider-accounts.service'
import type { ThreadModelService } from './thread-models'
import { OxeAgentsService } from './oxe-agents.service'

export function createAgentPolicy(db: AppDatabase, registry: ProviderAccountsService, accounts: NativeAccountService, models: ThreadModelService): AgentRuntimePolicy {
  const profiles = new AgentService(db)
  function destination(t: ConversationThread, c: AgentRuntimeChoice) {
    const account = c.accountRef === null ? registry.getDefault(c.provider) : registry.get(c.accountRef)
    if (!account || account.provider !== c.provider) throw Error('agent.invalidAccount')
    const profile = profiles.list().find(p => !p.parentProvider && p.provider === c.provider)
    if (!profile?.command.trim() || c.profileId && c.profileId !== profile.agentProfileId) throw Error('agent.invalidProfile')
    assertProviderAllowed(c.provider, t.rootPath)
    return { account, profile }
  }
  return {
    resolveMember: resolveChannelAgentRuntimeTarget,
    owner(t) {
      const slug = t.projectId.slice('oxeagent:'.length)
      const agent = new OxeAgentsService().getBySlug(slug)
      if (!agent || agent.slug !== slug || agent.homePath !== t.rootPath || agent.archived) throw Error('agent.ownerUnavailable')
      return { id: agent.id, revision: agent.updatedAt }
    },
    options(t) {
      return registry.list().map(a => {
        const choice = { provider: a.provider, accountRef: a.id }
        const label = threadProductName(a.provider) + ' · ' + a.label
        try {
          destination(t, choice)
          return { choice, label, enabled: true }
        } catch { return { choice, label, enabled: false, reason: 'agent.destinationUnavailable' } }
      })
    },
    identity(t, c) {
      const { account, profile } = destination(t, c)
      return JSON.stringify([account.id, account.email, profile.agentProfileId, profile.command])
    },
    async validate(t, c) {
      const { account } = destination(t, c)
      await accounts.requireSubscription({ provider: c.provider, workspaceId: 'thread:' + t.projectId, accountId: account.id })
      if (c.model || c.effort) {
        const catalog = await models.list({ ...t, provider: c.provider, nativeSessionId: null, accountId: account.id,
          agentProfileId: c.profileId, model: c.model, reasoningEffort: c.effort })
        const model = catalog.models.find(m => m.id === (c.model ?? catalog.defaultModel))
        if (!model || c.effort && !model.efforts.includes(c.effort)) throw Error('agent.invalidModel')
      }
    }
  }
}
