import { describe, expect, it, vi } from 'vitest'
import { CodexConversationAdapter, type ConversationTransport } from '../../electron/main/services/conversation/codex-conversation'
import type { ThreadEvent } from '../../shared/types/thread'

/**
 * The next turn waits for the app-server's own end of the turn.
 * Like the real app-server, this one answers `turn/interrupt` only once the turn is aborted (here: when `abort()` runs).
 */
function appServer(interruptError?: string) {
  let receive: (chunk: Uint8Array) => void = () => {}
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  const held: Array<() => void> = []
  const reply = (value: unknown) => receive(Buffer.from(JSON.stringify(value) + '\n'))
  let turns = 0
  const transport: ConversationTransport = {
    write: line => {
      const message = JSON.parse(line)
      if (!message.method || message.id === undefined) return
      requests.push({ method: message.method, params: message.params ?? {} })
      if (message.method === 'turn/interrupt') {
        held.push(() => reply(interruptError ? { id: message.id, error: { code: -32600, message: interruptError } } : { id: message.id, result: {} }))
        return
      }
      const result = message.method === 'thread/start' ? { thread: { id: 'native-A' } } : message.method === 'turn/start' ? { turn: { id: `turn-${++turns}` } } : {}
      queueMicrotask(() => reply({ id: message.id, result }))
    },
    onData: listener => { receive = listener }, onClose: () => {}, close: vi.fn(async () => {})
  }
  const events: ThreadEvent[] = []
  const adapter = new CodexConversationAdapter(transport)
  return {
    adapter, events, requests,
    notify: (method: string, params: Record<string, unknown>) => reply({ method, params: { threadId: 'native-A', ...params } }),
    /** The app-server finishes aborting: the held interrupt answers and the turn ends. */
    abort: (turnId: string) => { for (const answer of held.splice(0)) answer(); reply({ method: 'turn/completed', params: { threadId: 'native-A', turn: { id: turnId, status: 'interrupted' } } }) },
    completed: () => events.filter(event => event.type === 'completed'),
    start: () => adapter.start({ rootPath: '/project', nativeSessionId: null }, event => events.push(event))
  }
}
const settled = async <T>(promise: Promise<T>): Promise<boolean> => {
  let done = false
  void promise.then(() => { done = true }, () => { done = true })
  for (let i = 0; i < 20; i++) await Promise.resolve()
  return done
}

describe('Codex stop (OXE-520)', () => {
  it('keeps the turn live until native cancellation and then drops late events', async () => {
    const f = appServer()
    await f.start()
    await f.adapter.send('Long task')
    f.notify('item/agentMessage/delta', { turnId: 'turn-1', itemId: 'answer', delta: 'Working' })
    const stopping = f.adapter.interrupt()
    expect(f.completed()).toEqual([])
    expect(await settled(stopping)).toBe(false)
    f.notify('item/agentMessage/delta', { turnId: 'turn-1', itemId: 'answer', delta: ' still' })
    expect(f.events.at(-1)).toMatchObject({ type: 'delta', text: ' still' })
    f.abort('turn-1')
    await stopping
    expect(f.completed()).toEqual([{ type: 'completed', status: 'interrupted' }])
    const before = f.events.length
    f.notify('item/agentMessage/delta', { turnId: 'turn-1', itemId: 'answer', delta: ' still' })
    f.notify('item/started', { turnId: 'turn-1', item: { id: 'cmd', type: 'commandExecution', command: 'npm test' } })
    expect(f.events).toHaveLength(before)
    expect(f.completed()).toHaveLength(1)
    expect(f.requests.filter(request => request.method === 'turn/interrupt')).toHaveLength(1)
    await f.adapter.dispose()
  })

  it("the next Codex turn waits for the stopped turn's native end", async () => {
    const f = appServer()
    await f.start()
    await f.adapter.send('Long task')
    const stopping = f.adapter.interrupt()
    const next = f.adapter.send('Next task')
    expect(await settled(next)).toBe(false)
    expect(f.requests.filter(request => request.method === 'turn/start')).toHaveLength(1)
    f.abort('turn-1')
    await Promise.all([stopping, next])
    expect(f.requests.filter(request => request.method === 'turn/start')).toHaveLength(2)
    expect(f.events.at(-1)).toMatchObject({ type: 'turn-accepted', nativeTurnId: 'turn-2' })
    f.notify('item/agentMessage/delta', { turnId: 'turn-2', itemId: 'second', delta: 'Shown' })
    expect(f.events.at(-1)).toMatchObject({ type: 'delta', text: 'Shown' })
    await f.adapter.dispose()
    // A refused stop leaves the same turn running.
    const g = appServer('Different error')
    await g.start()
    await g.adapter.send('Long task')
    const refused = g.adapter.interrupt()
    g.abort('none')
    await expect(refused).rejects.toThrow()
    expect(g.completed()).toEqual([])
    expect(g.events.some(event => event.type === 'continuation-started')).toBe(false)
    g.notify('item/agentMessage/delta', { turnId: 'turn-1', itemId: 'answer', delta: 'Visible' })
    expect(g.events.at(-1)).toMatchObject({ type: 'delta', text: 'Visible' })
    await g.adapter.dispose()
  })
})
