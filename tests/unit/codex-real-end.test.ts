import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexConversationAdapter, type ConversationTransport } from '../../electron/main/services/conversation/codex-conversation'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import type { ThreadEvent } from '../../shared/types/thread'

/**
 * OXE-577: with the real Codex app-server on Windows the conversation stayed "running" ~2.6 s after its last text
 * (the app-server sends turn/completed ~2.1 s after the final answer), and Stop took 1,174 ms: the window's
 * thread.interrupt waited for the app-server's answer to turn/interrupt, which it sends only once the turn aborted.
 * This app-server answers like that real one: `turn/interrupt` and the late `turn/completed` come when the test says.
 */
function appServer() {
  let receive: (chunk: Uint8Array) => void = () => {}
  const requests: string[] = []
  const held: Array<() => void> = []
  const reply = (value: unknown) => receive(Buffer.from(JSON.stringify(value) + '\n'))
  let turns = 0
  const transport: ConversationTransport = {
    write: line => {
      const message = JSON.parse(line)
      if (!message.method || message.id === undefined) return
      requests.push(message.method)
      if (message.method === 'turn/interrupt') { held.push(() => reply({ id: message.id, result: {} })); return }
      const result = message.method === 'thread/start' ? { thread: { id: 'native-A' } } : message.method === 'turn/start' ? { turn: { id: `turn-${++turns}` } } : {}
      queueMicrotask(() => reply({ id: message.id, result }))
    },
    onData: listener => { receive = listener }, onClose: () => {}, close: vi.fn(async () => {})
  }
  return {
    transport, requests,
    notify: (method: string, params: Record<string, unknown>) => reply({ method, params: { threadId: 'native-A', ...params } }),
    /** The app-server is done with the turn: a held interrupt answers, then the turn ends. */
    finish: (turnId: string, status: 'completed' | 'interrupted') => { for (const answer of held.splice(0)) answer(); reply({ method: 'turn/completed', params: { threadId: 'native-A', turn: { id: turnId, status } } }) }
  }
}
const finalAnswer = (turnId: string, phase: string) => ({ turnId, item: { id: `msg-${turnId}`, type: 'agentMessage', text: 'Done.', phase } })

const databases: AppDatabase[] = []
afterEach(() => { for (const db of databases.splice(0)) db.close() })

describe('real Codex turn end (OXE-577)', () => {
  it("a final answer ends the turn before the app-server's late turn completed", async () => {
    const server = appServer(), events: ThreadEvent[] = []
    const adapter = new CodexConversationAdapter(server.transport)
    await adapter.start({ rootPath: '/project', nativeSessionId: null }, event => events.push(event))
    await adapter.send('Explain')
    const completed = () => events.filter(event => event.type === 'completed')
    // Commentary before a tool is not the end.
    server.notify('item/completed', finalAnswer('turn-1', 'commentary'))
    expect(completed()).toEqual([])
    server.notify('item/agentMessage/delta', { turnId: 'turn-1', itemId: 'msg-turn-1', delta: 'Done.' })
    server.notify('item/completed', finalAnswer('turn-1', 'final_answer'))
    expect(completed()).toEqual([{ type: 'completed', status: 'completed' }])
    // What still comes for the finished turn applies (the diff of the turn); its late end is not shown again.
    server.notify('turn/diff/updated', { turnId: 'turn-1', diff: '' })
    expect(events.at(-1)).toMatchObject({ type: 'turn-diff', turnId: 'turn-1' })
    // The next turn waits for the app-server's own end of this one.
    const next = adapter.send('Next')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(server.requests.filter(method => method === 'turn/start')).toHaveLength(1)
    server.finish('turn-1', 'completed')
    await next
    expect(completed()).toHaveLength(1)
    expect(server.requests.filter(method => method === 'turn/start')).toHaveLength(2)
    // The camelCase spelling is the same end.
    server.notify('item/completed', finalAnswer('turn-2', 'finalAnswer'))
    expect(completed()).toHaveLength(2)
    await adapter.dispose()
  })

  it("the window's stop answers once the turn shows stopped, not when the app-server confirms", async () => {
    const db = openInMemoryDatabase(); databases.push(db)
    db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('A', 'A', '/project-A', '1x1', 'builtin-claude')").run()
    const server = appServer()
    const manager = new ThreadManager(db, async () => new CodexConversationAdapter(server.transport), vi.fn())
    const id = manager.create({ workspaceId: 'A', projectId: 'project-A', rootPath: '/project-A', provider: 'codex' }).thread.id
    await manager.send(id, 'Write a long essay')
    server.notify('item/agentMessage/delta', { turnId: 'turn-1', itemId: 'msg', delta: 'First words' })
    const startedAt = Date.now()
    await manager.interrupt(id)
    // Answered with turn/interrupt still unanswered by the app-server.
    expect(Date.now() - startedAt).toBeLessThan(200)
    expect(server.requests).toContain('turn/interrupt')
    expect(manager.read(id).thread.status).toBe('interrupted')
    server.finish('turn-1', 'interrupted')
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(manager.read(id).events.filter(event => event.type === 'completed')).toHaveLength(1)
    await manager.stop()
  })
})
