import { afterEach, describe, expect, it, vi } from 'vitest'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import { ClaudeConversationAdapter } from '../../electron/main/services/conversation/claude-conversation'
import { ThreadHistory } from '../../electron/main/services/conversation/thread-history'
import type { ThreadEvent } from '../../shared/types/thread'

const databases: AppDatabase[] = []
afterEach(() => { for (const db of databases.splice(0)) db.close() })

/** The orchestrator over the real Claude adapter, with the CLI's stdio replaced by this fixture. */
function fixture() {
  const db = openInMemoryDatabase(); databases.push(db)
  db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('A', 'A', '/project-A', '1x1', 'builtin-claude')").run()
  const cli = { writes: [] as Record<string, unknown>[], data: (_chunk: Uint8Array) => {}, close: () => {} }
  const emit = (event: unknown) => cli.data(Buffer.from(JSON.stringify(event) + '\n'))
  const factory = vi.fn(async () => new ClaudeConversationAdapter(() => ({
    write: (text: string) => {
      const message = JSON.parse(text) as Record<string, unknown>
      cli.writes.push(message)
      if (message.type === 'control_request' && message.request_id === 'initialize') emit({ type: 'control_response', response: { request_id: 'initialize', subtype: 'success', response: {} } })
    },
    endInput: () => {}, onData: callback => { cli.data = callback }, onClose: callback => { cli.close = callback }, close: vi.fn(async () => cli.close())
  })))
  const manager = new ThreadManager(db, factory, vi.fn())
  const id = manager.create({ workspaceId: 'A', projectId: 'project-A', rootPath: '/project-A', provider: 'codex', access: 'workspace-write' }).thread.id
  return { db, manager, id, cli, emit }
}

const request = (events: ThreadEvent[], id: string) => events.find((event): event is Extract<ThreadEvent, { type: 'request' }> => event.type === 'request' && event.id === id)
const task = (events: ThreadEvent[]) => events.find((event): event is Extract<ThreadEvent, { type: 'subagent' }> => event.type === 'subagent')

// OXE-585: a background agent asked for permission while its parent turn was ending.
describe('a background agent prompt across the end of its turn', () => {
  it.each(['completed', 'failed'] as const)('survives a %s parent, is answered after the turn and lets the task complete', async status => {
    const f = fixture()
    await f.manager.send(f.id, 'Count the lines of notes.txt in a background agent')
    await vi.waitFor(() => expect(f.cli.writes.some(message => message.type === 'user')).toBe(true))
    f.emit({ type: 'system', subtype: 'init', session_id: 'native-1' })
    f.emit({ type: 'system', subtype: 'task_started', task_id: 'count', tool_use_id: 'toolu_count', description: 'Count lines of notes.txt', task_type: 'local_agent', uuid: 'b1' })
    f.emit({ type: 'control_request', request_id: 'child-bash', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'touch notes.lock', description: 'Mark notes.txt' }, tool_use_id: 'toolu_bash', agent_id: 'count' } })
    f.emit(status === 'failed'
      ? { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Synthetic turn failure', uuid: 'b2' }
      : { type: 'result', subtype: 'success', result: 'The agent is running; I will follow up.', uuid: 'b2' })

    await vi.waitFor(() => expect(f.manager.read(f.id).turns?.at(-1)?.status).toBe(status))
    const after = f.manager.read(f.id)
    expect(after.thread.status).toBe('approval')
    expect(after.thread.lastTurnStatus).toBe(status)
    const page = new ThreadHistory(f.db).readWindow(f.id, 1)
    expect(page.events.some(event => event.type === 'request')).toBe(false)
    expect(page.pendingRequests).toMatchObject([{ id: 'child-bash', state: 'pending' }])
    expect(Object.values(page.deliveries ?? {})).toMatchObject([{ state: 'delivered' }])
    expect(request(after.events, 'child-bash')?.request).toMatchObject({ state: 'pending', taskId: 'count' })
    // What the approval surfaces and the notifier read: the prompt is still listed for the person.
    expect(new ThreadHistory(f.db).pendingRequestsOf(f.id)).toEqual([expect.objectContaining({ id: 'child-bash', taskId: 'count', state: 'pending' })])
    expect(task(after.events)).toMatchObject({ state: 'running' })
    // Nothing was answered for the person when the turn ended.
    expect(f.cli.writes.some(message => message.type === 'control_response')).toBe(false)

    await f.manager.respond(f.id, 'child-bash', { decision: 'accept' })
    expect(f.cli.writes).toContainEqual(expect.objectContaining({ type: 'control_response', response: expect.objectContaining({ subtype: 'success', request_id: 'child-bash', response: expect.objectContaining({ behavior: 'allow' }) }) }))
    const answered = f.manager.read(f.id)
    expect(request(answered.events, 'child-bash')?.request).toMatchObject({ state: 'resolved', resolution: 'approved' })
    expect(answered.thread.status).toBe(status === 'completed' ? 'idle' : status)
    expect(answered.thread.lastTurnStatus).toBe(status)

    f.emit({ type: 'system', subtype: 'task_notification', task_id: 'count', status: 'completed', summary: 'Count lines of notes.txt', result: { content: [{ type: 'text', text: 'notes.txt has 12 lines.' }] }, uuid: 'b3' })
    await vi.waitFor(() => expect(task(f.manager.read(f.id).events)).toMatchObject({ state: 'completed', agents: [{ status: 'completed', message: 'notes.txt has 12 lines.' }] }))
    expect(f.manager.read(f.id).thread.background).toBeUndefined()
    await f.manager.stop()
  })

  it('expires the prompt and ends the task when the agent process ends', async () => {
    const f = fixture()
    await f.manager.send(f.id, 'Count the lines of notes.txt in a background agent')
    await vi.waitFor(() => expect(f.cli.writes.some(message => message.type === 'user')).toBe(true))
    f.emit({ type: 'system', subtype: 'init', session_id: 'native-1' })
    f.emit({ type: 'system', subtype: 'task_started', task_id: 'count', description: 'Count lines of notes.txt', uuid: 'e1' })
    f.emit({ type: 'control_request', request_id: 'child-bash', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'touch notes.lock' }, agent_id: 'count' } })
    f.emit({ type: 'result', subtype: 'success', uuid: 'e2' })
    await vi.waitFor(() => expect(f.manager.read(f.id).thread.status).toBe('approval'))

    f.cli.close()
    await vi.waitFor(() => expect(request(f.manager.read(f.id).events, 'child-bash')?.request).toMatchObject({ state: 'cancelled', resolution: 'connection-lost' }))
    const ended = f.manager.read(f.id)
    expect(task(ended.events)).toMatchObject({ state: 'interrupted', completedAt: expect.any(Number) })
    expect(ended.thread.status).toBe('idle')
    expect(ended.thread.background).toBeUndefined()
    await expect(f.manager.respond(f.id, 'child-bash', { decision: 'accept' })).rejects.toThrow()
    await f.manager.stop()
  })
})
