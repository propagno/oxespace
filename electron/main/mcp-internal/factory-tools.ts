import { factoryScope } from '../services/factory/projects'
import { digest, ensure, planSchema } from '../services/factory/policy'
import type { FactorySnapshot } from '../../../shared/types/factory'
import type { Target } from '../services/factory/runtime'
import { domainTool, type DomainAction } from './domain-tool'
import { ActionRefused } from '../services/agent-actions/agent-actions'

const string = { type: 'string', maxLength: 128 }
const integer = { type: 'integer', minimum: 1 }
const fields = {
  objective: { type: 'string', maxLength: 1200 }, runId: string, requestId: string,
  expectedRevision: integer, planRevision: integer, plan: { type: 'object', description: 'See capabilities.planSchema.' },
  name: string, cursor: string, limit: integer, nodeId: string, evidenceId: string, candidateSha: string
}
type Field = keyof typeof fields
const mutation: Field[] = ['runId', 'requestId', 'expectedRevision', 'planRevision']
const confirmed = new WeakMap<object, Target>()
const deliveryConfirmation: NonNullable<DomainAction['confirm']> = async (args, scope, ctx) => {
  if (!ctx.factory?.enabled) throw new ActionRefused('DELIVERY_DISABLED', 'invalid')
  ensure(scope.owner && ctx.executions && ctx.delegation && scope.effectiveAccess === 'full-access', 'AUTHORITY_REQUIRED')
  const origin = ctx.executions.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
  const caps = await ctx.delegation.capabilities(origin)
  const project = factoryScope(ctx.db, ctx.workspaceServ.list(), origin.workspaceId, scope.rootPath)
  ensure(!caps.taskId && caps.enabled && project && (!project.accessCeiling || project.accessCeiling === 'full-access'), 'INVALID_ORIGIN')
  const { workspaceId } = project
  const { localHost } = await import('../services/factory/host')
  const host = localHost(ctx, scope, workspaceId)
  const actor = { workspaceId, root: scope.rootPath, owner: scope.owner.kind + ':' + scope.owner.id, user: false, host }
  const run = ctx.factory.call(actor, 'get', { workspaceId, runId: args.runId }) as FactorySnapshot
  ensure(run.revision === args.expectedRevision && run.planRevision === args.planRevision &&
    run.allowedActions.some(a => a.action === args.action && a.available), 'STALE_OR_DENIED')
  const target = await host.target(run)
  confirmed.set(args, target)
  const summary = String(args.action) + ' · ' + target.repo + ' · ' + target.head + ' → ' + target.base
  return { risk: 'high', target: target.repo, summary,
    text: [summary, target.sha, run.title, args.action === 'request_merge' ? 'Human merge only. Monitor this pull request.' : ''].join('\n') }
}
function action(method: string, description: string, required: Field[] = [], optional: Field[] = []): DomainAction {
  return {
    level: method === 'delivery' ? 'confirm' : method === 'command' ? 'write' : 'read', description, required,
    ...(method === 'delivery' ? { confirm: deliveryConfirmation } : {}),
    properties: Object.fromEntries([...required, ...optional].map(k => [k, fields[k]])),
    async run(args, scope, ctx) {
      if (!ctx.factory || !ctx.executions || !ctx.delegation || !scope.owner) throw new ActionRefused('FACTORY_UNAVAILABLE', 'invalid')
      const execution = ctx.executions.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
      const caps = await ctx.delegation.capabilities(execution)
      ctx.signal?.throwIfAborted()
      ctx.executions.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
      const project = factoryScope(ctx.db, ctx.workspaceServ.list(), execution.workspaceId, scope.rootPath)
      if (!project || caps.taskId || caps.reason === 'RECURSIVE_DELEGATION_DISABLED') throw new ActionRefused('INVALID_ORIGIN', 'invalid')
      const { workspaceId } = project
      if (Object.keys(args).some(k => k !== 'action' && ![...required, ...optional].some(field => field === k))) throw new ActionRefused('INVALID_FIELDS', 'invalid')
      const enabled = ctx.factory.enabled && caps.enabled && project.accessCeiling !== 'read-only' && !execution.parentExecutionId && !execution.depth && scope.effectiveAccess !== 'read-only'
      if (method === 'capabilities') return { workspaceId, planning: true, execution: !!enabled, delivery: !!enabled && scope.effectiveAccess === 'full-access' && (project.accessCeiling ?? 'full-access') === 'full-access',
        mergePolicy: 'human', planSchema, reason: caps.reason }
      if (method === 'recommendations') {
        const goal = String(args.objective)
        const { recommendations } = await import('../services/factory/recommendations')
        const proposed = await recommendations(scope.rootPath, goal, caps.activeCount, caps.limit)
        ctx.signal?.throwIfAborted()
        ctx.executions.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
        return { ...proposed,
          profiles: (ctx.delegationAgents?.() as { provider: string; agentProfileId: string; model?: string; supported: boolean }[] | undefined)
            ?.filter(p => p.supported && ['claude', 'codex', 'antigravity'].includes(p.provider))
            .slice(0, 12).map(({ provider, agentProfileId, model }) => ({ provider, agentProfileId, model, preflightRequired: true })),
          execution: !!enabled, reasonCode: caps.reason }
      }
      const input = { ...args }
      if (input.action === 'request_decision') input.action = 'request_approval'
      if (method !== 'command' && method !== 'delivery') delete input.action
      const host = enabled ? (await import('../services/factory/host')).localHost(ctx, scope, workspaceId, args.action === 'resume') : undefined
      const actor = { workspaceId, root: scope.rootPath, owner: scope.owner.kind + ':' + scope.owner.id, user: false, host }
      const target = confirmed.get(args)
      if (method === 'delivery') {
        ensure(host && target, 'CONFIRMATION_REQUIRED')
        const run = ctx.factory.call(actor, 'get', { workspaceId, runId: args.runId }) as FactorySnapshot
        ensure(digest(await host.target(run)) === digest(target), 'TARGET_CHANGED')
      }
      ctx.signal?.throwIfAborted()
      ctx.executions.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
      const result = ctx.factory.call({ ...actor, confirmed: target },
        method === 'delivery' ? 'command' : method, { ...input, workspaceId })
      let baseStatus: 'verified' | 'unavailable' | undefined
      if (method === 'validate') {
        // The domain has validated the complete plan. Recheck the branch again at execution.
        const plan = input.plan as { baseRef: string; baseSha: string }
        const { observeBase } = await import('../services/factory/recommendations')
        const base = await observeBase(scope.rootPath, plan.baseRef)
        ctx.signal?.throwIfAborted()
        ctx.executions.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
        if (base && base.baseSha !== plan.baseSha) throw new ActionRefused('BASE_CHANGED', 'invalid')
        baseStatus = base ? 'verified' : 'unavailable'
      }
      const response = baseStatus ? { ...result, baseStatus } : result
      if (Buffer.byteLength(JSON.stringify(response)) > 24576) throw new ActionRefused('OUTPUT_LIMIT', 'invalid')
      return response
    }
  }
}
export const factoryTools = [
  domainTool('oxespace_factory', 'Factory. Check capabilities for schema and eligibility.', {
    capabilities: action('capabilities', 'Check scope and limits.'),
    recommendations: action('recommendations', 'Suggest roles. Preflight profiles separately.', ['objective']),
    list: action('list', 'Page through plans.', [], ['cursor', 'limit']),
    get: action('get', 'Read snapshot.', ['runId']),
    events: action('events', 'Read ordered events.', ['runId'], ['cursor', 'limit'])
  }),
  domainTool('oxespace_factory_plan', 'Factory v1 drafts only. No workers or Git effects.', {
    template: action('template', 'Read saved draft.', ['name']),
    validate: action('validate', 'Check plan.', ['plan']),
    propose: action('command', 'Save plan.', ['plan', 'requestId']),
    revise: action('command', 'Replace plan and invalidate approval.', [...mutation, 'plan'])
  }),
  domainTool('oxespace_factory_control', 'Factory control. A person decides. Start only the approved revision.', {
    request_decision: action('command', 'Request user decision.', mutation),
    start: action('command', 'Queue.', mutation),
    pause: action('command', 'Hold admissions.', mutation),
    resume: action('command', 'Resume.', mutation),
    reconcile: action('command', 'Observe.', mutation),
    retry: action('command', 'Retry operational failure.', [...mutation, 'nodeId']),
    request_correction: action('command', 'Correct failed evidence.', [...mutation, 'nodeId', 'candidateSha', 'evidenceId']),
    cancel: action('command', 'Stop owned work.', mutation)
  }),
  domainTool('oxespace_factory_delivery', 'GitHub. Separate confirmation per effect. Human merge only.', {
    push: action('delivery', 'Publish exact SHA.', mutation), create_pr: action('delivery', 'Find or open PR.', mutation),
    request_merge: action('delivery', 'Monitor human merge.', mutation)
  })
]
