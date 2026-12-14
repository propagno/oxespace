import { describe, expect, it, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { CodexConversationAdapter, type ConversationTransport } from '../../electron/main/services/conversation/codex-conversation'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import { ThreadHistory } from '../../electron/main/services/conversation/thread-history'

describe('Codex settled tool reconciliation', () => {
  it('only patches an unknown result in the original turn and never advances its successor', async () => {
    const db = openInMemoryDatabase()
    db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('A', 'A', '/project-A', '1x1', 'builtin-codex')").run()
    let receive = (_data: Uint8Array): void => {}
    const emit = (message: unknown) => receive(Buffer.from(JSON.stringify(message) + '\n'))
    let turn = 0
    const transport: ConversationTransport = {
      write: line => {
        const request = JSON.parse(line)
        if (!request.method || request.id === undefined) return
        const result = request.method === 'thread/start' || request.method === 'thread/resume' ? { thread: { id: 'thread' } }
          : request.method === 'turn/start' ? { turn: { id: 'turn-' + ++turn } } : {}
        queueMicrotask(() => emit({ id: request.id, result }))
      },
      onData: handler => { receive = handler },
      onClose: () => {},
      close: vi.fn(async () => {})
    }
    const manager = new ThreadManager(db, async () => new CodexConversationAdapter(transport), vi.fn())
    try {
      const id = manager.create({ workspaceId: 'A', projectId: 'project-A', rootPath: '/project-A', provider: 'codex', access: 'workspace-write' }).thread.id
      const tools = () => manager.read(id).events.filter(e => e.type === 'tool')
      const item = (turnId: string, status: string, tool = 'same', threadId = 'thread') => emit({
        method: status === 'inProgress' ? 'item/started' : 'item/completed',
        params: { threadId, turnId, item: { id: tool, type: 'commandExecution', command: 'npm test', status } }
      })
      const finish = (turnId: string, status: string) => emit({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: turnId, status } } })
      await manager.send(id, 'First')
      await vi.waitFor(() => expect(manager.read(id).turns?.at(-1)?.nativeId).toBe('turn-1'))
      item('turn-1', 'inProgress')
      finish('turn-1', 'completed')
      await vi.waitFor(() => expect(tools()).toMatchObject([{ state: 'unknown' }]))
      await manager.send(id, 'Second')
      await vi.waitFor(() => expect(manager.read(id).turns?.at(-1)?.nativeId).toBe('turn-2'))
      item('turn-2', 'inProgress')
      item('turn-1', 'completed', 'orphan')
      item('turn-1', 'completed', 'same', 'foreign')
      item('turn-1', 'inProgress')
      finish('turn-1', 'completed')
      expect(tools().map(t => t.state)).toEqual(['unknown', 'running'])
      item('turn-1', 'failed')
      item('turn-1', 'failed')
      item('turn-1', 'completed')
      expect(tools().map(t => t.state)).toEqual(['failed', 'running'])
      expect(manager.read(id).thread.status).toBe('running')
      expect(manager.read(id).events.filter(e => e.type === 'completed')).toHaveLength(1)
      const persisted = new ThreadHistory(db).replayExecution(id).events.filter(e => e.type === 'tool')
      expect(persisted.map(t => t.state)).toEqual(['failed', 'running'])
      expect(persisted[0]).not.toHaveProperty('reconcileOnly')
      finish('turn-2', 'interrupted')
      item('turn-2', 'completed')
      expect(tools().map(t => t.state)).toEqual(['failed', 'completed'])
      expect(manager.read(id).thread.status).toBe('interrupted')
      expect(manager.read(id).events.filter(e => e.type === 'completed')).toHaveLength(2)
    } finally {
      await manager.stop()
      db.close()
    }
  })
})
