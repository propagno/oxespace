import { resolve } from 'node:path'
import { orderDelegationPlan } from './delegation-plan'
import type { ToolEntry } from './tool-registry'
import type { DelegationCreateDraft, DelegationInput } from '../../../shared/types/delegation'
import { projectIdentity } from '../services/project-identity'
const string = { type: 'string', minLength: 1, maxLength: 16000 }
const PROVIDERS = ['claude', 'codex', 'antigravity'] as const
type DelegationProvider = (typeof PROVIDERS)[number]
const BRANCH_INTENT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['strategy'],
  properties: {
    strategy: { type: 'string', enum: ['existing', 'create', 'generated'] },
    name: { type: 'string', maxLength: 240 },
    baseRef: { type: 'string', maxLength: 240 },
    remote: { type: 'string', maxLength: 120 },
    fetchBase: { type: 'boolean' },
    reuseExistingWorktree: { type: 'boolean' },
    reference: { type: 'string', maxLength: 120 },
    workLabel: { type: 'string', maxLength: 240 },
    template: { type: 'string', maxLength: 240 }
  }
}

function canonicalPath(value: string): string {
  const normalized = resolve(value)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function isDelegationProvider(value: unknown): value is DelegationProvider {
  return typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value)
}

function resolveProfileByProvider(delegationAgents: (() => unknown) | undefined, provider: DelegationProvider): string | undefined {
  const raw = delegationAgents?.()
  if (!Array.isArray(raw)) return undefined
  const entries = raw.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
  const supported = entries.filter(item => item.supported !== false && typeof item.agentProfileId === 'string' && item.agentProfileId.trim())
  const byProviderField = supported.find(item => {
    const p = typeof item.parentProvider === 'string' ? item.parentProvider : typeof item.provider === 'string' ? item.provider : ''
    return p.toLowerCase() === provider
  })
  if (byProviderField) return (byProviderField.agentProfileId as string).trim()
  const byFallback = supported.find(item => {
    const id = (item.agentProfileId as string).trim().toLowerCase()
    const name = typeof item.name === 'string' ? item.name.trim().toLowerCase() : ''
    return id === provider || id === `builtin-${provider}` || id.includes(provider) || name.includes(provider)
  })
  return byFallback ? (byFallback.agentProfileId as string).trim() : undefined
}

async function resolveTargetWorkspaceId(
  service: NonNullable<import('./tool-registry').ToolContext['delegation']>,
  origin: import('../services/execution-registry').AgentExecution,
  rawTargetWorkspaceId: unknown,
  rawTargetPath: unknown
): Promise<string | undefined> {
  if (typeof rawTargetWorkspaceId === 'string' && rawTargetWorkspaceId.trim()) return rawTargetWorkspaceId.trim()
  if (typeof rawTargetPath !== 'string' || !rawTargetPath.trim()) return undefined
  const wanted = canonicalPath(rawTargetPath.trim())
  if (wanted === canonicalPath(origin.cwd) || (origin.canonicalRoot && wanted === canonicalPath(origin.canonicalRoot))) {
    return origin.workspaceId
  }
  const targets = service.coordinator.targets(await projectIdentity(origin.cwd))
  const matched = targets.find(target => canonicalPath(target.rootPath) === wanted)
  if (!matched) {
    throw new Error('Target path is not an authorized delegation destination. Ask the user to authorize it in Workspace settings > Agent delegation.')
  }
  return matched.workspaceId
}

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[] = []): ToolEntry {
  return { descriptor: { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } }, requiresWorkspace: true,
    handler: async (args, ctx) => {
      const service = ctx.delegation
      if (!service || !ctx.executions) throw new Error('Agent delegation is unavailable')
      const origin = ctx.executions.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
      if (!args || typeof args !== 'object' || Array.isArray(args)) args = {}
      const a = args as Record<string, unknown>
      for (const key of required) if (typeof a[key] !== 'string' || !(a[key] as string).trim() || (a[key] as string).length > 16000) throw new Error(`Invalid ${key}`)
      let value: unknown
      switch (name) {
        case 'oxespace_list_agents': value = ctx.delegationAgents?.(); break
        case 'oxespace_delegate_task': {
          const explicitProfile = typeof a.agentProfileId === 'string' && a.agentProfileId.trim() ? a.agentProfileId.trim() : undefined
          const provider = isDelegationProvider(a.provider) ? a.provider : undefined
          if (a.provider !== undefined && !provider) throw new Error('Invalid provider')
          const resolvedProfileId = explicitProfile ?? (provider ? resolveProfileByProvider(ctx.delegationAgents, provider) : undefined)
          if (!resolvedProfileId) {
            throw new Error(provider ? `No supported delegation agent profile found for provider "${provider}"` : 'Invalid agentProfileId')
          }
          const { provider: _ignoredProvider, ...rest } = a
          value = await service.create(origin, { ...rest, agentProfileId: resolvedProfileId } as unknown as DelegationInput)
          break
        }
        case 'oxespace_delegation_open': {
          const targetWorkspaceId = await resolveTargetWorkspaceId(service, origin, a.targetWorkspaceId, a.targetPath)
          const explicitProfile = typeof a.agentProfileId === 'string' && a.agentProfileId.trim() ? a.agentProfileId.trim() : undefined
          const provider = isDelegationProvider(a.provider) ? a.provider : undefined
          if (a.provider !== undefined && !provider) throw new Error('Invalid provider')
          const resolvedProfileId = explicitProfile ?? (provider ? resolveProfileByProvider(ctx.delegationAgents, provider) : undefined)
          const objective = typeof a.objective === 'string' ? a.objective : undefined
          const handoff = typeof a.handoff === 'string' ? a.handoff : undefined
          const acceptance = typeof a.acceptance === 'string' ? a.acceptance : undefined
          const surface = a.surface === 'thread' || a.surface === 'terminal' ? a.surface : undefined
          const mode = a.mode === 'analysis' || a.mode === 'isolated-change' ? a.mode : undefined
          const branchIntent = a.branchIntent as DelegationInput['branchIntent']
          const evidenceFiles = Array.isArray(a.evidenceFiles) ? a.evidenceFiles.filter((item): item is string => typeof item === 'string') : undefined
          const sourceThreadIds = Array.isArray(a.sourceThreadIds) ? a.sourceThreadIds.filter((item): item is string => typeof item === 'string') : undefined

          const preflight = await service.preflight(origin, {
            ...(targetWorkspaceId ? { targetWorkspaceId } : {}),
            ...(objective ? { objective } : {}),
            ...(branchIntent ? { branchIntent } : {})
          })

          const draft: DelegationCreateDraft = {
            workspaceId: origin.workspaceId,
            targetWorkspaceId: targetWorkspaceId ?? preflight.targetWorkspaceId,
            ...(resolvedProfileId ? { agentProfileId: resolvedProfileId } : {}),
            ...(provider ? { provider } : {}),
            ...(objective !== undefined ? { objective } : {}),
            ...(handoff !== undefined ? { handoff } : {}),
            ...(acceptance !== undefined ? { acceptance } : {}),
            ...(surface ? { surface } : {}),
            ...(mode ? { mode } : {}),
            ...(branchIntent ? { branchIntent } : {}),
            ...(evidenceFiles ? { evidenceFiles } : {}),
            ...(sourceThreadIds ? { sourceThreadIds } : {}),
            origin: origin.owner
          }
          ctx.openDelegationCreateDialog?.(draft)
          value = { opened: true, draft, preflight }
          break
        }
        case 'oxespace_delegation_targets': value = service.coordinator.targets(await projectIdentity(origin.cwd)); break
        case 'oxespace_delegation_preflight': value = await service.preflight(origin, {
          targetWorkspaceId: a.targetWorkspaceId as string | undefined,
          objective: a.objective as string | undefined,
          branchIntent: a.branchIntent as DelegationInput['branchIntent']
        }); break
        case 'oxespace_delegation_inbox': value = await service.inbox(origin, a.after as number | undefined); break
        case 'oxespace_delegation_result':
        case 'oxespace_work_result': value = await service.details(origin, a.taskId as string); break
        default: {
          const t = await service.authorize(origin, a.taskId as string,
            name === 'oxespace_delegation_control' || name === 'oxespace_work_cancel' ? { reconnectRequester: true } : undefined)
          if (name === 'oxespace_delegation_status' || name === 'oxespace_work_status') value = t
          if (name === 'oxespace_delegation_context') value = { taskId: t.id, context: t.context ?? 'Context is still being prepared.',
            bundle: t.knowledgeBundle ? { version: t.knowledgeBundle.version, revision: t.knowledgeBundle.revision, sha256: t.knowledgeBundle.sha256, sources: t.knowledgeBundle.sources } : null }
          if (name === 'oxespace_delegation_update') await service.update(origin,t.id,a.state as string,a.text as string)
          if (name === 'oxespace_delegation_checkpoint') await service.checkpoint(origin,t.id,a.text as string)
          if (name === 'oxespace_delegation_message') value = await service.message(origin, t.id, a.text as string, a.eventId as string | undefined)
          if (name === 'oxespace_work_message') await service.message(origin, t.id, a.text as string)
          if (name === 'oxespace_delegation_acknowledge') service.coordinator.acknowledge(t, origin, a.cursor as number)
          if (name === 'oxespace_delegation_control' || name === 'oxespace_work_cancel') {
            if (origin.id !== t.originExecutionId) throw new Error('Only the origin can control this delegation')
            if (t.originWorkspaceId) await service.coordinator.authorize(t, origin, 'control')
            await service.control(t.originWorkspaceId ?? t.workspaceId,t.id, name === 'oxespace_work_cancel' ? 'cancel' : a.action as string)
          }
          value ??= { ok: true }
        }
      }
      return { content: [{ type: 'text', text: JSON.stringify(value ?? []) }] }
    } }
}
export const DELEGATION_TOOLS: ToolEntry[] = [
  tool('oxespace_delegation_preflight','Validate an authorized destination and resolve a branch/worktree preview without creating resources. Creation revalidates permissions, refs and repository identity.',{
    targetWorkspaceId:string, objective:string,
    branchIntent:BRANCH_INTENT_SCHEMA
  }),
  tool('oxespace_delegation_open','Open the Delegated Work creation dialog pre-filled with exact settings (target workspace/path, agent profile or provider, objective, handoff, acceptance, branchIntent, surface, mode, evidenceFiles, sourceThreadIds) and return the preflight preview.',{
    targetWorkspaceId:string,
    targetPath:{type:'string',minLength:1,maxLength:1024},
    agentProfileId:string,
    provider:{type:'string',enum:[...PROVIDERS]},
    objective:{type:'string',maxLength:2000},
    handoff:{type:'string',maxLength:16000},
    acceptance:{type:'string',maxLength:2000},
    surface:{type:'string',enum:['thread','terminal']},
    mode:{type:'string',enum:['analysis','isolated-change']},
    branchIntent:BRANCH_INTENT_SCHEMA,
    evidenceFiles:{type:'array',maxItems:8,items:{type:'string',maxLength:512}},
    sourceThreadIds:{type:'array',maxItems:5,uniqueItems:true,items:{type:'string',pattern:'^[a-fA-F0-9-]{36}$'}}
  }),
  tool('oxespace_delegation_targets','List local destination workspaces explicitly authorized by the user. To register or authorize a repository, ask the user to add its path in Workspace settings > Agent delegation. No clone or permission bypass.',{}),
  tool('oxespace_delegation_result','Read authorized task results and provisioning receipts. Survives application restart; a replacement requester can first use delegation control from the exact original checkout.',{taskId:string},['taskId']),
  tool('oxespace_delegation_acknowledge','Persist your read cursor for a task without consuming another participant’s events.',{taskId:string,cursor:{type:'integer',minimum:0}},['taskId']),
  tool('oxespace_list_agents','List the configured Claude/Codex/Antigravity agent profiles you can delegate a task to. These are profiles, not running agents: for the agents running in panes, use oxespace_agents.',{}),
  tool('oxespace_delegate_task','Delegate to an independent, persistent worktree. Choose an existing exact branch, create an exact branch, or use a local generated template. Pass agentProfileId or provider (claude, codex, antigravity). Optional targetWorkspaceId must be user-authorized. Reuse key for idempotency. No push or merge.',{ key: string, agentProfileId: string, provider:{type:'string',enum:[...PROVIDERS]}, objective: string, handoff: string, acceptance: string, targetWorkspaceId: string,
    schemaVersion:{type:'integer',enum:[2]}, surface:{type:'string',enum:['thread','terminal']}, mode:{type:'string',enum:['analysis','isolated-change']},
    branchIntent:BRANCH_INTENT_SCHEMA, evidenceFiles:{type:'array',maxItems:8,items:{type:'string',maxLength:512}},
    sourceThreadIds:{type:'array',maxItems:5,uniqueItems:true,items:{type:'string',pattern:'^[a-fA-F0-9-]{36}$'},description:'Explicit origin project chats. Only a bounded public-message snapshot is shared.'},
    includeMemory:{type:'boolean',description:'Deprecated, ignored since 1.5.0. Context comes from handoff, evidence and selected chats.'},
    dependsOn:{type:'array',maxItems:12,uniqueItems:true,items:{type:'string',minLength:1,maxLength:128},description:'Wait for approval of these task IDs.'},
    codeDependencies:{type:'array',maxItems:12,uniqueItems:true,items:{type:'string',minLength:1,maxLength:128},description:'Subset of dependsOn whose clean approved commits must be in the base. Never merges.'}
  },['key','objective','handoff','acceptance']),
  tool('oxespace_delegation_status','Read provisioning, acceptance and result state. A running process is not task completion.',{taskId:string},['taskId']),
  tool('oxespace_delegation_context','Read the task-specific handoff, evidence files and selected conversation snapshots. Verify historical claims against the checkout.',{taskId:string},['taskId']),
  tool('oxespace_delegation_update','Delegated agent: acknowledge with accepted, report blocked, or submit result and test evidence with review.',{taskId:string,state:{enum:['accepted','blocked','review'],type:'string'},text:string},['taskId','state','text']),
  tool('oxespace_delegation_checkpoint','Delegated agent: persist an append-only progress checkpoint that survives restart without changing task state.',{taskId:string,text:string},['taskId','text']),
  tool('oxespace_delegation_message','Message the other participant without waking it. Only the origin can relay between tasks. Reuse eventId on retry for one delivery. Cursor confirms delivery, consumed means acknowledged.', {
    taskId: string, text: string, eventId: { type: 'string', pattern: '^[a-zA-Z0-9._:-]{1,96}$', maxLength: 96 }
  }, ['taskId','text']),
  tool('oxespace_delegation_inbox','Read your delegation events after cursor. Check at milestones and while awaiting parallel work. Reads do not consume messages.',{after:{type:'integer',minimum:0}}),
  tool('oxespace_delegation_control','Requester control: resume an exact bound native Thread session, retry provisioning when no resumable session exists, explicitly start a new session from the latest handoff, cancel while preserving code, or approve a submitted result. If the creator execution changed, this explicit call securely reconnects a live session from the same original workspace, project and checkout. Never merges.',{taskId:string,action:{type:'string',enum:['resume','retry','new-session','cancel','approve']}},['taskId','action']),
  // R13: oxespace_work_* stay registered for one release as aliases that route to Delegation; they leave in 1.5.x.
  {
    descriptor: {
      name: 'oxespace_work_plan',
      description: 'Legacy Delegation alias. Prefer oxespace_delegate_task. Maps planned dependencies to task IDs.',
      inputSchema: {
        type: 'object', required: ['key', 'title', 'tasks'], additionalProperties: false,
        properties: {
          key: string, title: string, agentProfileId: string,
          surface: { type: 'string', enum: ['thread', 'terminal'] },
          tasks: {
            type: 'array', minItems: 1, maxItems: 12,
            items: {
              type: 'object', required: ['key', 'title', 'prompt'], additionalProperties: false,
              properties: {
                key: string, title: string, prompt: string, agentProfileId: string,
                dependsOn: { type: 'array', maxItems: 12, items: string },
                codeDependencies: { type: 'array', maxItems: 12, items: string }
              }
            }
          }
        }
      }
    },
    requiresWorkspace: true,
    handler: async (args, ctx) => {
      const service = ctx.delegation
      if (!service || !ctx.executions) throw new Error('Agent delegation is unavailable')
      const origin = ctx.executions.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
      const a = (args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Record<string, unknown>
      const planKey = String(a.key ?? '').trim(), planTitle = String(a.title ?? '').trim()
      const rawTasks = Array.isArray(a.tasks) ? a.tasks as Array<Record<string, unknown>> : []
      if (!planKey || !planTitle || !rawTasks.length) throw new Error('Invalid delegation plan input')
      const defaultProfile = typeof a.agentProfileId === 'string' && a.agentProfileId.trim() ? a.agentProfileId.trim() : 'builtin-claude'
      const surface = a.surface === 'terminal' ? 'terminal' as const : 'thread' as const
      const ordered = orderDelegationPlan(rawTasks, planKey, planTitle, defaultProfile, surface)
      const project = await projectIdentity(origin.cwd)
      const keys = new Set(ordered.map(item => item.key))
      for (const item of ordered) {
        service.validatePlanEntry(origin, project, item.input.agentProfileId, item.deps.filter(dep => !keys.has(dep)))
      }
      const idByKey = new Map<string, string>()
      const tasks = []
      for (const { key, deps, input, index } of ordered) {
        const dependsOn = deps.map(dep => idByKey.get(dep) ?? dep)
        const codeDependencies = input.codeDependencies?.map(dep => idByKey.get(dep) ?? dep)
        const created = await service.create(origin, { ...input, codeDependencies, ...(dependsOn.length ? { dependsOn } : {}) })
        idByKey.set(key, created.id)
        tasks[index] = created
      }
      return { content: [{ type: 'text', text: JSON.stringify({ aliasFor: 'oxespace_delegate_task', tasks }) }] }
    }
  },
  tool('oxespace_work_status', 'Alias for Delegation status (kept for 1.5.0; use oxespace_delegation_status): read provisioning, acceptance and result state of a delegated task.', { taskId: string }, ['taskId']),
  tool('oxespace_work_result', 'Alias for Delegation result (kept for 1.5.0; use oxespace_delegation_result): read authorized task results and provisioning receipts.', { taskId: string }, ['taskId']),
  tool('oxespace_work_message', 'Alias for Delegation message (kept for 1.5.0; use oxespace_delegation_message): send a follow-up message to a delegated task.', { taskId: string, text: string }, ['taskId', 'text']),
  tool('oxespace_work_cancel', 'Alias for Delegation control cancel (kept for 1.5.0; use oxespace_delegation_control): cancel a delegated task while preserving its worktree and code.', { taskId: string }, ['taskId'])
]
