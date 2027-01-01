import { createHash, randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db'
import type { AgentRuntimeChoice as Choice, AgentRuntimeState as State, AgentRuntimeTarget as Target,
  AgentSwitchCommand, AgentSwitchPreview, AgentSwitchRequest, AgentRuntimeOption } from '../../../../shared/types/agent-runtime'
import type { ConversationThread, ThreadSnapshot } from '../../../../shared/types/thread'
import { buildAgentContext } from './agent-context'
import { persistChannelAgentRuntimeSelection, type ChannelAgentRuntimeTarget } from '../channels/channel-runtime'
import { threadCapabilityManifest } from './thread-capabilities'
import { turnConfiguration } from './kernel/turn-configuration'

type Cancel = AgentSwitchCommand & { pendingOperationId: string }
type Binding = { active_scope: string | null; pending_scope: string | null; context_due: number }
type Preview = { key: string; expires: number; needsConsent: boolean }
export interface AgentRuntimePolicy {
  options(thread: ConversationThread): AgentRuntimeOption[]
  resolveMember?(target: Extract<Target, { kind: 'channelMember' }>): Promise<ChannelAgentRuntimeTarget>
  validate(thread: ConversationThread, choice: Choice): Promise<void>
  identity(thread: ConversationThread, choice: Choice): string
  owner?(thread: ConversationThread): { id: string; revision: string }
}
export interface AgentRuntimeHost {
  db: AppDatabase
  read(id: string): ThreadSnapshot
  save(snapshot: ThreadSnapshot): void
  invalidate(id: string): void
  occupied(id: string): boolean
  lock(id: string): () => void
  dispose(id: string): Promise<void>
  hydrate(id: string): Promise<void>
  history(snapshot: ThreadSnapshot): { events: ThreadSnapshot['events']; truncated: boolean }
  configuring(id: string): boolean
  drain(id: string): void
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function directAgent(t: ConversationThread): boolean {
  return t.projectId.startsWith('oxeagent:') && t.workspaceId === t.projectId && !t.parentThreadId &&
    (!t.customAgentId || t.customAgentId === 'personal:' + t.projectId.slice('oxeagent:'.length))
}
export function runtimeChoice(t: ConversationThread): Choice {
  return { provider: t.provider, accountRef: t.accountId ?? null, model: t.model, effort: t.reasoningEffort, profileId: t.agentProfileId }
}
function scope(t: ConversationThread, c: Choice, policy?: AgentRuntimePolicy): string {
  return hash([t.id, t.rootPath, t.projectId, t.agentOwnerId, t.customAgentId, c.provider, c.accountRef, c.profileId, policy?.identity(t, c)])
}
export function agentOwned(t: ConversationThread): boolean {
  return directAgent(t) || !!t.agentRuntime || !!t.customAgentId?.startsWith('channel:')
}

/** A process died after dispatch. Resuming requires an explicit decision, never an automatic retry. */
export function markUnknownDelivery(t: ConversationThread, operationId: string): void {
  const current = t.agentRuntime
  if (!current && !directAgent(t)) return
  t.agentRuntime = {
    ...current, target: current?.target ?? { kind: 'direct', conversationId: t.id },
    active: runtimeChoice(t), pending: current?.pending ?? runtimeChoice(t),
    phase: 'outcomeUnknown', reason: 'agent.deliveryUnconfirmed', revision: (current?.revision ?? 0) + 1,
    pendingOperationId: current?.pendingOperationId ?? operationId
  }
  t.queuePause = { reason: 'failed', since: Date.now() }
}
function boundaries(t: ConversationThread) {
  const config = turnConfiguration(t.pendingConfiguration ?? t)
  return [config.access, config.networkAccess, config.approvalPolicy, config.mode, config.hooksEnabled, config.disabledMcpTools]
}
function contextInfo(packet: ReturnType<typeof buildAgentContext>) {
  return { sourceCount: packet.sourceIds.length, truncated: packet.truncated, characters: packet.text.length }
}

/** One Main owner per thread. All mutation before and after a provider await is revision checked. */
export class AgentRuntime {
  policy?: AgentRuntimePolicy
  private readonly previews = new Map<string, Preview>()
  private readonly applying = new Map<string, Promise<State>>()
  constructor(private readonly host: AgentRuntimeHost) {}

  private context(snapshot: ThreadSnapshot, choice: Choice) {
    const history = this.host.history(snapshot)
    const packet = buildAgentContext(history.events, choice)
    packet.truncated ||= history.truncated
    return packet
  }

  private binding(id: string): Binding | undefined {
    return this.host.db.prepare('SELECT active_scope, pending_scope, context_due FROM agent_runtime_bindings WHERE thread_id=?').get(id) as Binding | undefined
  }

  private async resolve(target: Target): Promise<ThreadSnapshot> {
    const id = target.kind === 'direct' ? target.conversationId : (await this.policy?.resolveMember?.(target))?.threadId
    if (!id) throw Error('agent.memberUnavailable')
    const snapshot = this.host.read(id), t = snapshot.thread
    if (target.kind === 'direct') {
      if (!directAgent(t)) throw Error('agent.notDirect')
      this.owner(t)
    } else if (directAgent(t)) throw Error('agent.invalidMember')
    if (t.agentRuntime && hash(t.agentRuntime.target) !== hash(target)) throw Error('agent.targetChanged')
    return snapshot
  }

  owner(t: ConversationThread): void {
    if (!directAgent(t) || !this.policy?.owner) return
    const owner = this.policy.owner(t)
    if (t.agentOwnerId && t.agentOwnerId !== owner.id) throw Error('agent.ownerChanged')
    t.customAgentId ??= 'personal:' + t.projectId.slice('oxeagent:'.length)
    t.agentOwnerId = owner.id
    t.agentRevision = owner.revision
  }

  private state(snapshot: ThreadSnapshot, target: Target): State {
    const t = snapshot.thread
    return { target, revision: 0, phase: 'ready', ...t.agentRuntime, active: runtimeChoice(t),
      activeTurnId: snapshot.turns?.at(-1)?.status === 'running' ? snapshot.turns.at(-1)?.id : undefined }
  }
  async get(target: Target): Promise<State> {
    const snapshot = await this.resolve(target)
    if (snapshot.thread.agentRuntime?.phase === 'afterTurn' && !this.host.occupied(snapshot.thread.id)) {
      return this.apply(snapshot.thread.id)
    }
    return this.state(snapshot, target)
  }
  async choices(target: Target) {
    const { thread } = await this.resolve(target)
    return this.policy?.options(thread) ?? []
  }
  private key(t: ConversationThread, choice: Choice, sender: number) {
    return hash([sender, scope(t, choice, this.policy), choice, t.agentRuntime?.revision ?? 0, t.configurationRevision, boundaries(t)])
  }
  async preview(target: Target, choice: Choice, sender = 0): Promise<AgentSwitchPreview> {
    const snapshot = await this.resolve(target), t = snapshot.thread
    if (t.cliActive || t.archived) throw Error('agent.unavailable')
    // Discover the signed-in account before binding the preview to it. Never send a prompt here.
    try { await this.policy?.validate(t, choice) } catch (error) {
      const code = error instanceof Error ? error.message : ''
      if (code.startsWith('THREAD_AUTH_REQUIRED')) throw Error('agent.authentication', { cause: error })
      if (code.startsWith('THREAD_ACCOUNT_UNAVAILABLE')) throw Error('agent.destinationUnavailable', { cause: error })
      throw error
    }
    if (this.host.read(t.id).thread !== t) throw Error('agent.revisionConflict')
    const key = this.key(t, choice, sender)
    const nextScope = scope(t, choice, this.policy)
    const currentScope = this.binding(t.id)?.active_scope
    // A removed source account must not trap the conversation. Require fresh consent instead.
    let requiresConsent = true
    try {
      requiresConsent = nextScope !== scope(t, runtimeChoice(t), this.policy) || Boolean(currentScope && currentScope !== nextScope)
    } catch { /* A new destination was independently verified above. */ }
    for (const [id, entry] of this.previews) if (entry.expires < Date.now() || this.previews.size >= 128) this.previews.delete(id)
    const previewId = randomUUID()
    this.previews.set(previewId, { key, expires: Date.now() + 300_000, needsConsent: requiresConsent })
    return { previewId, revision: t.agentRuntime?.revision ?? 0, requiresConsent,
      disclosure: target.kind === 'direct' ? ['identity', 'conversation', 'approvedMemory'] : ['channel', 'sharedProfile'],
      context: contextInfo(this.context(snapshot, choice)) }
  }

  /** Persist the state, queue generation and receipt together, never hold SQLite across provider work. */
  private commit(snapshot: ThreadSnapshot, state: State, update: () => void): State {
    const id = snapshot.thread.id
    try {
      this.host.db.transaction(() => {
        const found = this.host.db.prepare("SELECT coalesce(json_extract(data_json, '$.agentRuntime.revision'),0) AS revision FROM conversation_threads WHERE id=?").get(id) as {revision:number} | undefined
        if (found?.revision !== state.revision - 1) throw Error('agent.revisionConflict')
        update()
        snapshot.thread.agentRuntime = state
        this.host.save(snapshot)
      })()
    } catch (error) { this.host.invalidate(id); throw error }
    return state
  }

  async change(input: AgentSwitchRequest | Cancel, sender = 0): Promise<State> {
    const { target, operationId, expectedRevision } = input
    const resolved = await this.resolve(target)
    const id = resolved.thread.id, db = this.host.db
    const snapshot = this.host.read(id), t = snapshot.thread
    const fingerprint = hash(input)
    const receipt = db.prepare('SELECT fingerprint,result_json FROM agent_switch_receipts WHERE thread_id=? AND operation_id=?').get(id, operationId) as {fingerprint:string; result_json:string} | undefined
    if (receipt) {
      if (receipt.fingerprint !== fingerprint) throw Error('agent.operationMismatch')
      return JSON.parse(receipt.result_json) as State
    }
    const current = this.state(snapshot, target)
    if (expectedRevision !== current.revision || this.applying.has(id) || this.host.configuring(id)) throw Error('agent.revisionConflict')
    if (t.cliActive || t.archived) throw Error('agent.unavailable')
    const state: State = { target, active: current.active, revision: current.revision + 1, phase: 'ready', context: current.context }
    let pendingScope: string | null = null
    if ('choice' in input) {
      const preview = this.previews.get(input.previewId)
      if (!preview || preview.expires < Date.now() || preview.key !== this.key(t, input.choice, sender)) throw Error('agent.previewExpired')
      if (preview.needsConsent && !input.consent) throw Error('agent.consentRequired')
      if (t.queue?.some(item => item.nativeId || item.state === 'unknown' || item.state === 'sending')) throw Error('agent.queueUnconfirmed')
      if (t.pendingConfiguration) throw Error('agent.configurationPending')
      pendingScope = hash([scope(t, input.choice, this.policy), boundaries(t)])
      Object.assign(state, { pending: input.choice, pendingOperationId: operationId, phase: 'afterTurn', activeTurnId: current.activeTurnId })
      this.previews.delete(input.previewId)
    } else if (!current.pending || current.pendingOperationId !== input.pendingOperationId) throw Error('agent.noPendingSwitch')
    this.commit(snapshot, state, () => {
      db.prepare('INSERT INTO agent_runtime_bindings(thread_id,pending_scope) VALUES(?,?) ON CONFLICT(thread_id) DO UPDATE SET pending_scope=excluded.pending_scope').run(id, pendingScope)
      db.prepare('INSERT INTO agent_switch_receipts VALUES(?,?,?,?,?)').run(id, operationId, fingerprint, JSON.stringify(state), Date.now())
    })
    if (state.pending && !this.host.occupied(id)) return this.apply(id)
    if (!state.pending) this.host.drain(id)
    return state
  }

  apply(id: string): Promise<State> {
    const active = this.applying.get(id)
    if (active) return active
    const run = this.activate(id).finally(() => {
      this.applying.delete(id)
      if (this.host.read(id).thread.agentRuntime?.phase === 'ready') this.host.drain(id)
    })
    this.applying.set(id, run)
    return run
  }

  private async activate(id: string): Promise<State> {
    const snapshot = this.host.read(id), t = snapshot.thread, state = t.agentRuntime!
    const choice = state.pending
    if (!choice || state.phase !== 'afterTurn' || this.host.occupied(id)) return state
    const unlock = this.host.lock(id)
    const db = this.host.db
    const finish = (next: State, proposed = snapshot, update?: () => void) => this.commit(proposed, next, () => {
      update?.()
      db.prepare('UPDATE agent_switch_receipts SET result_json=? WHERE thread_id=? AND operation_id=?')
        .run(JSON.stringify(next), id, state.pendingOperationId)
    })
    let committing = false
    try {
      const check = () => {
        if (this.host.read(id).thread !== t || t.agentRuntime !== state || t.cliActive || t.archived || t.pendingConfiguration ||
            t.background?.running || t.background?.unconfirmed || t.queue?.some(item => item.nativeId || item.state === 'unknown' || item.state === 'sending'))
          throw Error('agent.busy')
        if (directAgent(t)) this.owner(t)
        if (this.binding(id)?.pending_scope !== hash([scope(t, choice, this.policy), boundaries(t)])) throw Error('agent.scopeChanged')
        if (choice.provider === 'codex' && t.mode === 'acceptEdits') throw Error('agent.modeUnsupported')
      }
      check()
      const member = state.target.kind === 'channelMember' ? await this.policy?.resolveMember?.(state.target) : undefined
      if (state.target.kind === 'channelMember' && member?.threadId !== id) throw Error('agent.invalidMember')
      await this.policy?.validate(t, choice)
      await this.host.hydrate(id)
      if (t.nativeHistoryCursor) throw Error('agent.incompleteHistory')
      check()
      await this.host.dispose(id)
      check()
      const context = contextInfo(this.context(snapshot, choice))
      const generation = (t.generation ?? 1) + 1
      const thread: ConversationThread = { ...t, provider: choice.provider, accountId: choice.accountRef, agentProfileId: choice.profileId,
        model: choice.model, reasoningEffort: choice.effort, nativeSessionId: null, status: 'idle', generation,
        capabilities: threadCapabilityManifest(choice.provider), configurationRevision: (t.configurationRevision ?? 0) + 1,
        connection: { state: 'closed', attempt: 0, changedAt: Date.now() } }
      for (const field of ['pendingForkContext','forkFromNativeSessionId','nativeHistoryCursor','sessionModel','lastFailureCode',
        'providerObservation','contextReport','costReport','promptCache','mcpServers','failover'] as const) delete thread[field]
      const next: State = { target: state.target, revision: state.revision + 1, active: choice, phase: 'ready', context }
      committing = true
      return finish(next, { ...snapshot, thread }, () => {
        if (member) persistChannelAgentRuntimeSelection(member, choice)
        const transfer = db.prepare("UPDATE conversation_operations SET generation=? WHERE thread_id=? AND id=? AND kind='queue' AND state='created' AND generation=?")
        for (const item of thread.queue ?? []) {
          if (item.state === 'queued' && item.operationId && transfer.run(generation, id, item.operationId, generation - 1).changes !== 1) throw Error('agent.queueUnconfirmed')
        }
        db.prepare('UPDATE agent_runtime_bindings SET active_scope=?,pending_scope=NULL,context_due=1,source_ids=NULL,delivered_turn_id=NULL WHERE thread_id=?')
          .run(scope(t, choice, this.policy), id)
      })
    } catch (error) {
      if (committing) throw error
      const message = error instanceof Error ? error.message : ''
      const reason = /^agent\.[a-zA-Z]+$/.test(message) ? message : message.startsWith('THREAD_AUTH_REQUIRED') ? 'agent.authentication' : 'agent.destinationUnavailable'
      return finish({ ...state, revision: state.revision + 1, phase: reason === 'agent.scopeChanged' ? 'needsConsent' : 'blocked', reason })
    } finally { unlock() }
  }

  assertScope(t: ConversationThread) {
    if (this.binding(t.id)?.active_scope !== scope(t, runtimeChoice(t), this.policy)) throw Error('agent.scopeChanged')
  }

  /** Construct transient text only at dispatch. Never write it into the user message or the thread row. */
  packet(snapshot: ThreadSnapshot) {
    const t = snapshot.thread
    const binding = this.binding(t.id)
    if (!binding?.active_scope) return
    if (binding.active_scope !== scope(t, runtimeChoice(t), this.policy)) throw Error('agent.scopeChanged')
    if (!binding.context_due) return
    return this.context(snapshot, runtimeChoice(t))
  }

  acknowledge(id: string, turnId: string, generation: number, sources: string[]): void {
    const current = this.host.read(id)
    if (current.thread.generation !== generation || current.turns?.at(-1)?.id !== turnId) return
    this.host.db.prepare('UPDATE agent_runtime_bindings SET context_due=0,source_ids=?,delivered_turn_id=? WHERE thread_id=? AND context_due=1')
      .run(JSON.stringify(sources), turnId, id)
  }
}
