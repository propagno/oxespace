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
      description: 'Channels: `list` project or all channels (`scope`: workspace|all) or `read` one (channelId; `after` a seq to read on).',
      inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['list', 'read'] }, scope: { type: 'string', enum: ['workspace', 'all'] }, channelId: { type: 'string', maxLength: 100 }, after: { type: 'integer', minimum: 0 } }, required: ['action'], additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    requiresWorkspace: true,
    handler: async (args, ctx) => {
      const service = channelService()
      if (!service) return refuse('CHANNELS_OFF', 'Channels are disabled in this app.')
      const who = caller(ctx)
      if (!who) return refuse('NO_CONVERSATION', 'Call this from a live OXESpace conversation.')
      const input = fields(args)
      if (input.action === 'list') {
        const list = input.scope === 'all' ? service.listAll() : service.list(who.workspaceId)
        return reply({ status: 'ok', data: list.map(channel => ({
          id: channel.id, name: channel.name, purpose: channel.purpose, workspaceId: channel.workspaceId, rootPath: channel.rootPath, accessMode: channel.accessMode ?? 'read-only',
          members: channel.members.map(member => ({ id: member.id, label: member.label, provider: member.provider, ...(member.model ? { model: member.model } : {}), ...(member.agentSlug ? { agentSlug: member.agentSlug, agentName: member.agentName, agentFace: member.agentFace } : {}), ...(member.accessMode ? { accessMode: member.accessMode } : {}) })),
          lead: channel.members.find(member => member.id === channel.leadMemberId)?.label ?? null
        })) })
      }
      if (typeof input.channelId !== 'string') return refuse('INVALID_ARGUMENTS', 'Pass channelId.')
      const view = service.read(input.channelId, typeof input.after === 'number' ? input.after : undefined)
      if (view.channel.workspaceId !== who.workspaceId && view.channel.workspaceId !== 'personal') return refuse('NOT_FOUND', 'No such channel in this project.')
      return reply({ status: 'ok', data: {
        channel: { id: view.channel.id, name: view.channel.name, purpose: view.channel.purpose, accessMode: view.channel.accessMode ?? 'read-only', rootPath: view.channel.rootPath },
        members: view.channel.members.map(member => ({ id: member.id, label: member.label, provider: member.provider, ...(member.agentSlug ? { agentSlug: member.agentSlug, agentName: member.agentName } : {}) })),
        events: view.events.filter(event => event.kind === 'message' || event.kind === 'result' || event.kind === 'failed').map(event => ({ seq: event.seq, kind: event.kind, from: event.author.kind === 'person' ? 'person' : event.author.kind === 'system' ? 'OXESpace' : event.author.label, text: event.text, ...(event.attachments?.length ? { attachments: event.attachments.map(a => ({ name: a.name, path: a.path, mimeType: a.mimeType })) } : {}), ...(event.taskId ? { taskId: event.taskId } : {}) })),
        open: view.tasks.filter(task => task.state === 'queued' || task.state === 'running').map(task => ({ taskId: task.id, member: view.channel.members.find(member => member.id === task.assigneeMemberId)?.label ?? null, state: task.state }))
      } })
    }
  },
  {
    descriptor: {
      name: 'oxespace_channels_change',
      description: 'Channels: `post` a message/request into a channel, or manage channels (`create`, `update`, `archive`, `delete`, `add_member`, `remove_member`, `set_lead`, `pause_chain`). Members can link a personal OxeAgent via `agentSlug`.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['post', 'create', 'update', 'archive', 'delete', 'add_member', 'remove_member', 'set_lead', 'pause_chain'] },
          channelId: { type: 'string', maxLength: 100 },
          key: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,100}$' },
          text: { type: 'string', minLength: 1, maxLength: CHANNEL_LIMITS.maxText },
          name: { type: 'string', minLength: 1, maxLength: CHANNEL_LIMITS.maxNameLength },
          purpose: { type: 'string', maxLength: CHANNEL_LIMITS.maxPurposeLength },
          scope: { type: 'string', enum: ['workspace', 'personal'] },
          accessMode: { type: 'string', enum: ['read-only', 'ask', 'full'] },
          label: { type: 'string', maxLength: 40 },
          agentSlug: { type: 'string', maxLength: 100 },
          provider: { type: 'string', enum: ['claude', 'codex', 'antigravity'] },
          model: { type: 'string', maxLength: 200 },
          memberId: { type: ['string', 'null'], maxLength: 100 },
          members: {
            type: 'array',
            maxItems: CHANNEL_LIMITS.maxMembers,
            items: {
              type: 'object',
              properties: {
                agentSlug: { type: 'string', maxLength: 100 },
                label: { type: 'string', maxLength: 40 },
                provider: { type: 'string', enum: ['claude', 'codex', 'antigravity'] },
                model: { type: 'string', maxLength: 200 },
                accessMode: { type: 'string', enum: ['read-only', 'ask', 'full'] }
              },
              additionalProperties: false
            }
          }
        },
        required: ['action'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    requiresWorkspace: true,
    handler: async (args, ctx) => {
      const service = channelService()
      if (!service) return refuse('CHANNELS_OFF', 'Channels are disabled in this app.')
      const who = caller(ctx)
      if (!who) return refuse('NO_CONVERSATION', 'Call this from a live OXESpace conversation.')
      const input = fields(args)
      const action = input.action
      try {
        if (action === 'create') {
          if (typeof input.name !== 'string' || !input.name.trim()) return refuse('INVALID_ARGUMENTS', 'Pass name.')
          const isPersonal = input.scope === 'personal'
          const wsRow = !isPersonal && ctx.db ? ctx.db.prepare('SELECT root_path FROM workspaces WHERE id = ?').get(who.workspaceId) as { root_path: string } | undefined : undefined
          const created = service.create({
            workspaceId: isPersonal ? 'personal' : who.workspaceId,
            projectId: isPersonal ? 'personal' : who.workspaceId,
            rootPath: isPersonal ? undefined : wsRow?.root_path,
            name: input.name,
            purpose: typeof input.purpose === 'string' ? input.purpose : undefined,
            accessMode: typeof input.accessMode === 'string' ? input.accessMode as 'read-only' | 'ask' | 'full' : undefined
          })
          let current = created
          if (Array.isArray(input.members)) {
            for (const entry of input.members) {
              if (!entry || typeof entry !== 'object') continue
              const m = entry as Record<string, unknown>
              current = service.addMember(current.id, {
                agentSlug: typeof m.agentSlug === 'string' ? m.agentSlug : undefined,
                label: typeof m.label === 'string' ? m.label : undefined,
                provider: typeof m.provider === 'string' ? m.provider as 'claude' | 'codex' | 'antigravity' : undefined,
                model: typeof m.model === 'string' ? m.model : undefined,
                accessMode: typeof m.accessMode === 'string' ? m.accessMode as 'read-only' | 'ask' | 'full' : undefined
              })
            }
          }
          return reply({ status: 'ok', data: current })
        }
        if (typeof input.channelId !== 'string') return refuse('INVALID_ARGUMENTS', 'Pass channelId.')
        const view = service.read(input.channelId, Number.MAX_SAFE_INTEGER)
        if (view.channel.workspaceId !== who.workspaceId && view.channel.workspaceId !== 'personal') return refuse('NOT_FOUND', 'No such channel in this project.')
        if (action === 'update') {
          const updated = service.update(input.channelId, {
            ...(typeof input.name === 'string' ? { name: input.name } : {}),
            ...(typeof input.purpose === 'string' ? { purpose: input.purpose } : {}),
            ...(typeof input.accessMode === 'string' ? { accessMode: input.accessMode as 'read-only' | 'ask' | 'full' } : {})
          })
          return reply({ status: 'ok', data: updated })
        }
        if (action === 'archive') {
          service.archive(input.channelId)
          return reply({ status: 'ok', data: { channelId: input.channelId, archived: true } })
        }
        if (action === 'delete') {
          service.delete(input.channelId)
          return reply({ status: 'ok', data: { channelId: input.channelId, deleted: true } })
        }
        if (action === 'add_member') {
          const updated = service.addMember(input.channelId, {
            agentSlug: typeof input.agentSlug === 'string' ? input.agentSlug : undefined,
            label: typeof input.label === 'string' ? input.label : undefined,
            provider: typeof input.provider === 'string' ? input.provider as 'claude' | 'codex' | 'antigravity' : undefined,
            model: typeof input.model === 'string' ? input.model : undefined,
            accessMode: typeof input.accessMode === 'string' ? input.accessMode as 'read-only' | 'ask' | 'full' : undefined
          })
          return reply({ status: 'ok', data: updated })
        }
        if (action === 'remove_member') {
          const targetId = typeof input.memberId === 'string'
            ? input.memberId
            : typeof input.label === 'string'
              ? view.channel.members.find(m => m.label.toLowerCase() === input.label!.toString().replace(/^@/, '').toLowerCase())?.id
              : undefined
          if (!targetId) return refuse('NOT_FOUND', 'Pass memberId or label of an existing member.')
          const updated = service.removeMember(input.channelId, targetId)
          return reply({ status: 'ok', data: updated })
        }
        if (action === 'set_lead') {
          const leadId = input.memberId === null
            ? null
            : typeof input.memberId === 'string'
              ? input.memberId
              : typeof input.label === 'string'
                ? (view.channel.members.find(m => m.label.toLowerCase() === input.label!.toString().replace(/^@/, '').toLowerCase())?.id ?? null)
                : null
          const updated = service.setLead(input.channelId, leadId)
          return reply({ status: 'ok', data: updated })
        }
        if (action === 'pause_chain') {
          const result = service.pauseChain(input.channelId, { kind: 'agent', threadId: who.threadId, label: 'agent' })
          return reply({ status: 'ok', data: result })
        }
        if (action !== 'post' || typeof input.text !== 'string' || typeof input.key !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(input.key)) {
          return refuse('INVALID_ARGUMENTS', 'Pass action "post", channelId, key and text.')
        }
        if (view.channel.members.some(member => member.threadId === who.threadId)) return refuse('MEMBER_CANNOT_POST', 'You are a member of this channel: hand work on by starting your answer with @names.')
        let label = 'agent'
        try { label = (await ctx.threads)?.read(who.threadId).thread.title?.slice(0, 60) || 'agent' } catch { /* the label is only shown */ }
        const operationId = `post:${createHash('sha256').update(`${who.threadId}\u0000${input.channelId}\u0000${input.key}`).digest('hex')}`
        const result = await service.send(input.channelId, input.text, { kind: 'agent', threadId: who.threadId, label }, operationId)
        return reply({ status: 'ok', data: { ...result, next: result.note ? 'Nobody was picked: start the text with @Name of a member (see oxespace_channels list).' : 'The members are working; their results come back to this conversation.' } })
      } catch (cause) {
        return refuse('CHANNEL_ERROR', cause instanceof Error ? cause.message : String(cause))
      }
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
