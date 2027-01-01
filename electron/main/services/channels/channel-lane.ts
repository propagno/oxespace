import type { Channel, ChannelAccessMode, ChannelMember } from '../../../../shared/types/channel'
import type { ThreadAttachment, ThreadConfiguration, ThreadEvent, ThreadModelCatalog, ThreadProvider, ThreadSnapshot } from '../../../../shared/types/thread'
import { memberAccess } from './channel-repository'
import type { ThreadManager } from '../conversation/thread-manager'

/** The part of the conversation manager a lane uses (a fake in tests). */
export type LaneThreads = Pick<ThreadManager, 'create' | 'read' | 'send' | 'subscribe' | 'interrupt'> & {
  configure(id: string, input: ThreadConfiguration, revision: number): Promise<ThreadSnapshot>
  command?(id: string, text: string): Promise<unknown>
  models?(id: string): Promise<ThreadModelCatalog>
}

export function laneAccessConfig(mode: ChannelAccessMode | undefined): Pick<ThreadConfiguration, 'access' | 'approvalPolicy' | 'networkAccess'> {
  if (mode === 'full') return { access: 'full-access', approvalPolicy: 'never', networkAccess: true }
  if (mode === 'ask') return { access: 'workspace-write', approvalPolicy: 'on-request', networkAccess: false }
  return { access: 'read-only', approvalPolicy: 'on-request', networkAccess: false }
}

export function laneAgentId(member: ChannelMember): string | undefined {
  if (!member.agentId && !member.agentSlug) return undefined
  if (!member.agentId || !member.agentSlug || !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(member.agentSlug)) throw new Error('Invalid channel agent')
  return `channel:${member.agentSlug}`
}

function matchesPolicy(thread: ThreadSnapshot['thread'], policy: ThreadConfiguration): boolean {
  return thread.access === policy.access && thread.approvalPolicy === policy.approvalPolicy &&
    thread.networkAccess === policy.networkAccess && thread.mode === policy.mode && thread.hooksEnabled === false &&
    (thread.customAgentId ?? null) === (policy.customAgentId ?? null) && !thread.pendingConfiguration &&
    (!policy.disabledMcpTools || policy.disabledMcpTools.every(tool => thread.disabledMcpTools?.includes(tool)))
}

function assertScope(thread: ThreadSnapshot['thread'], channel: Channel, provider: ThreadProvider): void {
  if (thread.archived || thread.workspaceId !== channel.workspaceId || thread.projectId !== channel.projectId ||
    thread.rootPath !== channel.rootPath || thread.provider !== provider || thread.cliActive) throw new Error('Channel conversation mismatch')
}

/** A cheap model of a catalog (the summarizer's): the first whose name says so, else the default. */
export function cheapestModel(catalog: ThreadModelCatalog): string | undefined {
  const cheap = catalog.models.find(model => /haiku|mini|flash|lite|nano|small/i.test(`${model.id} ${model.label}`))
  return cheap?.id ?? catalog.defaultModel
}

export interface LaneOutcome { status: 'done' | 'failed' | 'interrupted'; text: string }

/** How long a member may work on one assignment, approvals included, before the channel stops waiting. */
export const LANE_TIMEOUT_MS = 60 * 60_000

/**
 * C3 · A member's own conversation in a channel: one per (channel, member), kept across assignments so the member
 * remembers its earlier work. It runs in the channel's project folder (no worktree), read-only with approvals on
 * request and no network; the person can open it like any conversation and answer its approvals there.
 */
export class ChannelLanes {
  constructor(private readonly threads: Promise<LaneThreads>, private readonly timeoutMs = LANE_TIMEOUT_MS) {}

  /** The member's conversation, created on its first assignment; `bind` keeps the id with the member. */
  async ensure(channel: Channel, member: ChannelMember, bind: (threadId: string) => void): Promise<string> {
    const threads = await this.threads
    const policy: ThreadConfiguration = {
      ...laneAccessConfig(memberAccess(channel, member)), mode: 'default', hooksEnabled: false,
      customAgentId: laneAgentId(member) ?? null
    }
    if (member.channelId !== channel.id) throw new Error('Channel member mismatch')
    let snapshot: ThreadSnapshot | undefined
    if (member.threadId) {
      try { snapshot = threads.read(member.threadId) } catch { /* Deleted. */ }
      if (snapshot) {
        const existing = snapshot.thread
        assertScope(existing, channel, member.provider)
        if (existing.id !== member.threadId) throw new Error('Channel conversation mismatch')
        if (matchesPolicy(existing, policy)) return existing.id
        if (existing.status === 'running' || existing.status === 'approval') throw new Error('Channel conversation busy')
        // Do not resume a native session that may already contain private instructions.
        if (existing.customAgentId?.startsWith('personal:') && (existing.nativeSessionId || snapshot.events.length)) snapshot = undefined
      }
    }
    const fresh = !snapshot
    snapshot ??= threads.create({ workspaceId: channel.workspaceId, projectId: channel.projectId, rootPath: channel.rootPath, provider: member.provider })
    const id = snapshot.thread.id
    if (fresh && threads.command) await threads.command(id, `/rename #${channel.name} · @${member.label}`.slice(0, 90)).catch(() => {})
    await threads.configure(id, { ...policy, ...(fresh && member.model ? { model: member.model } : {}) }, snapshot.thread.configurationRevision ?? 0)
    const configured = threads.read(id).thread
    assertScope(configured, channel, member.provider)
    if (!matchesPolicy(configured, policy)) throw new Error('Channel access configuration was not applied')
    if (fresh) bind(id)
    return id
  }

  /**
   * A helper conversation of the channel (the router on the lead's model, the summarizer on a cheap one): read-only, no
   * network, approvals never asked (so nothing waits on the person) and no OXESpace tools. `model` '' with
   * `cheapest` picks the provider's cheap model once.
   */
  async helper(channel: Channel, purpose: 'router' | 'summary', provider: ThreadProvider, model: string, stored: string | null, save: (threadId: string) => void, cheapest = false): Promise<string> {
    const threads = await this.threads
    const policy: ThreadConfiguration = {
      access: 'read-only', approvalPolicy: 'never', networkAccess: false, mode: 'default', hooksEnabled: false,
      customAgentId: null, disabledMcpTools: ['oxespace-delegation/*']
    }
    if (stored) {
      let existing: ThreadSnapshot | undefined
      try { existing = threads.read(stored) } catch { /* Deleted. */ }
      if (existing) {
        assertScope(existing.thread, channel, provider)
        if (!matchesPolicy(existing.thread, policy)) throw new Error('Unsafe channel helper configuration')
        return stored
      }
    }
    const snapshot = threads.create({ workspaceId: channel.workspaceId, projectId: channel.projectId, rootPath: channel.rootPath, provider })
    const id = snapshot.thread.id
    if (threads.command) await threads.command(id, `/rename #${channel.name} · ${purpose}`.slice(0, 90)).catch(() => {})
    let chosen = model || undefined
    if (cheapest && threads.models) chosen = cheapestModel(await threads.models(id).catch(() => ({ models: [] }))) ?? chosen
    await threads.configure(id, { ...policy, ...(chosen ? { model: chosen } : {}) }, snapshot.thread.configurationRevision ?? 0)
    const configured = threads.read(id).thread
    assertScope(configured, channel, provider)
    if (!matchesPolicy(configured, policy)) throw new Error('Unsafe channel helper configuration')
    save(id)
    return id
  }

  /** Whether the conversation is free for a new turn. */
  async idle(threadId: string): Promise<boolean> {
    try { const status = (await this.threads).read(threadId).thread.status; return status !== 'running' && status !== 'approval' } catch { return false }
  }

  /** Sends the assignment and waits for the turn to end; the answer is the assistant text of that turn. */
  async run(threadId: string, text: string, timeoutMs = this.timeoutMs, attachments?: ThreadAttachment[]): Promise<LaneOutcome> {
    const threads = await this.threads
    const snapshot = threads.read(threadId)
    if (snapshot.thread.status === 'running' || snapshot.thread.status === 'approval') throw new Error('Channel conversation busy')
    const before = snapshot.events.length
    let timer: ReturnType<typeof setTimeout>
    let unsubscribe = () => {}
    const ended = new Promise<LaneOutcome>(resolve => {
      timer = setTimeout(() => { unsubscribe(); void threads.interrupt(threadId).catch(() => {}); resolve({ status: 'interrupted', text: '' }) }, timeoutMs)
      const check = () => {
        let events: ThreadEvent[]
        try { events = threads.read(threadId).events.slice(before) } catch { clearTimeout(timer); unsubscribe(); resolve({ status: 'failed', text: 'The member\'s conversation is gone.' }); return }
        const completed = events.find((event): event is Extract<ThreadEvent, { type: 'completed' }> => event.type === 'completed')
        if (!completed) return
        clearTimeout(timer); unsubscribe()
        const answer = events.filter((event): event is Extract<ThreadEvent, { type: 'message' }> => event.type === 'message' && event.role === 'assistant').map(event => event.text).join('\n\n').trim()
        resolve(completed.status === 'completed' ? { status: 'done', text: answer }
          : { status: completed.status, text: answer || completed.failure?.message || completed.error || '' })
      }
      unsubscribe = threads.subscribe(threadId, check)
      queueMicrotask(check)
    })
    const attachmentIds = attachments?.length ? attachments.map(a => a.id).filter(Boolean) : undefined
    try { await threads.send(threadId, text, attachmentIds?.length ? attachmentIds : undefined) } catch (cause) { clearTimeout(timer!); unsubscribe(); return { status: 'failed', text: cause instanceof Error ? cause.message : String(cause) } }
    return ended
  }

  async stop(threadId: string): Promise<void> {
    const threads = await this.threads
    const status = threads.read(threadId).thread.status
    if (status === 'running' || status === 'approval') await threads.interrupt(threadId).catch(() => {})
  }
}
