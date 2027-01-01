import { effectiveAccess } from '../../../shared/access-ceiling'
import { matchesResource } from '../../../shared/policy'
import { isSameRootPath } from '../../../shared/utils/path'
import { executionSignal, type AgentExecution } from '../services/execution-registry'
import { AgentToolError } from '../services/oxequery/agent-tool-error'
import type { AgentActor } from '../services/oxequery/agent-gateway'
import { requesterFor } from '../services/approvals/requester'
import { integrationBlocked } from '../services/policy'
import { deniedMcpTools } from '../services/conversation/thread-mcp'
import type { ToolContext } from './tool-registry'

const principals = new WeakMap<AgentExecution, string>()
const aliases = ['oxespace', 'oxespace-delegation']

function revoked(): never {
  throw new AgentToolError('Query authorization expired.', 'denied')
}

/** No RPC fields participate in the grant. Bind one call to the live launch and its original owner. */
export async function queryActor(ctx: ToolContext, execution: AgentExecution, tool: string): Promise<AgentActor> {
  const { owner, id, canonicalRoot, workspaceId, generation } = execution
  const label = `${owner.kind}:${owner.id}`
  const manager = owner.kind === 'thread' ? await ctx.threads : undefined
  const { toolCallBlocked } = await import('./tool-policy')
  const { effectiveAdapterConfiguration } = await import('../services/conversation/custom-agents.service')
  const ended = executionSignal(owner)
  const signal = ended && ctx.signal ? AbortSignal.any([ended, ctx.signal]) : ended ?? ctx.signal
  function authority() {
    if (signal?.aborted) throw new AgentToolError('Query cancelled.', 'cancelled')
    let current: AgentExecution
    try { current = ctx.executions!.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId) } catch { return revoked() }
    if (current !== execution || current.id !== id || current.generation !== generation || current.workspaceId !== workspaceId ||
        current.canonicalRoot !== canonicalRoot || `${current.owner.kind}:${current.owner.id}` !== label) return revoked()
    const workspace = workspaceId.startsWith('thread:')
      ? ctx.workspaceServ.list().find(item => isSameRootPath(item.rootPath, canonicalRoot, process.platform))
      : ctx.workspaceServ.get(workspaceId)
    if (owner.kind === 'pane' && !workspace?.panes.some(pane => pane.id === owner.id)) return revoked()
    let access = effectiveAccess(workspace?.accessCeiling, effectiveAccess(current.access ?? 'workspace-write', ctx.sessionAccess))
    let automatic = current.access === 'full-access'
    if (owner.kind === 'thread') {
      if (!manager) return revoked()
      const thread = manager.readThread(owner.id)
      if (thread.id !== owner.id || thread.archived || thread.workspaceId !== workspaceId ||
          !isSameRootPath(thread.rootPath, canonicalRoot, process.platform)) return revoked()
      const identity = JSON.stringify([thread.provider, thread.accountId, thread.nativeSessionId, thread.customAgentId])
      if (principals.has(execution) && principals.get(execution) !== identity) return revoked()
      principals.set(execution, identity)
      const disabled = deniedMcpTools(manager.permissionRules(owner.id))
      for (const pattern of thread.disabledMcpTools ?? []) {
        const [server, name] = pattern.split('/')
        if (server && name) disabled.push({ server, tool: name })
      }
      if (disabled.some(rule => aliases.some(server => matchesResource(rule.server, server)) && matchesResource(rule.tool, tool))) {
        throw new AgentToolError('This Query tool is disabled.', 'policy')
      }
      const config = effectiveAdapterConfiguration(thread, { access: thread.access, mode: thread.mode })
      access = effectiveAccess(access, config.mode === 'plan' ? 'read-only' : config.access ?? 'read-only')
      automatic = automatic && thread.approvalPolicy !== 'untrusted'
    }
    if (access === 'read-only') throw new AgentToolError('Query is unavailable to read-only executions.', 'access-ceiling')
    if (toolCallBlocked(tool, ctx) || aliases.some(server => integrationBlocked('mcp:' + server, server, canonicalRoot))) {
      throw new AgentToolError('Query blocked by policy.', 'policy')
    }
    return automatic && access === 'full-access'
  }
  let automatic: boolean | undefined
  return {
    key: id, label, projectRoot: canonicalRoot, requester: requesterFor(owner), signal, onApproval: ctx.onApproval,
    verify: () => {
      const allowed = authority()
      automatic ??= allowed
      if (allowed !== automatic) return revoked()
      return automatic ? 'automatic' : 'review'
    }
  }
}
