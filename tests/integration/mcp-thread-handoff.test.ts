import { randomUUID } from 'node:crypto'
import { describe, expect, test, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { ExecutionRegistry } from '../../electron/main/services/execution-registry'
import { findTool, type ToolContext } from '../../electron/main/mcp-internal/tool-registry'
import type { ConversationThread, ThreadSnapshot } from '../../shared/types/thread'

describe('MCP normal Thread handoff', () => {
  test('creates once, sends once, and limits the destination to its origin', async () => {
    const db = openInMemoryDatabase()
    try {
      const root = process.cwd(), now = Date.now()
      const source: ConversationThread = { id: randomUUID(), workspaceId: 'thread:project', projectId: 'project', rootPath: root,
        provider: 'codex', nativeSessionId: null, title: 'Source', pinned: false, status: 'running', createdAt: now, updatedAt: now, generation: 1 }
      db.prepare('INSERT INTO thread_projects (id, identity, root_path, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('project', root, root, 'Project', now, now)
      db.prepare('INSERT INTO thread_project_contexts (project_id, root_path) VALUES (?, ?)').run('project', root)
      db.prepare('INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json) VALUES (?, ?, ?, ?, ?)')
        .run(source.id, source.workspaceId, source.projectId, JSON.stringify(source), '[]')
      const snapshots = new Map<string, ThreadSnapshot>([[source.id, { thread: source, events: [] }]])
      const manager = {
        read: (id: string) => { const value = snapshots.get(id); if (!value) throw new Error('Thread not found'); return value },
        create: (context: Pick<ConversationThread, 'workspaceId' | 'projectId' | 'rootPath' | 'provider'>) => {
          const thread: ConversationThread = { ...context, id: randomUUID(), nativeSessionId: null, title: 'New thread', pinned: false, status: 'idle', createdAt: now, updatedAt: now, generation: 1 }
          db.prepare('INSERT INTO conversation_threads (id, workspace_id, thread_project_id, data_json, events_json) VALUES (?, ?, ?, ?, ?)')
            .run(thread.id, thread.workspaceId, thread.projectId, JSON.stringify(thread), '[]')
          const snapshot = { thread, events: [] }
          snapshots.set(thread.id, snapshot)
          return snapshot
        },
        send: vi.fn(async () => undefined)
      }
      const executions = new ExecutionRegistry({ db })
      const env = executions.register({ owner: { kind: 'thread', id: source.id }, workspaceId: source.workspaceId, cwd: root })
      const ctx = { db, threads: Promise.resolve(manager), executions, workspaceId: source.workspaceId,
        executionId: env.OXESPACE_EXECUTION_ID, executionToken: env.OXESPACE_EXECUTION_TOKEN } as unknown as ToolContext
      const create = findTool('oxespace_thread_create')!
      const send = findTool('oxespace_thread_send')!
      const first = JSON.parse((await create.handler({ key: 'create-123' }, ctx)).content[0].text!) as { threadId: string; created: boolean }
      const repeated = JSON.parse((await create.handler({ key: 'create-123' }, ctx)).content[0].text!) as { threadId: string; created: boolean }
      expect(first.created).toBe(true)
      expect(repeated).toMatchObject({ threadId: first.threadId, created: false })
      await expect(create.handler({ key: 'create-123', provider: 'claude' }, ctx)).rejects.toThrow('different Thread creation')
      await expect(create.handler({ key: 'create-123', gitRef: 'different' }, ctx)).rejects.toThrow('different Thread creation')
      executions.register({ owner: { kind: 'thread', id: first.threadId }, workspaceId: source.workspaceId, cwd: root })
      expect(executions.forOwner({ kind: 'thread', id: first.threadId })).toMatchObject({ rootExecutionId: ctx.executionId, depth: 1 })
      expect(db.prepare('SELECT COUNT(*) AS n FROM mcp_thread_handoffs').get()).toEqual({ n: 1 })
      const message = { threadId: first.threadId, key: 'send-12345', text: `${root}\\screenshots` }
      await expect(send.handler(message, { ...ctx, threads: Promise.reject(new Error('Service restarting')) })).rejects.toThrow('Service restarting')
      const submitted = await send.handler(message, ctx)
      expect(JSON.parse(submitted.content[0].text!)).toMatchObject({ threadId: first.threadId, state: 'submitted' })
      expect(JSON.parse((await send.handler(message, ctx)).content[0].text!)).toMatchObject({ repeated: true, state: 'submitted' })
      expect(manager.send).toHaveBeenCalledOnce()
      await expect(send.handler({ ...message, threadId: source.id, key: 'send-other' }, ctx)).rejects.toThrow('not created by this origin')
      await expect(send.handler({ ...message, text: 'different' }, ctx)).rejects.toThrow('different message')

      // The origin reads back what happened in its destination, incrementally.
      const read = findTool('oxespace_thread_read')!
      const destination = manager.read(first.threadId)
      destination.events.push({ type: 'message', id: 'u1', role: 'user', text: 'Investigate' }, { type: 'tool', id: 't1', name: 'Bash', state: 'completed', detail: 'ls' }, { type: 'message', id: 'a1', role: 'assistant', text: 'Found it' })
      destination.thread.status = 'idle'
      const page = JSON.parse((await read.handler({ threadId: first.threadId }, ctx)).content[0].text!) as { messages: { role: string; text: string }[]; cursor: number; status: string }
      expect(page.status).toBe('idle')
      expect(page.messages).toEqual([{ role: 'user', text: 'Investigate' }, { role: 'assistant', text: 'Found it' }])
      destination.events.push({ type: 'message', id: 'a2', role: 'assistant', text: 'x'.repeat(5000) })
      const next = JSON.parse((await read.handler({ threadId: first.threadId, cursor: page.cursor }, ctx)).content[0].text!) as { messages: { text: string }[]; truncated?: boolean }
      expect(next.messages).toHaveLength(1)
      expect(next.messages[0].text.length).toBeLessThan(5000)
      expect(next.truncated).toBe(true)
      destination.events.push(...Array.from({ length: 12 }, (_, i) => ({ type: 'message' as const, id: 'long-' + i, role: 'assistant' as const, text: String(i).padEnd(4000, '.') })))
      const large = JSON.parse((await read.handler({ threadId: first.threadId, cursor: 4 }, ctx)).content[0].text!)
      expect(large).toMatchObject({ hasMore: true, cursor: 12 })
      const rest = JSON.parse((await read.handler({ threadId: first.threadId, cursor: large.cursor }, ctx)).content[0].text!)
      expect(rest.messages[0].text).toMatch(/^8\./)
      expect(rest.hasMore).toBe(false)
      // Conversations outside this origin's lineage stay private.
      await expect(read.handler({ threadId: source.id }, ctx)).rejects.toThrow('not created by this origin')
      manager.send.mockRejectedValueOnce(new Error('Lost acknowledgement'))
      const uncertain = { ...message, key: 'send-unknown' }
      const deliveries = await Promise.all([send.handler(uncertain, ctx), send.handler(uncertain, ctx)])
      expect(deliveries.map(reply => JSON.parse(reply.content[0].text!).delivery)).toEqual(['unknown', 'unknown'])
      expect(JSON.parse((await send.handler(uncertain, ctx)).content[0].text!)).toMatchObject({ state: 'unknown', repeated: true })
      expect(manager.send).toHaveBeenCalledTimes(2)
      const pending = [
        send.handler({ ...message, key: 'send-expired' }, ctx),
        create.handler({ key: 'create-expired' }, ctx),
        findTool('oxespace_thread_read')!.handler({ threadId: first.threadId }, ctx)
      ]
      executions.endOwner({ kind: 'thread', id: source.id })
      for (const operation of pending) await expect(operation).rejects.toThrow()
      expect(manager.send).toHaveBeenCalledTimes(2)
      expect(snapshots.size).toBe(2)
    } finally { db.close() }
  })
})
