// Front C/D2 · channels on the phone: read-only topics, only for a phone that listed `channels.read`, and nothing of a
// member's model, account, thread or the project's path leaves the desktop.
import { describe, expect, test } from 'vitest'
import { RemoteConnection, type ConnectionHost, type FrameSocket, type RemoteTopicFrame, type RemoteTopicSource } from '../../electron/main/services/remote/connection'
import { createChannelTopics } from '../../electron/main/services/remote/channel-topics'
import type { RemoteChannelsRead, RemoteDesktop } from '../../electron/main/services/remote/desktop'
import { REMOTE_SUBSCRIPTIONS } from '../../shared/remote/protocol'
import type { Channel, ChannelEvent, ChannelTask } from '../../shared/types/channel'

const ROOT = 'C:\\work\\shop'
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

function fixture() {
  const channel: Channel = {
    id: 'c1', workspaceId: 'w1', projectId: 'p', rootPath: ROOT, name: 'release', purpose: `Ship ${ROOT}\\src\\app.ts`, leadMemberId: 'm1', createdAt: 1,
    members: [
      { id: 'm1', channelId: 'c1', label: 'Ana', provider: 'claude', model: 'secret-model', threadId: 'thread-ana', createdAt: 1 },
      { id: 'm2', channelId: 'c1', label: 'Rui', provider: 'codex', createdAt: 1 }
    ]
  }
  const archived: Channel = { ...channel, id: 'c2', name: 'old', archivedAt: 5, members: [] }
  const events: ChannelEvent[] = [
    { seq: 1, channelId: 'c1', kind: 'message', author: { kind: 'person' }, text: 'ship it', createdAt: 10 },
    { seq: 2, channelId: 'c1', kind: 'result', author: { kind: 'member', memberId: 'm1', label: 'Ana' }, text: `done in ${ROOT}\\dist`, createdAt: 11 }
  ]
  const tasks: ChannelTask[] = [{ id: 't1', channelId: 'c1', rootRequestSeq: 1, assigneeMemberId: 'm2', kind: 'work', resultPosted: false, text: 'private task text', author: { kind: 'person' }, state: 'running', revision: 1, createdAt: 1, updatedAt: 1 }]
  const listeners = new Set<(id: string) => void>()
  const host: RemoteChannelsRead = {
    list: workspaceId => workspaceId === 'w1' ? [channel, archived] : [],
    read: (id, after) => {
      const target = id === 'c1' ? channel : id === 'c2' ? archived : null
      if (!target) throw new Error('No such channel')
      const mine = id === 'c1' ? events : []
      return { channel: target, events: after === undefined ? mine.slice(-200) : mine.filter(event => event.seq > after), tasks: id === 'c1' ? tasks : [] }
    },
    onChanged: listener => { listeners.add(listener); return () => { listeners.delete(listener) } }
  }
  let enabled = true
  const desktop = { roots: () => [ROOT], workspaces: () => [{ id: 'w1', name: 'Shop', rootPath: ROOT, active: true, panes: [], color: null }], channels: () => enabled ? host : null } as unknown as RemoteDesktop
  const topics = createChannelTopics(desktop, 60_000, 0)
  const watch = (source: RemoteTopicSource, request: Parameters<RemoteTopicSource['open']>[0]) => {
    const frames: RemoteTopicFrame[] = []
    const handle = source.open(request, frame => { frames.push(frame) })
    return { frames, handle }
  }
  return { topics, events, listeners, watch, off: () => { enabled = false }, change: (id: string) => listeners.forEach(listener => listener(id)) }
}

describe('front C/D2 · channel topics', () => {
  test('the list: names, providers, lead and busy; no model, thread, task text or path; archived left out', () => {
    const { topics, watch } = fixture()
    const { frames, handle } = watch(topics.channels, {})
    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({ kind: 'snapshot', data: { enabled: true, channels: [{ id: 'c1', name: 'release', openTasks: 1, lastSeq: 2, members: [{ label: 'Ana', provider: 'claude', lead: true, busy: false }, { label: 'Rui', provider: 'codex', lead: false, busy: true }] }] } })
    const wire = JSON.stringify(frames)
    for (const leak of ['secret-model', 'thread-ana', 'private task text', 'C:\\\\work', 'old']) expect(wire, leak).not.toContain(leak)
    handle?.close()
  })

  test('while the beta is off the list says so, and a channel is not found', () => {
    const { topics, watch, off } = fixture()
    off()
    const { frames, handle } = watch(topics.channels, {})
    expect(frames[0]).toMatchObject({ kind: 'snapshot', data: { enabled: false, channels: [] } })
    handle?.close()
    expect(topics.channel.open({ target: 'c1' }, () => {})).toBeNull()
  })

  test('a channel: the newest lines, then only what is appended to it, resumed by its cursor', async () => {
    const { topics, events, watch, change } = fixture()
    expect(topics.channel.open({ target: 'nope' }, () => {})).toBeNull()
    expect(topics.channel.open({ target: 'c2' }, () => {})).toBeNull()
    const { frames, handle } = watch(topics.channel, { target: 'c1' })
    expect(frames[0]).toMatchObject({ kind: 'snapshot', cursor: 'ch.2', data: { channel: { id: 'c1', name: 'release' }, hasMore: false, events: [{ seq: 1, from: 'person', text: 'ship it' }, { seq: 2, from: 'member', label: 'Ana', kind: 'result' }] } })
    expect(JSON.stringify(frames)).not.toContain('C:\\\\work')
    events.push({ seq: 3, channelId: 'c1', kind: 'message', author: { kind: 'agent', threadId: 'thread-x', label: 'Planner' }, text: 'and docs?', createdAt: 12 })
    change('other')
    await settle()
    expect(frames).toHaveLength(1)
    change('c1')
    await settle()
    expect(frames[1]).toMatchObject({ kind: 'event', cursor: 'ch.3', data: { events: [{ seq: 3, from: 'agent', label: 'Planner', text: 'and docs?' }] } })
    expect(JSON.stringify(frames[1])).not.toContain('thread-x')
    handle?.close()

    const resumed = watch(topics.channel, { target: 'c1', cursor: 'ch.1' })
    expect(resumed.frames.map(frame => frame.kind)).toEqual(['event'])
    expect((resumed.frames[0].data as { events: Array<{ seq: number }> }).events.map(event => event.seq)).toEqual([2, 3])
    resumed.handle?.close()
  })
})

describe('front C/D2 · only a phone that listed channels.read', () => {
  const source: RemoteTopicSource = { open: (_request, emit) => { emit({ kind: 'snapshot', seq: 1, schemaVersion: 1, data: { enabled: true, channels: [] } }); return { close() {} } } }
  const connect = (features?: string[]) => {
    const host: ConnectionHost = {
      desktopName: 'Desk', now: () => 0, isRevoked: () => false, takeCommand: () => ({ ok: true }), topic: () => source,
      authenticate: () => ({ ok: true, deviceId: 'd', expiresAt: 10_000, result: { accessToken: 't', expiresInMs: 10_000 } }),
      authenticated: () => {}, seen: () => {}, closed: () => {}
    }
    const sent: Array<Record<string, unknown>> = []
    const socket: FrameSocket = { sendText: text => { sent.push(JSON.parse(text)); return true }, close: () => {}, isOpen: true }
    const connection = new RemoteConnection('10.0.0.2', host)
    connection.attach(socket)
    connection.receive(JSON.stringify({ type: 'hello', versions: [1] }))
    connection.receive(JSON.stringify({ type: 'auth', id: 'a', accessToken: 't', ...(features ? { features } : {}) }))
    return { connection, sent }
  }

  test('the topics exist and the desktop says it serves them', () => {
    expect(REMOTE_SUBSCRIPTIONS).toEqual(expect.arrayContaining(['channels', 'channel']))
    const { connection, sent } = connect()
    expect(sent[0].features).toContain('channels.read')
    connection.closed()
  })

  test.each(['channels', 'channel'])('%s is forbidden to an older phone and served to one that listed it', topic => {
    const older = connect()
    older.connection.receive(JSON.stringify({ type: 'subscribe', id: 's', topic, ...(topic === 'channel' ? { target: 'c1' } : {}) }))
    expect(older.sent.at(-1)).toMatchObject({ type: 'error', id: 's', code: 'forbidden' })
    older.connection.closed()
    const newer = connect(['channels.read'])
    newer.connection.receive(JSON.stringify({ type: 'subscribe', id: 's', topic, ...(topic === 'channel' ? { target: 'c1' } : {}) }))
    expect(newer.sent.some(frame => frame.type === 'ack' && frame.id === 's')).toBe(true)
    expect(newer.sent.some(frame => frame.type === 'snapshot')).toBe(true)
    newer.connection.closed()
  })
})
