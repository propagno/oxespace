import { createHash } from 'node:crypto'
import type { ToolContext, ToolEntry } from './tool-registry'
import { channelService } from '../services/channels/channel-runtime'
import { CHANNEL_LIMITS } from '../../../shared/types/channel'
import { ChannelWorkError } from '../services/channels/channel-application.service'

/**
 * C4 · Channels (beta) for an agent in its own conversation: list the project's channels, read one (its text is
 * fenced as another conversation's), and post a request into one. Text posted here is the agent's, never the person's:
 * members read it inside the teammate envelope, and the outcome comes back to this conversation once per task.
 * A channel member's own conversation cannot post (no loops through the tool); it works with oxespace_channel_work,
 * offered only to members' conversations, and only while they have a running task.
 */
const reply = (body: Record<string, unknown>, isError = false) => ({ content: [{ type: 'text' as const, text: JSON.stringify({ schemaVersion: 1, ...body }) }], ...(isError ? { isError: true } : {}) })
const refuse = (code: string, message: string) => reply({ status: 'error', error: { code, message, retryable: false } }, true)

function caller(ctx: ToolContext): { threadId: string; workspaceId: string } | null {
  const execution = ctx.executions?.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
  return execution && execution.owner.kind === 'thread' ? { threadId: execution.owner.id, workspaceId: execution.workspaceId } : null
}

function fields(args: unknown): Record<string, unknown> {
  return args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {}
}

export const CHANNEL_TOOLS: ToolEntry[] = [
  {
    descriptor: {
      name: 'oxespace_channels',
      description: 'Channels (beta): `list` the project channels or `read` one (channelId; `after` a seq to read on).',
      inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['list', 'read'] }, channelId: { type: 'string', maxLength: 100 }, after: { type: 'integer', minimum: 0 } }, required: ['action'], additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    requiresWorkspace: true,
    handler: async (args, ctx) => {
      const service = channelService()
      if (!service) return refuse('CHANNELS_OFF', 'Channels are a beta that is off in this app.')
      const who = caller(ctx)
      if (!who) return refuse('NO_CONVERSATION', 'Call this from a live OXESpace conversation.')
      const input = fields(args)
      if (input.action === 'list') {
        return reply({ status: 'ok', data: service.list(who.workspaceId).map(channel => ({ id: channel.id, name: channel.name, purpose: channel.purpose, members: channel.members.map(member => ({ label: member.label, provider: member.provider })), lead: channel.members.find(member => member.id === channel.leadMemberId)?.label ?? null })) })
      }
      if (typeof input.channelId !== 'string') return refuse('INVALID_ARGUMENTS', 'Pass channelId.')
      const view = service.read(input.channelId, typeof input.after === 'number' ? input.after : undefined)
      if (view.channel.workspaceId !== who.workspaceId) return refuse('NOT_FOUND', 'No such channel in this project.')
      return reply({ status: 'ok', data: {
        channel: { id: view.channel.id, name: view.channel.name },
        events: view.events.filter(event => event.kind === 'message' || event.kind === 'result' || event.kind === 'failed').map(event => ({ seq: event.seq, kind: event.kind, from: event.author.kind === 'person' ? 'person' : event.author.kind === 'system' ? 'OXESpace' : event.author.label, text: event.text, ...(event.taskId ? { taskId: event.taskId } : {}) })),
        open: view.tasks.filter(task => task.state === 'queued' || task.state === 'running').map(task => ({ taskId: task.id, member: view.channel.members.find(member => member.id === task.assigneeMemberId)?.label ?? null, state: task.state }))
      } })
    }
  },
  {
    descriptor: {
      name: 'oxespace_channels_change',
      description: 'Channels (beta): `post` a request into a channel as yourself, not the user. Start with @Name to pick members. Results come back here. A repeated key returns the first post.',
      inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['post'] }, channelId: { type: 'string', maxLength: 100 }, key: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,100}$' }, text: { type: 'string', minLength: 1, maxLength: CHANNEL_LIMITS.maxText } }, required: ['action', 'channelId', 'key', 'text'], additionalProperties: false },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    requiresWorkspace: true,
    handler: async (args, ctx) => {
      const service = channelService()
      if (!service) return refuse('CHANNELS_OFF', 'Channels are a beta that is off in this app.')
      const who = caller(ctx)
      if (!who) return refuse('NO_CONVERSATION', 'Call this from a live OXESpace conversation.')
      const input = fields(args)
      if (input.action !== 'post' || typeof input.channelId !== 'string' || typeof input.text !== 'string' || typeof input.key !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(input.key)) return refuse('INVALID_ARGUMENTS', 'Pass action "post", channelId, key and text.')
      const view = service.read(input.channelId, Number.MAX_SAFE_INTEGER)
      if (view.channel.workspaceId !== who.workspaceId) return refuse('NOT_FOUND', 'No such channel in this project.')
      if (view.channel.members.some(member => member.threadId === who.threadId)) return refuse('MEMBER_CANNOT_POST', 'You are a member of this channel: hand work on by starting your answer with @names.')
      let label = 'agent'
      try { label = (await ctx.threads)?.read(who.threadId).thread.title?.slice(0, 60) || 'agent' } catch { /* the label is only shown */ }
      const operationId = `post:${createHash('sha256').update(`${who.threadId}\u0000${input.channelId}\u0000${input.key}`).digest('hex')}`
      const result = await service.send(input.channelId, input.text, { kind: 'agent', threadId: who.threadId, label }, operationId)
      return reply({ status: 'ok', data: { ...result, next: result.note ? 'Nobody was picked: start the text with @Name of a member (see oxespace_channels list).' : 'The members are working; their results come back to this conversation.' } })
    }
  },
  {
    descriptor: {
      name: 'oxespace_channel_work',
      description: 'For a channel member while it works on a channel task. history (before?), assign or transfer (member, text) work to another member, reply (member, text up to 2000: ask and wait for the answer), result (text: post your result now), cancel (taskId you started), members (op add|remove, label, provider?, model?). A reply turn cannot assign, transfer or change members; cancel and members only in a request the person made.',
      inputSchema: { type: 'object', properties: {
        action: { type: 'string', enum: ['history', 'assign', 'transfer', 'reply', 'result', 'cancel', 'members'] },
        before: { type: 'integer', minimum: 1 }, member: { type: 'string', maxLength: 40 }, text: { type: 'string', minLength: 1, maxLength: CHANNEL_LIMITS.maxText },
        taskId: { type: 'string', maxLength: 100 }, op: { type: 'string', enum: ['add', 'remove'] }, label: { type: 'string', maxLength: 40 },
        provider: { type: 'string', enum: ['claude', 'codex', 'antigravity'] }, model: { type: 'string', maxLength: 200 }
      }, required: ['action'], additionalProperties: false },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    requiresWorkspace: true,
    handler: async (args, ctx) => {
      const service = channelService()
      if (!service) return refuse('CHANNELS_OFF', 'Channels are a beta that is off in this app.')
      const who = caller(ctx)
      if (!who) return refuse('NO_CONVERSATION', 'Call this from a live OXESpace conversation.')
      const input = fields(args)
      try {
        switch (input.action) {
          case 'history': return reply({ status: 'ok', data: service.history(who.threadId, typeof input.before === 'number' ? input.before : undefined) })
          case 'assign': case 'transfer': return reply({ status: 'ok', data: service.assignFrom(who.threadId, input.member, input.text, input.action === 'transfer') })
          case 'reply': return reply({ status: 'ok', data: await service.replyFrom(who.threadId, input.member, input.text) })
          case 'result': return reply({ status: 'ok', data: service.resultFrom(who.threadId, input.text) })
          case 'cancel': await service.cancelFrom(who.threadId, input.taskId); return reply({ status: 'ok', data: { cancelled: input.taskId } })
          case 'members': {
            const next = service.manageFrom(who.threadId, input.op, input.op === 'add' ? { label: input.label, provider: input.provider, ...(input.model ? { model: input.model } : {}) } : { label: input.label })
            return reply({ status: 'ok', data: { members: next.members.map(member => ({ label: member.label, provider: member.provider })) } })
          }
          default: return refuse('INVALID_ARGUMENTS', 'Unknown action.')
        }
      } catch (cause) {
        if (cause instanceof ChannelWorkError) return refuse(cause.code, cause.message)
        return refuse('INVALID_ARGUMENTS', cause instanceof Error ? cause.message.slice(0, 200) : 'Refused.')
      }
    }
  }
]
