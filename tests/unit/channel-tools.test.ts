// C4 · the channel tools an agent calls from its own conversation.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHANNEL_TOOLS } from '../../electron/main/mcp-internal/channel-tools'
import { setChannelService } from '../../electron/main/services/channels/channel-runtime'
import type { ChannelService } from '../../electron/main/services/channels/channel-application.service'

const [readTool, postTool] = CHANNEL_TOOLS
const ctx = (threadId = 'agent-thread', workspaceId = 'w') => ({ workspaceId, executionId: 'e', executionToken: 'k',
  executions: { authenticate: () => ({ owner: { kind: 'thread', id: threadId }, workspaceId }) },
  threads: Promise.resolve({ read: () => ({ thread: { title: 'Planner' } }) }) }) as never
const body = (result: { content: { text: string }[] }) => JSON.parse(result.content[0].text)
const channel = { id: 'c1', workspaceId: 'w', name: 'release', purpose: '', leadMemberId: 'm1', members: [{ id: 'm1', label: 'Ana', provider: 'claude', threadId: 'lane-1' }] }
function service() {
  const fake = { list: vi.fn(() => [channel]), read: vi.fn(() => ({ channel, events: [{ seq: 1, kind: 'result', author: { kind: 'member', label: 'Ana' }, text: 'ok' }, { seq: 2, kind: 'assigned', author: { kind: 'system' }, text: '@Ana' }], tasks: [] })), send: vi.fn(() => ({ seq: 3, taskIds: ['t'] })) }
  setChannelService(fake as unknown as ChannelService)
  return fake
}
afterEach(() => setChannelService(null))

describe('channel tools', () => {
  it('refuse while the beta is off', async () => {
    expect(body(await readTool.handler({ action: 'list' }, ctx())).error.code).toBe('CHANNELS_OFF')
    expect(body(await postTool.handler({ action: 'post', channelId: 'c1', key: 'key-12345', text: 'x' }, ctx())).error.code).toBe('CHANNELS_OFF')
  })

  it('read lists the project channels and only messages and results of one', async () => {
    service()
    expect(body(await readTool.handler({ action: 'list' }, ctx())).data).toEqual([{ id: 'c1', name: 'release', purpose: '', workspaceId: 'w', accessMode: 'read-only', members: [{ id: 'm1', label: 'Ana', provider: 'claude' }], lead: 'Ana' }])
    expect(body(await readTool.handler({ action: 'read', channelId: 'c1' }, ctx())).data.events).toEqual([{ seq: 1, kind: 'result', from: 'Ana', text: 'ok' }])
  })

  it('post is the agent own text, keyed for idempotency; a member lane and another project are refused', async () => {
    const fake = service()
    const result = body(await postTool.handler({ action: 'post', channelId: 'c1', key: 'key-12345', text: '@Ana help' }, ctx()))
    expect(result.data.taskIds).toEqual(['t'])
    expect(fake.send).toHaveBeenCalledWith('c1', '@Ana help', { kind: 'agent', threadId: 'agent-thread', label: 'Planner' }, expect.stringMatching(/^post:[0-9a-f]{64}$/))
    expect(body(await postTool.handler({ action: 'post', channelId: 'c1', key: 'key-12345', text: 'x' }, ctx('lane-1'))).error.code).toBe('MEMBER_CANNOT_POST')
    expect(body(await postTool.handler({ action: 'post', channelId: 'c1', key: 'key-12345', text: 'x' }, ctx('agent-thread', 'other'))).error.code).toBe('NOT_FOUND')
    expect(body(await postTool.handler({ action: 'post', channelId: 'c1', key: 'short', text: 'x' }, ctx())).error.code).toBe('INVALID_ARGUMENTS')
  })
})

describe('channel work tool', () => {
  const work = CHANNEL_TOOLS.find(tool => tool.descriptor.name === 'oxespace_channel_work')!
  it('answers only a member with a running task, with the service refusal code', async () => {
    const { ChannelWorkError } = await import('../../electron/main/services/channels/channel-application.service')
    const fake = { history: vi.fn(() => { throw new ChannelWorkError('NO_TASK', 'none') }), assignFrom: vi.fn(() => { throw new ChannelWorkError('REPLY_TURN', 'reply') }), replyFrom: vi.fn(async () => ({ status: 'answered', answer: 'x' })) }
    setChannelService(fake as unknown as ChannelService)
    expect(body(await work.handler({ action: 'history' }, ctx('lane-1'))).error.code).toBe('NO_TASK')
    expect(body(await work.handler({ action: 'transfer', member: 'Rui', text: 'x' }, ctx('lane-1'))).error.code).toBe('REPLY_TURN')
    expect(fake.assignFrom).toHaveBeenCalledWith('lane-1', 'Rui', 'x', true)
    expect(body(await work.handler({ action: 'reply', member: 'Rui', text: 'q?' }, ctx('lane-1'))).data).toEqual({ status: 'answered', answer: 'x' })
  })

  it('is offered only to a channel member conversation, read-only included', async () => {
    const { threadToolList, threadToolRoles } = await import('../../electron/main/services/conversation/thread-mcp')
    expect(threadToolList({})).not.toContain('oxespace_channel_work')
    expect(threadToolList({ channel: true })).toContain('oxespace_channel_work')
    const db = { prepare: (sql: string) => ({ get: () => sql.includes('channel_members') ? { 1: 1 } : undefined }) }
    expect(threadToolRoles(db, 'lane-1')).toMatchObject({ channel: true, worker: false })
  })
})
