import type { FactoryRole, FactorySnapshot } from '../../../../shared/types/factory'
import type { DelegationTask } from '../../../../shared/types/delegation'
import type { AppDatabase } from '../../db'
import type { OxeAgentsService } from '../conversation/oxe-agents.service'
import { digest, ensure } from './policy'

export interface Profiles {
  list(): Array<{ agentProfileId: string; provider: string; parentProvider?: string; model?: string; systemPrompt?: string;
    command?: string; commandTemplate?: string }>
}
export type ResolveIdentity = (role: FactoryRole, workspaceId: string) => { hash: string; prompt?: string }

export function identityResolver(profiles: Profiles, agents: Pick<OxeAgentsService, 'get'>): ResolveIdentity {
  return (role, workspaceId) => {
    const profile = profiles.list().find(p => p.agentProfileId === role.agentProfileId)
    ensure(profile && (profile.parentProvider ?? profile.provider) === role.provider && (profile.model || 'default') === role.model,
      'PROFILE_CHANGED')
    let prompt = profile.systemPrompt ?? ''
    if (role.persona) {
      const agent = agents.get(role.persona.slice('personal:'.length))
      ensure(agent && !agent.archived && !agent.accountId && 'personal:' + agent.slug === role.persona &&
        (!agent.provider || agent.provider === role.provider) && (!agent.model || agent.model === role.model) &&
        (agent.workspaceScope === 'active' || agent.workspaceScope === 'fixed' && agent.defaultWorkspaceId === workspaceId) &&
        (!agent.workspaceIds?.length || agent.workspaceIds.includes(workspaceId)) &&
        (agent.mode !== 'ask' || role.mode === 'read'), 'PERSONA_UNAVAILABLE')
      const skills = role.skills.map(id => {
        const skill = agent.skills.find(s => s.enabled !== false && (s.id === id || s.slug === id))
        ensure(skill, 'SKILL_UNAVAILABLE')
        return [skill.slug, skill.description, skill.body].filter(Boolean).join('\n')
      })
      // buildAgentPromptContext also reads personal memory. A delegation gets only the approved brief.
      prompt = [prompt, role.persona, agent.brief, ...skills].filter(Boolean).join('\n\n')
    }
    ensure(prompt.length <= 2000, 'BRIEF_TOO_LARGE')
    const clean = { ...role }
    delete clean.briefingHash
    return { hash: digest([clean, prompt, profile.command, profile.commandTemplate]), prompt }
  }
}

/** Only a reservation made by Main may select a personal brief. */
export function factoryBootstrap(db: AppDatabase, resolve: ResolveIdentity, task: DelegationTask) {
  if (!task.key.startsWith('factory-')) return undefined
  const row = db.prepare(`SELECT a.task,a.node,r.owner,r.snapshot FROM factory_attempts a
    JOIN factory_runs r ON a.run=r.id WHERE a.operation=? AND r.workspace=?`).get(task.key, task.workspaceId) as
    { task: string | null; node: string; owner: string; snapshot: string } | undefined
  if (!row) return undefined
  ensure((!row.task || row.task === task.id) &&
    (row.owner === task.originPaneId || row.owner === 'pane:' + task.originPaneId), 'UNBOUND_FACTORY_TASK')
  const run = JSON.parse(row.snapshot) as FactorySnapshot
  const node = run.nodes.find(n => n.id === row.node)
  const role = run.roles.find(r => r.id === node?.roleId)
  ensure(run.state === 'running' && role && role.agentProfileId === task.agentProfileId &&
    task.mode === (role.mode === 'read' ? 'analysis' : 'isolated-change'), 'UNBOUND_FACTORY_TASK')
  const identity = resolve(role, run.workspaceId)
  ensure(identity.hash === role.briefingHash, 'BRIEF_CHANGED')
  return identity.prompt
}
