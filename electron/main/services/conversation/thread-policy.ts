import { evidenceText } from './thread-evidence'
import { createHash } from 'node:crypto'
import type { AgentHostDecision } from '../../../../shared/types/agent-permissions'
import type { ThreadAuditEntry, ThreadConfiguration, ThreadPermissionRule, ThreadRequest, ThreadRequestPolicy, ThreadRequestResponse } from '../../../../shared/types/thread'
import { fullAccessPolicy, mcpToolName } from './kernel/permission-policy'
import type { ThreadPermissionStore } from './thread-permissions'
import { policyBlockedMessage } from '../../../../shared/policy'
import { policyStore } from '../policy'
import { isCodexMcpConfirmation } from './codex-conversation-helpers'
import { DELEGATED_WORKER_COORDINATION_TOOLS, OXESPACE_BRIDGE_KEY } from './read-only-mcp-tools'
import { activeHostDecision } from '../approvals/agent-permissions'
import { requestImpact } from '../approvals/request-impact'
import { alwaysAllowOffer } from '../approvals/always-allow'
import { parseHttpCalls } from '../http-audit/parse'
import { ThreadSessionGrants } from './thread-session-grants'

const BRIDGE_PREFIX = `mcp__${OXESPACE_BRIDGE_KEY}__`

const coordination = new Set<string>(DELEGATED_WORKER_COORDINATION_TOOLS)

type McpScope = (server: string, tool: string) => boolean

type AuditInput = Omit<ThreadAuditEntry, 'id' | 'at' | 'threadId' | 'projectRoot'>

/** What an approval was about, for the audit trail. */
export function requestSubject(request: ThreadRequest): string {
  if (request.command) return `command: ${request.command.slice(0, 500)}`
  if (request.paths?.length) return `${request.toolName ?? 'edit'}: ${request.paths.join(', ').slice(0, 500)}`
  return request.title
}

/**
 * The permission rules that answer a conversation's approvals, and the audit trail of every decision, seen from
 * one conversation: rules and records are scoped by the project the conversation works in.
 */
export class ThreadPolicy {
  /** OXE-531: what each conversation allowed for its session, in memory only (thread-session-grants.ts). */
  private readonly sessionGrants = new ThreadSessionGrants()
  // Recheck the live principal and rules in the delivery microtask. Never persist this authority.
  private readonly rechecks = new WeakMap<ThreadRequest, (id: string) => ThreadRequestPolicy | undefined>()
  constructor(
    private readonly permissions: ThreadPermissionStore,
    /** The project root of a conversation; throws for one that does not exist. */
    private readonly rootOf: (id: string) => string,
    private readonly resolve: (id: string, requestId: string, generation: number, response: ThreadRequestResponse, beforeSend?: () => void) => Promise<unknown>,
    private readonly hostDecisionFor: (rootPath: string, host: string) => AgentHostDecision = activeHostDecision,
    private readonly isDelegatedWorker: (threadId: string) => boolean = id => permissions.isDelegatedWorker(id)
  ) {}

  /** The rules' answer to a request, combined with the conversation's access level and what `threadId` allowed for its session. */
  evaluate(rootPath: string, request: ThreadRequest, access?: ThreadConfiguration['access'], threadId?: string, scope?: McpScope): ThreadRequestPolicy | undefined {
    const result = this.decide(rootPath, request, access, threadId, scope)
    if (result?.decision === 'allow' && mcpToolName(request.toolName)) {
      const { toolName, generation, id } = request
      this.rechecks.set(request, owner => {
        if ((threadId && owner !== threadId) || this.rootOf(owner) !== rootPath || request.toolName !== toolName ||
            request.id !== id || request.generation !== generation) return
        return this.decide(rootPath, request, access, threadId, scope)
      })
    }
    return result
  }

  private decide(rootPath: string, request: ThreadRequest, access?: ThreadConfiguration['access'], threadId?: string, scope?: McpScope): ThreadRequestPolicy | undefined {
    if (request.kind === 'approval' && !request.impact) {
      request.impact = requestImpact(request, { root: rootPath })
    }
    // Antigravity has no saved rule of its own: OXESpace never writes one of Claude's for it. Its own "always" is the session answer.
    if (request.kind === 'approval' && request.command && !request.alwaysAllow && request.nativeMethod !== 'session/request_permission') {
      const provider = request.nativeMethod?.startsWith('item/') ? 'codex' : 'claude'
      request.alwaysAllow = alwaysAllowOffer(request, provider)
    }
    // Organization policy first: a tool it blocks is declined, whatever the saved rules or the access level say. An
    // OXESpace tool also answers to `mcp__oxespace__…`, its name in Code terminals, as at tools/call (SECURITY #547 L2).
    const names = request.toolName ? [request.toolName, ...(request.toolName.startsWith(BRIDGE_PREFIX) ? [`mcp__oxespace__${request.toolName.slice(BRIDGE_PREFIX.length)}`] : [])] : []
    const store = names.length ? policyStore() : null
    const mcpCall = mcpToolName(request.toolName)
    if (mcpCall && scope && !scope(mcpCall.server, mcpCall.tool)) {
      return { decision: 'deny', reasons: ['MCP tool unavailable for this execution.'] }
    }
    if (store && mcpCall) {
      const servers = mcpCall.server === OXESPACE_BRIDGE_KEY ? [mcpCall.server, 'oxespace'] : [mcpCall.server]
      for (const server of servers) {
        const integration = store.decide('integration.use', 'mcp:' + server, rootPath)
        if (!integration.allowed) return { decision: 'deny' as const, reasons: [policyBlockedMessage(integration, server)] }
        names.push('mcp__' + server)
      }
    }
    const organization = store ? names.map(name => store.decide('tool.use', name, rootPath)).find(verdict => !verdict.allowed) : undefined
    if (organization && !organization.allowed) return { decision: 'deny' as const, reasons: [policyBlockedMessage(organization, request.toolName!)] }

    let hostMustAsk: string | undefined
    if (request.kind === 'approval' && request.command) {
      const shell = /^(powershell|pwsh)$/i.test(request.toolName ?? '') ? 'powershell' : 'bash'
      for (const call of parseHttpCalls(request.command, shell)) {
        if (!call.host) continue
        const verdict = this.hostDecisionFor(rootPath, call.host)
        if (verdict === 'deny') {
          return { decision: 'deny' as const, reasons: [`HTTP host ${call.host} is blocked.`] }
        }
        if (verdict === 'ask' && !hostMustAsk) hostMustAsk = call.host
      }
    }

    let policy: ThreadRequestPolicy | undefined
    const confirmation = mcpCall && isCodexMcpConfirmation(request)
    const approval = confirmation
      ? { ...request, kind: 'approval' as const, nativeMethod: 'codex/mcpToolApproval', schema: undefined }
      : request
    try { policy = this.permissions.evaluate(rootPath, approval, access === 'full-access') } catch { policy = undefined }
    const combined = fullAccessPolicy(approval, policy, access)
    if (combined?.decision === 'deny') return combined
    if (mcpCall && approval.kind === 'approval' && !confirmation &&
        (scope || request.nativeMethod) && request.nativeMethod !== 'can_use_tool:' + request.toolName &&
        request.nativeMethod !== 'session/request_permission') {
      return { decision: 'ask', guarded: true, reasons: ['Review the unrecognized MCP approval.'] }
    }
    if (request.artifactReview) return { ...combined, decision: 'ask' as const, reasons: combined?.reasons ?? [] }
    // Only native tool confirmations are normalized. Forms and URLs retain their original kind.
    if (access && threadId && approval.kind === 'approval' && combined && !combined.guarded &&
        mcpCall?.server === OXESPACE_BRIDGE_KEY && coordination.has(mcpCall.tool) && this.isDelegatedWorker(threadId)) {
      return { decision: 'allow', reasons: ['Delegated worker coordination tool on its assigned task.'] }
    }
    // Preserve the existing restricted-mode behavior for other Codex elicitations, even with a saved allow.
    if (confirmation && access !== 'full-access') return undefined
    if (hostMustAsk) {
      return {
        ...(combined ?? { reasons: [] }),
        decision: 'ask' as const,
        guarded: true as const,
        reasons: [`HTTP host ${hostMustAsk} requires approval first.`, ...(combined?.reasons ?? [])]
      }
    }
    // OXE-531: a command this conversation allowed for its session is answered again, unless a rule, the organization or
    // the agent-steering guard says otherwise; the grant itself refuses what "Always allow" refuses.
    if (combined?.decision !== 'allow' && !combined?.guarded && combined?.level !== 'red' && !combined?.risk && this.sessionGrants.allows(threadId, request)) {
      return { decision: 'allow' as const, reasons: ['Allowed for the session of this conversation in OXESpace.'] }
    }
    return combined
  }

  /**
   * OXE-531: checks that `request` may be allowed for this conversation's session and returns the function that records
   * it, to run once the agent has the answer; throws, recording nothing, when it may not.
   */
  sessionGrant(id: string, request: ThreadRequest, response: ThreadRequestResponse): () => void {
    if (response.decision !== undefined && response.decision !== 'accept') throw Error('Only an approval is given for the session')
    new ThreadSessionGrants().grant(id, request, Boolean(response.updatedInput))
    return () => { this.sessionGrants.grant(id, request) }
  }

  /** The session ends (archive, delete, quit): what it allowed is forgotten. */
  endSession(id: string): void { this.sessionGrants.end(id) }

  /** The rules this conversation allowed for its session. */
  sessionRules(id: string): string[] { return this.sessionGrants.list(id) }

  /** Answers a request the permission rules decided; on any failure the person still sees the prompt. */
  async apply(id: string, request: ThreadRequest): Promise<void> {
    let policy = request.policy!
    if (policy.decision === 'allow' && mcpToolName(request.toolName)) {
      let current: ThreadRequestPolicy | undefined
      try { current = this.rechecks.get(request)?.(id) } catch { /* Revalidation failed closed. */ }
      if (current?.decision !== 'allow') {
        policy = current?.decision === 'deny' ? current : { decision: 'deny', reasons: ['MCP approval is no longer current.'] }
        request.policy = policy
      }
    }
    const allow = policy.decision === 'allow', decision = allow ? 'accept' as const : 'decline' as const
    if (request.availableDecisions && !request.availableDecisions.includes(decision)) return
    try {
      const entry = { action: 'policy', actor: 'policy', summary: (allow ? 'Allowed ' : 'Declined ') + requestSubject(request), detail: (mcpToolName(request.toolName) ? 'Provider MCP ' + request.kind + '\n' : '') + policy.reasons.join('\n') } as const
      let confirm: (() => void) | undefined
      const response = allow ? { decision, ...(request.kind === 'elicitation' ? { content: {} } : {}) } : { decision, reason: ('Blocked by an OXESpace permission rule. ' + policy.reasons.join(' ')).trim() }
      await this.resolve(id, request.id, request.generation, response,
        allow ? () => { confirm = this.reserveGrant(id, request, response, entry) } : undefined)
      if (allow) confirm?.()
      else this.audit(id, entry)
    } catch { /* Still pending: the person answers it. */ }
  }

  /** Run after the registry acquires the request but before any provider or session side effect. */
  reserveGrant(id: string, request: Pick<ThreadRequest, 'id' | 'generation' | 'command' | 'paths' | 'requestedPermissions' | 'preview' | 'artifactReview'>, response: ThreadRequestResponse, entry: AuditInput): () => void {
    const digest = createHash('sha256').update(JSON.stringify([request.id, request.generation,
      request.command, request.paths, request.requestedPermissions, request.preview, request.artifactReview?.version, response])).digest('hex')
    const summary = evidenceText(entry.summary)
    const detail = evidenceText('generation=' + request.generation + ' request=' + request.id.slice(0, 200) + ' digest=' + digest + '\n' + (entry.detail ?? ''))
    const receipt = this.permissions.audit({ ...entry, threadId: id, projectRoot: this.rootOf(id), summary: 'Grant requested, delivery unconfirmed', detail })
    return () => {
      try { this.permissions.confirmGrant(receipt, id, summary) }
      catch { /* The durable intent remains unconfirmed. Never resend a delivered grant. */ }
    }
  }

  /** Denials and informational records remain possible if storage is offline. */
  audit(id: string, entry: AuditInput): void {
    try { this.permissions.audit({ ...entry, summary: evidenceText(entry.summary), detail: entry.detail && evidenceText(entry.detail), threadId: id, projectRoot: this.rootOf(id) }) } catch { /* best effort */ }
  }

  /** Rules that answer this conversation's approvals: its project's and the global ones. */
  rules(id: string): ThreadPermissionRule[] {
    return this.permissions.rules(this.rootOf(id))
  }

  addRule(id: string, input: { kind: ThreadPermissionRule['kind']; pattern: string; decision: ThreadPermissionRule['decision']; scope: 'project' | 'global' }): ThreadPermissionRule {
    const rootPath = this.rootOf(id)
    const rule = this.permissions.add({ projectRoot: input.scope === 'global' ? null : rootPath, kind: input.kind, pattern: input.pattern, decision: input.decision })
    this.audit(id, { action: 'rule-added', actor: 'user', summary: `${rule.decision === 'allow' ? 'Allow' : 'Deny'} ${rule.kind} ${rule.pattern}${rule.projectRoot ? '' : ' (all projects)'}` })
    return rule
  }

  removeRule(id: string, ruleId: string): void {
    const rootPath = this.rootOf(id)
    const rule = this.permissions.rules(rootPath).find(value => value.id === ruleId)
    if (!rule) throw Error('That rule does not apply to this project')
    this.permissions.remove(ruleId)
    this.audit(id, { action: 'rule-removed', actor: 'user', summary: `Removed ${rule.decision} ${rule.kind} ${rule.pattern}${rule.projectRoot ? '' : ' (all projects)'}` })
  }

  autoApproveReads(): boolean { return this.permissions.autoApproveReads() }

  setAutoApproveReads(enabled: boolean): boolean {
    const value = this.permissions.setAutoApproveReads(enabled)
    this.permissions.audit({ action: 'configuration', actor: 'user', summary: value ? 'Approve read-only commands automatically: on' : 'Approve read-only commands automatically: off' })
    return value
  }

  auditLog(id: string, options: { scope?: 'thread' | 'project'; before?: number; limit?: number } = {}): ThreadAuditEntry[] {
    const rootPath = this.rootOf(id)
    return this.permissions.auditLog(options.scope === 'project' ? { projectRoot: rootPath, before: options.before, limit: options.limit } : { threadId: id, before: options.before, limit: options.limit })
  }
}
