import { describe, expect, it, vi } from 'vitest'
import { CodexConversationAdapter, type ConversationTransport } from '../../electron/main/services/conversation/codex-conversation'
import { reduceThreadEvent, type ReduceContext } from '../../electron/main/services/conversation/kernel/event-reducer'
import { recordRuntime } from '../../electron/main/services/runtime-diagnostics'
import { MESSAGE_LIMIT } from '../../shared/threadExecution'
import type { ThreadEvent, ThreadSnapshot } from '../../shared/types/thread'

vi.mock('../../electron/main/services/runtime-diagnostics', () => ({ recordRuntime: vi.fn() }))

const context: ReduceContext = {
  now: () => 100, pendingRequestCount: () => 0, invalidated: [], needsVerifiedDiff: false, needsCheckpoint: false
}

function snapshot(nativeId?: string) {
  return {
    thread: { provider: 'codex', status: 'running' },
    turns: [
      { id: 'local-A', nativeId: 'A', sequence: 1, status: 'completed', configuration: {} },
      { id: 'local-B', nativeId, sequence: 2, status: 'running', operationId: 'op-B', configuration: {} }
    ],
    events: [{ type: 'message', role: 'user', id: 'local-B', text: 'go' }]
  } as ThreadSnapshot
}

async function server() {
  let receive: (chunk: Uint8Array) => void = () => {}
  const reply = (value: unknown) => receive(Buffer.from(JSON.stringify(value) + '\n'))
  const pending = new Map<string, number>()
  const transport: ConversationTransport = {
    onData: listener => { receive = listener }, onClose: () => {}, close: async () => {},
    write(line) {
      const { method, id } = JSON.parse(line)
      if (id === undefined || !method) return
      if (['turn/start', 'thread/queue/start', 'turn/interrupt'].includes(method)) {
        pending.set(method, id)
        return
      }
      const result = method === 'thread/start' ? { thread: { id: 'session' } } : {}
      queueMicrotask(() => reply({ id, result }))
    }
  }
  const adapter = new CodexConversationAdapter(transport)
  const events: ThreadEvent[] = []
  await adapter.start({ rootPath: '/project', nativeSessionId: null }, event => events.push(event))
  const ack = async (method: string, turn?: string) => {
    await vi.waitFor(() => expect(pending.has(method)).toBe(true))
    reply({ id: pending.get(method), result: turn ? { turn: { id: turn } } : {} })
    pending.delete(method)
  }
  const first = adapter.send('first')
  await ack('turn/start', 'A')
  await first
  return {
    adapter, events, ack, pending,
    terminals: () => events.filter(e => e.type === 'completed').map(e => e.status),
    finish: (id: string, status: string) => reply({ method: 'turn/completed', params: { threadId: 'session', turn: { id, status } } })
  }
}

describe('Codex native turn ownership', () => {
  it.each(['turn/start', 'thread/queue/start'])('ignores a prior result while waiting for %s', async method => {
    const f = await server()
    try {
      f.finish('A', 'completed')
      const start = method === 'turn/start' ? f.adapter.send('second') : f.adapter.startQueued('queued')
      await vi.waitFor(() => expect(f.pending.has(method)).toBe(true))
      const offset = f.events.length
      f.finish('A', 'completed')
      f.finish('A', 'failed')
      expect(f.events).toHaveLength(offset)
      await expect(f.adapter.startQueued('third')).rejects.toThrow()
      await f.ack(method, 'B')
      await start
      expect(f.events.filter(e => e.type === 'turn-accepted').map(e => e.nativeTurnId)).toEqual(['A', 'B'])
      expect(f.terminals()).toEqual(['completed'])
      f.finish('B', 'failed')
      f.finish('B', 'completed')
      expect(f.terminals()).toEqual(['completed', 'failed'])
    } finally { await f.adapter.dispose() }
  })

  it.each(['before', 'after'])('keeps native success %s the interrupt ACK', async order => {
    const f = await server()
    try {
      vi.mocked(recordRuntime).mockClear()
      const stop = f.adapter.interrupt()
      expect(f.terminals()).toEqual([])
      if (order === 'after') {
        await f.ack('turn/interrupt')
        await stop
        expect(f.terminals()).toEqual([])
      }
      f.finish('A', 'completed')
      if (order === 'before') await f.ack('turn/interrupt')
      await stop
      f.finish('A', 'interrupted')
      expect(f.terminals()).toEqual(['completed'])
      expect(recordRuntime).toHaveBeenCalledWith('turn-interrupt', expect.objectContaining({ turn: 'A', state: 'completed' }))
    } finally { await f.adapter.dispose() }
  })

  it('keeps confirmed cancellation when a conflicting result is replayed', async () => {
    const f = await server()
    try {
      const stop = f.adapter.interrupt()
      await f.ack('turn/interrupt')
      await stop
      f.finish('A', 'interrupted')
      f.finish('A', 'completed')
      expect(f.terminals()).toEqual(['interrupted'])
    } finally { await f.adapter.dispose() }
  })
})

describe('turn projection', () => {
  it.each([undefined, 'B'])('isolates old items and ACKs with native ID %s', nativeId => {
    const s = snapshot(nativeId)
    const old: ThreadEvent[] = [
      { type: 'turn-accepted', nativeTurnId: 'A', at: 1 },
      { type: 'tool', id: 'tool', name: 'shell', detail: '', state: 'running', turnId: 'A' },
      { type: 'plan', id: 'plan', steps: [], turnId: 'local-A' },
      { type: 'turn-diff', id: 'diff', files: [], turnId: 'A' },
      { type: 'message', role: 'assistant', id: 'm', text: 'late', turnId: 'A' }
    ]
    for (const event of old) expect(reduceThreadEvent(s, event, context)).toEqual({ save: null, before: [], after: [] })
    expect(s).toEqual(snapshot(nativeId))
  })

  it('updates a background agent in place without advancing B', () => {
    const s = snapshot('B')
    const agent: ThreadEvent = { type: 'subagent', id: 'agent', action: 'spawn', turnId: 'A', state: 'running', agents: [], receiverThreadIds: [] }
    s.events.unshift(agent)
    const result = reduceThreadEvent(s, { ...agent, state: 'completed' }, context)
    expect(result).toEqual({ save: { eventsFrom: 0 }, before: [], after: [] })
    expect(s.events[0]).toMatchObject({ state: 'completed' })
    expect(s.events.slice(1)).toEqual(snapshot('B').events)
  })

  it.each([true, false])('bounds the final answer without mutating source history (streamed %s)', streamed => {
    const s = snapshot('B')
    const text = 'x'.repeat(MESSAGE_LIMIT - 1) + '🌵' + 'y'.repeat(8000)
    if (streamed) reduceThreadEvent(s, { type: 'delta', id: 'm', text }, context)
    const source: ThreadEvent = { type: 'message', role: 'assistant', phase: 'final', id: 'm', text }
    reduceThreadEvent(s, source, context)
    reduceThreadEvent(s, source, context)
    expect(s.events).toHaveLength(2)
    expect(s.events[1]).toMatchObject({ phase: 'final', textTruncated: true, originalLength: text.length, text: text.slice(0, MESSAGE_LIMIT - 1) })
    expect(source.text).toBe(text)
    expect(source.textTruncated).toBeUndefined()
  })
})
