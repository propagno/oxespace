import type { Channel, ChannelAccessMode, ChannelMember } from '../../../../shared/types/channel'
import type { ThreadAttachment, ThreadConfiguration, ThreadEvent, ThreadModelCatalog, ThreadProvider, ThreadSnapshot } from '../../../../shared/types/thread'
import type { ThreadManager } from '../conversation/thread-manager'

/** The part of the conversation manager a lane uses (a fake in tests). */
export type LaneThreads = Pick<ThreadManager, 'create' | 'read' | 'send' | 'subscribe' | 'interrupt'> & {
  configure(id: string, input: ThreadConfiguration, revision: number): Promise<ThreadSnapshot>
  command?(id: string, text: string): Promise<unknown>
  models?(id: string): Promise<ThreadModelCatalog>
}

function laneAccessConfig(mode: ChannelAccessMode | undefined): Pick<ThreadConfiguration, 'access' | 'approvalPolicy' | 'networkAccess'> {
  if (mode === 'full') return { access: 'full-access', approvalPolicy: 'never', networkAccess: true }
  if (mode === 'ask') return { access: 'workspace-write', approvalPolicy: 'on-request', networkAccess: false }
  return { access: 'read-only', approvalPolicy: 'on-request', networkAccess: false }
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
    const accessCfg = laneAccessConfig(member.accessMode ?? channel.accessMode)
    const agentRef = member.agentSlug ?? member.agentId
    const customAgentId = agentRef ? (agentRef.startsWith('personal:') ? agentRef : `personal:${agentRef}`) : undefined
    if (member.threadId) {
      try {
        const existing = threads.read(member.threadId)
        if (existing.thread.access !== accessCfg.access || existing.thread.approvalPolicy !== accessCfg.approvalPolicy || existing.thread.networkAccess !== accessCfg.networkAccess) {
          await threads.configure(member.threadId, accessCfg, existing.thread.configurationRevision ?? 0).catch(() => {})
        }
        return member.threadId
      } catch { /* Deleted: a new one below. */ }
    }
    const snapshot = threads.create({ workspaceId: channel.workspaceId, projectId: channel.projectId, rootPath: channel.rootPath, provider: member.provider })
    const id = snapshot.thread.id
    bind(id)
    if (threads.command) await threads.command(id, `/rename #${channel.name} · @${member.label}`.slice(0, 90)).catch(() => {})
    await threads.configure(id, {
      ...accessCfg,
      mode: 'default',
      hooksEnabled: false,
      ...(member.model ? { model: member.model } : {}),
      ...(customAgentId ? { customAgentId } : {})
    }, snapshot.thread.configurationRevision ?? 0)
    return id
  }

  /**
   * A helper conversation of the channel (the router on the lead's model, the summarizer on a cheap one): read-only, no
   * network, approvals never asked (so nothing waits on the person) and no OXESpace tools. `model` '' with
   * `cheapest` picks the provider's cheap model once.
   */
  async helper(channel: Channel, purpose: 'router' | 'summary', provider: ThreadProvider, model: string, stored: string | null, save: (threadId: string) => void, cheapest = false): Promise<string> {
    const threads = await this.threads
    if (stored) { try { threads.read(stored); return stored } catch { /* Deleted: a new one. */ } }
    const snapshot = threads.create({ workspaceId: channel.workspaceId, projectId: channel.projectId, rootPath: channel.rootPath, provider })
    const id = snapshot.thread.id
    save(id)
    if (threads.command) await threads.command(id, `/rename #${channel.name} · ${purpose}`.slice(0, 90)).catch(() => {})
    let chosen = model || undefined
    if (cheapest && threads.models) chosen = cheapestModel(await threads.models(id).catch(() => ({ models: [] }))) ?? chosen
    await threads.configure(id, { access: 'read-only', approvalPolicy: 'never', networkAccess: false, mode: 'default', hooksEnabled: false, disabledMcpTools: ['oxespace-delegation/*'], ...(chosen ? { model: chosen } : {}) },
      snapshot.thread.configurationRevision ?? 0)
    return id
  }

  /** Whether the conversation is free for a new turn. */
  async idle(threadId: string): Promise<boolean> {
    try { const status = (await this.threads).read(threadId).thread.status; return status !== 'running' && status !== 'approval' } catch { return false }
  }

  /** Sends the assignment and waits for the turn to end; the answer is the assistant text of that turn. */
  async run(threadId: string, text: string, timeoutMs = this.timeoutMs, attachments?: ThreadAttachment[]): Promise<LaneOutcome> {
    const threads = await this.threads
    const before = threads.read(threadId).events.length
    let unsubscribe = () => {}
    const ended = new Promise<LaneOutcome>(resolve => {
      const timer = setTimeout(() => { unsubscribe(); void threads.interrupt(threadId).catch(() => {}); resolve({ status: 'interrupted', text: '' }) }, timeoutMs)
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
    try { await threads.send(threadId, text, attachmentIds?.length ? attachmentIds : undefined) } catch (cause) { unsubscribe(); return { status: 'failed', text: cause instanceof Error ? cause.message : String(cause) } }
    return ended
  }

  async stop(threadId: string): Promise<void> {
    const threads = await this.threads
    const status = threads.read(threadId).thread.status
    if (status === 'running' || status === 'approval') await threads.interrupt(threadId).catch(() => {})
  }
}
