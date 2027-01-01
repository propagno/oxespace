import type { ThreadAttachment, ThreadProvider } from './thread'

/** The channels' IPC (IPC_CHANNELS.channel). */
export const CHANNEL_IPC = {
  state: 'channel:state', list: 'channel:list', listAll: 'channel:list-all', create: 'channel:create', update: 'channel:update', addMember: 'channel:add-member',
  removeMember: 'channel:remove-member', setLead: 'channel:set-lead', archive: 'channel:archive', delete: 'channel:delete', send: 'channel:send', cancel: 'channel:cancel',
  pauseChain: 'channel:pause-chain', read: 'channel:read', changed: 'channel:changed'
} as const

/**
 * Front C · Channels (beta, off by default). A room in one project where the person and several agents work together.
 * Each member keeps its own provider and model, so Claude, Codex and Antigravity can share a channel. A message is
 * routed to members (an @mention, everyone, the only open task, the only member or else the lead), each member works in
 * its own persistent conversation (read-only, approvals on request) and its answer is posted back in the channel.
 * A member that starts its answer with @mentions hands work on, within the limits below.
 */
export const CHANNEL_LIMITS = {
  maxMembers: 8,
  maxNameLength: 60,
  maxPurposeLength: 500,
  maxText: 16_000,
  /** Tasks the members may start on their own (by @mention) for one message of the person. */
  maxAutoAssignPerRoot: 8,
  /** Members working at the same time in one channel; the rest wait in order. */
  maxActiveAssign: 2,
  /** Explicit short questions per request. Work never returns to a previous assignee. */
  maxReplyPerRequest: 2,
  /** Characters of channel context a member gets with an assignment. */
  contextBudget: 120_000,
  /** The assignment is repeated after the context when it is this short. */
  repeatAssignmentUnder: 2_000,
  /** Events a read returns at most. */
  pageSize: 200,
  /** Characters one page of oxespace_channel_work history returns. */
  historyPage: 24_000,
  /** Characters of a reply (a short question another member waits on). */
  maxReplyText: 2_000,
  /** How long the router and a reply wait before giving up. */
  routerTimeoutMs: 120_000,
  replyTimeoutMs: 10 * 60_000,
  /** Global and per-project active work, shared with delegation (delegation-application.service). */
  globalActive: 12,
  projectActive: 4
} as const

/** A member label: what follows @ in a message. */
export const CHANNEL_MEMBER_LABEL = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/

export type ChannelAccessMode = 'read-only' | 'ask' | 'full'

export interface ChannelMemberFace {
  shape: string
  color: string
  eyeStyle: string
}

export interface ChannelMember {
  id: string
  channelId: string
  label: string
  provider: ThreadProvider
  model?: string
  /** Personal OxeAgent linked to this member (~/.oxespace/agents/<slug>). */
  agentId?: string
  agentSlug?: string
  agentName?: string
  agentRole?: string
  agentFace?: ChannelMemberFace
  accessMode?: ChannelAccessMode
  /** The member's own conversation in this channel, once it worked once. */
  threadId?: string
  createdAt: number
}

export interface Channel {
  id: string
  workspaceId: string
  projectId: string
  rootPath: string
  name: string
  purpose: string
  accessMode?: ChannelAccessMode
  leadMemberId: string | null
  createdAt: number
  archivedAt?: number
  members: ChannelMember[]
}

export type ChannelAuthor =
  | { kind: 'person' }
  | { kind: 'member'; memberId: string; label: string }
  /** An agent in its own conversation that posted with oxespace_channels_change. */
  | { kind: 'agent'; threadId: string; label: string }
  | { kind: 'system' }

export type ChannelEventKind = 'message' | 'assigned' | 'result' | 'failed' | 'interrupted' | 'cancelled' | 'transferred' | 'note'

export interface ChannelEvent {
  seq: number
  channelId: string
  kind: ChannelEventKind
  author: ChannelAuthor
  text: string
  attachments?: ThreadAttachment[]
  taskId?: string
  memberId?: string
  /** Why a message reached no member, or why a hand-off was refused (a code the window translates). */
  code?: ChannelNoteCode
  createdAt: number
}

export type ChannelNoteCode = 'channelLeadRequired' | 'autoAssignLimit' | 'replyLimit' | 'unknownMember' | 'noMembers'
  /** The router read the message and found nothing for a member to do. */
  | 'routerIdle'
  /** The router's answer could not be read: the lead takes the message. */
  | 'routerFallback'
  /** Delegation and channel work together reached their active limit; the task waits. */
  | 'delegationLimit'

export type ChannelTaskState = 'queued' | 'running' | 'done' | 'failed' | 'interrupted' | 'cancelled'

export interface ChannelTask {
  id: string
  channelId: string
  /** The person's message (or an agent's post) the work started from. */
  rootRequestSeq: number
  assigneeMemberId: string
  parentTaskId?: string
  /** `reply`: a short question another member waits on; it cannot assign, transfer or manage members. */
  kind: 'work' | 'reply'
  /** The member posted its result with the tool: its final answer is not posted again. */
  resultPosted: boolean
  text: string
  author: ChannelAuthor
  state: ChannelTaskState
  revision: number
  createdAt: number
  updatedAt: number
}

export interface ChannelView {
  channel: Channel
  events: ChannelEvent[]
  tasks: ChannelTask[]
}

export interface ChannelCreateInput { workspaceId?: string; projectId?: string; rootPath?: string; name: string; purpose?: string; accessMode?: ChannelAccessMode }
export interface ChannelMemberInput { label?: string; provider?: ThreadProvider; model?: string; agentId?: string; agentSlug?: string; accessMode?: ChannelAccessMode }
/** Retry references the existing failed assignment. Its text, attachments and recipient stay in main. */
export type ChannelSendInput = string | { text: string; attachments?: ThreadAttachment[] } | { retryTaskId: string }
export interface ChannelSendResult { seq: number; taskIds: string[]; note?: ChannelNoteCode }

export interface ChannelApi {
  /** Whether the beta is on (Settings is not involved: `channelsBeta` in experimental.json or OXESPACE_EXPERIMENTAL_CHANNELS). */
  state(): Promise<{ enabled: boolean }>
  list(workspaceId: string): Promise<Channel[]>
  listAll?(): Promise<Channel[]>
  create(input: ChannelCreateInput): Promise<Channel>
  update(channelId: string, input: { name?: string; purpose?: string; accessMode?: ChannelAccessMode }): Promise<Channel>
  addMember(channelId: string, input: ChannelMemberInput): Promise<Channel>
  removeMember(channelId: string, memberId: string): Promise<Channel>
  setLead(channelId: string, memberId: string | null): Promise<Channel>
  archive(channelId: string): Promise<void>
  delete?(channelId: string): Promise<void>
  send(channelId: string, body: ChannelSendInput): Promise<ChannelSendResult>
  cancel(channelId: string, taskId: string): Promise<void>
  pauseChain?(channelId: string): Promise<{ cancelled: number }>
  read(channelId: string, after?: number): Promise<ChannelView>
  /** Called with the channel id whenever its events or tasks change. */
  onChanged(listener: (channelId: string) => void): () => void
}
