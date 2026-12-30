import { describe, expect, it, vi } from 'vitest'
import { ClaudeConversationAdapter } from '../electron/main/services/conversation/claude-conversation'
import type { ThreadConfiguration, ThreadEvent } from '../shared/types/thread'

function fixture() {
  const turns: { args: string[]; data: (chunk: Uint8Array) => void; close: () => void; input: string; writes: unknown[]; ended: boolean }[] = []
  const adapter = new ClaudeConversationAdapter(args => {
    const turn = { args, data: (_chunk: Uint8Array) => {}, close: () => {}, input: '', writes: [] as unknown[], ended: false }
    turns.push(turn)
    return { write: text => { const message = JSON.parse(text); turn.writes.push(message); if (message.type === 'control_request' && message.request_id === 'initialize') turn.data(Buffer.from(JSON.stringify({ type: 'control_response', response: { request_id: 'initialize', subtype: 'success', response: {} } }) + '\n')); if (message.type === 'user') turn.input = message.message.content }, endInput: () => { turn.ended = true },
      onData: callback => { turn.data = callback }, onClose: callback => { turn.close = callback }, close: vi.fn(async () => turn.close()) }
  })
  const events: ThreadEvent[] = []
  const emit = (index: number, event: unknown) => turns[index].data(Buffer.from(JSON.stringify(event) + '\n'))
  return { adapter, turns, events, emit }
}

describe('Claude print conversation', () => {
  it.each(['dispose', 'interrupt'] as const)('ignores a model catalog racing with %s', async operation => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: null }, e => f.events.push(e))
    const read = f.adapter.send('/model')
    f.emit(0, { type: 'control_response', response: { request_id: 'commands', subtype: 'success', response: { commands: [], models: [] } } })
    await f.adapter[operation]()
    await read
    expect(f.events).toEqual(operation === 'interrupt' ? [{ type: 'completed', status: 'interrupted' }] : [])
    if (operation === 'interrupt') {
      await f.adapter.send('next')
      expect(f.turns[1].input).toBe('next')
      await f.adapter.dispose()
    }
  })

  it('never replays a tool-only turn when authentication expires after the tool result', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'session', access: 'workspace-write' }, e => f.events.push(e))
    await f.adapter.send('warm up')
    f.emit(0, { type: 'result', subtype: 'success' })
    await f.adapter.send('edit once')
    f.emit(0, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'edit', name: 'Edit', input: { file_path: 'file' } }] } })
    f.emit(0, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'edit', content: 'ok' }] } })
    f.emit(0, { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'OAuth token has expired' })
    expect(f.turns).toHaveLength(1)
    expect(f.events.at(-1)).toMatchObject({ type: 'completed', status: 'failed', errorCode: 'authentication' })
    await f.adapter.dispose()
  })

  it('cancels before the first user frame even if initialize is already answered', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: null }, e => f.events.push(e))
    const sending = f.adapter.send('cancel this')
    await f.adapter.interrupt()
    await sending
    expect(f.turns[0].writes).toHaveLength(1)
    expect(f.events.filter(e => e.type === 'completed')).toEqual([{ type: 'completed', status: 'interrupted' }])
    await f.adapter.dispose()
  })

  it('uses the native tool list for artifact availability, including after a reconnect', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: null, access: 'workspace-write' }, e => f.events.push(e))
    await f.adapter.send('test')
    f.emit(0, { type: 'system', subtype: 'init', session_id: 'abc', tools: ['Artifact'] })
    expect(f.adapter.capabilities.artifacts).toBe(true)
    f.emit(0, { type: 'system', subtype: 'init', session_id: 'abc', tools: ['Read'] })
    expect(f.adapter.capabilities.artifacts).toBe(false)
    await f.adapter.dispose()
  })

  it('keeps one handshake per conversation when the same settings are reapplied', async () => {
    const settings = { model: 'sonnet', access: 'workspace-write', mode: 'default', hooksEnabled: false } as const
    const a = fixture(), b = fixture()
    for (const [index, f] of [a, b].entries()) {
      const nativeSessionId = `session-${index}`
      await f.adapter.start({ ...settings, rootPath: '/project', nativeSessionId }, event => f.events.push(event))
      await f.adapter.send('First')
      await expect(f.adapter.configure(settings)).rejects.toThrow('active turn')
      const result = { type: 'result', subtype: 'success', session_id: nativeSessionId, uuid: 'done' }
      f.emit(0, result)
      f.emit(0, result)
      await f.adapter.configure({ ...settings, customAgentId: undefined })
      expect(f.events.at(-1)).toMatchObject({ type: 'configuration', confirmed: true })
      await f.adapter.send(`Follow-up ${index}`)
      expect(f.turns).toHaveLength(1)
      expect(f.turns[0].writes).toMatchObject([
        { request_id: 'initialize' },
        { type: 'user', session_id: nativeSessionId },
        { type: 'user', session_id: nativeSessionId }
      ])
    }
    await a.adapter.dispose()
    expect(b.turns[0].input).toBe('Follow-up 1')
    b.emit(0, { type: 'result', subtype: 'success', uuid: 'second' })
    expect(b.events.filter(event => event.type === 'completed')).toHaveLength(2)
    await b.adapter.dispose()
  })

  it.each(['failed', 'interrupted'])('restarts on reconfiguration after a %s turn', async status => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'saved', model: 'sonnet' }, event => f.events.push(event))
    await f.adapter.send('First')
    f.emit(0, { type: 'result', subtype: 'success', uuid: 'first' })
    await f.adapter.send('Second')
    const pending = status === 'interrupted' ? f.adapter.interrupt() : undefined
    f.emit(0, { type: 'result', subtype: 'error_during_execution', is_error: true, uuid: 'second' })
    await pending
    expect(f.events.filter(event => event.type === 'completed').at(-1)).toMatchObject({ status })
    await f.adapter.configure({ model: 'sonnet' })
    await f.adapter.send('Retry')
    expect(f.turns).toHaveLength(2)
    await f.adapter.dispose()
  })

  it.each([
    { accountId: 'other' }, { access: 'read-only' }, { mode: 'plan' }, { hooksEnabled: true },
    { approvalPolicy: 'untrusted' }, { networkAccess: true }, { disabledMcpTools: ['server/*'] },
    { model: 'opus' }, { reasoningEffort: 'high' }, { customAgentId: 'review' }
  ] satisfies ThreadConfiguration[])('restarts Claude when changing %o', async change => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'saved', access: 'workspace-write', accountId: 'first' }, event => f.events.push(event))
    await f.adapter.send('First')
    f.emit(0, { type: 'result', subtype: 'success' })
    await f.adapter.configure(change)
    await f.adapter.send('Next')
    expect(f.turns).toHaveLength(2)
    expect(f.turns[1].input).toBe('Next')
    await f.adapter.dispose()
  })

  it('settles a task from patch.status even without a completion notification', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native' }, event => f.events.push(event))
    await f.adapter.send('Inspect')
    f.emit(0, { type: 'system', subtype: 'task_started', task_id: 'shell', task_type: 'local_bash', uuid: 'start' })
    f.emit(0, { type: 'result', subtype: 'success', uuid: 'result' })
    const result = { type: 'system', subtype: 'task_updated', task_id: 'shell', patch: { status: 'killed' }, uuid: 'updated' }
    f.emit(0, result); f.emit(0, result)
    expect(f.events.filter(event => event.type === 'subagent')).toHaveLength(2)
    expect(f.events.at(-1)).toMatchObject({ type: 'subagent', state: 'interrupted' })
    await f.adapter.dispose()
  })

  it('maps generated question IDs to original text, preserves option values and requires all answers', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native', access: 'workspace-write' }, event => f.events.push(event))
    await f.adapter.send('Refine')
    const questions = [{ question: 'Which database?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }, { question: 'Which features?', multiSelect: true, options: [{ label: 'Search' }, { label: 'Export' }] }]
    f.emit(0, { type: 'control_request', request_id: 'q', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions } } })
    const request = f.events.find(event => event.type === 'request')
    if (request?.type !== 'request') throw Error('Expected question request')
    const [first, second] = request.request.questions!
    await expect(f.adapter.respondRequest('q', { answers: { [first.id]: ['Custom DB'] } })).rejects.toThrow('every question')
    await f.adapter.respondRequest('q', { answers: { [first.id]: ['Custom DB'], [second.id]: ['Search', 'Export'] } })
    expect(f.turns[0].writes.at(-1)).toMatchObject({ response: { response: { updatedInput: { questions, answers: { 'Which database?': 'Custom DB', 'Which features?': 'Search, Export' } } } } })
    await expect(f.adapter.respondRequest('q', { answers: {} })).rejects.toThrow('no longer pending')
    await f.adapter.dispose()
  })
  it('shows a tool result delivered as typed blocks instead of an empty output', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native' }, event => f.events.push(event))
    await f.adapter.send('Read')
    f.emit(0, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read', content: [{ type: 'text', text: 'first part' }, { type: 'image', source: {} }, { type: 'text', text: 'second part' }] }] } })
    const tool = f.events.find(event => event.type === 'tool' && event.id === 'read')
    expect(tool).toMatchObject({ type: 'tool', state: 'completed', output: ['first part', '[image]', 'second part'].join('\n') })
    await f.adapter.dispose()
  })

  it('keeps the turn alive when one protocol line is larger than 1 MiB', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native' }, event => f.events.push(event))
    await f.adapter.send('Big file')
    f.emit(0, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'big', content: 'x'.repeat(2 * 1024 * 1024) }] } })
    f.emit(0, { type: 'result', subtype: 'success' })
    expect(f.events.some(event => event.type === 'tool' && event.id === 'big' && event.state === 'completed')).toBe(true)
    expect(f.events.filter(event => event.type === 'completed')).toMatchObject([{ status: 'completed' }])
    await f.adapter.dispose()
  })

  it('receives two background returns after result and a native continuation without another user send', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native', access: 'workspace-write' }, event => f.events.push(event))
    await f.adapter.send('Delegate')
    for (const task_id of ['A', 'B']) f.emit(0, { type: 'system', subtype: 'task_started', task_id, description: `Inspect ${task_id}` })
    f.emit(0, { type: 'result', subtype: 'success' })
    f.emit(0, { type: 'system', subtype: 'task_notification', task_id: 'A', status: 'completed', summary: 'A findings' })
    expect(f.adapter.hasPendingBackground()).toBe(true)
    f.emit(0, { type: 'system', subtype: 'task_notification', task_id: 'B', status: 'failed', summary: 'B unavailable' })
    expect(f.adapter.hasPendingBackground()).toBe(false)
    const before = f.events.length
    f.emit(0, { type: 'system', subtype: 'task_progress', task_id: 'A' })
    expect(f.events).toHaveLength(before)
    f.emit(0, { type: 'assistant', message: { id: 'follow-up', content: [{ type: 'text', text: 'Consolidated findings' }] } })
    await expect(f.adapter.send('Another request')).rejects.toThrow('already running')
    f.emit(0, { type: 'result', subtype: 'success' })
    expect(f.events.filter(event => event.type === 'completed')).toHaveLength(2)
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'continuation-started' }))
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'subagent', state: 'completed', agents: [{ threadId: 'A', status: 'completed', message: 'A findings' }] }))
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'subagent', state: 'failed' }))
    expect(f.turns[0].writes.filter((value) => (value as { type?: string }).type === 'user')).toHaveLength(1)
    await f.adapter.dispose()
  })
  // OXE-585: the stream of the 1.6.3 candidate run. Two parallel Agent-tool subagents; one reports its end, the other
  // never does (its Bash prompt was open when the parent turn ended), and then the CLI process goes away.
  const latestTasks = (events: ThreadEvent[]) => [...new Map(events.flatMap(event => event.type === 'subagent' ? [[event.id, event] as const] : [])).values()]
  it('ends every background task without a terminal state when the agent process exits', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native', access: 'workspace-write' }, event => f.events.push(event))
    await f.adapter.send('List the files and count the lines of notes.txt, in parallel')
    f.emit(0, { type: 'system', subtype: 'task_started', task_id: 'list', tool_use_id: 'toolu_list', description: 'List repository files', task_type: 'local_agent', uuid: 'u1' })
    f.emit(0, { type: 'system', subtype: 'task_started', task_id: 'count', tool_use_id: 'toolu_count', description: 'Count lines of notes.txt', task_type: 'local_agent', uuid: 'u2' })
    f.emit(0, { type: 'system', subtype: 'task_progress', task_id: 'count', tool_use_id: 'toolu_count', description: 'Running Count lines and check trailing newline', last_tool_name: 'Bash', uuid: 'u3' })
    f.emit(0, { type: 'result', subtype: 'success', result: 'Both agents are running; I will follow up when they finish.', uuid: 'u4' })
    f.emit(0, { type: 'system', subtype: 'task_notification', task_id: 'list', tool_use_id: 'toolu_list', status: 'completed', summary: 'List repository files', output_file: '', uuid: 'u5' })
    expect(latestTasks(f.events).filter(task => task.state === 'running').map(task => task.receiverThreadIds[0])).toEqual(['count'])
    f.turns[0].close()
    const tasks = latestTasks(f.events)
    expect(tasks.find(task => task.receiverThreadIds[0] === 'list')).toMatchObject({ state: 'completed' })
    expect(tasks.find(task => task.receiverThreadIds[0] === 'count')).toMatchObject({ state: 'interrupted', completedAt: expect.any(Number), agents: [{ threadId: 'count', status: 'interrupted' }] })
    expect(tasks.some(task => task.state === 'running' || task.state === 'unknown')).toBe(false)
    expect(f.events.at(-1)).toMatchObject({ type: 'connection-closed' })
    await f.adapter.dispose()
  })

  it('drops child subagent user tool_result frames and preserves original task title across task_progress updates', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native', access: 'workspace-write' }, event => f.events.push(event))
    await f.adapter.send('Explore in parallel')
    f.emit(0, { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'toolu_agent', name: 'Agent', input: { description: 'OXESpace phone-desktop connectivity', prompt: 'Check mobile' } }] } })
    f.emit(0, { type: 'system', subtype: 'task_started', task_id: 'task-1', tool_use_id: 'toolu_agent', description: 'OXESpace phone-desktop connectivity', task_type: 'local_agent', uuid: 'u1' })
    f.emit(0, { type: 'assistant', parent_tool_use_id: 'toolu_agent', message: { id: 'child-a1', content: [{ type: 'tool_use', id: 'child_tool_1', name: 'Grep', input: { pattern: 'foo' } }] } })
    f.emit(0, { type: 'user', parent_tool_use_id: 'toolu_agent', message: { content: [{ type: 'tool_result', tool_use_id: 'child_tool_1', content: 'matches' }] } })
    f.emit(0, { type: 'system', subtype: 'task_progress', task_id: 'task-1', tool_use_id: 'toolu_agent', description: 'Running Check Android backoff use', uuid: 'u2' })
    f.emit(0, { type: 'system', subtype: 'task_notification', task_id: 'task-1', tool_use_id: 'toolu_agent', status: 'completed', summary: 'Done mapping mobile', uuid: 'u3' })
    expect(f.events.filter(event => event.type === 'tool' && event.id === 'child_tool_1')).toHaveLength(0)
    expect(f.events.filter(event => event.type === 'tool' && event.name === 'Tool result')).toHaveLength(0)
    const finalTask = latestTasks(f.events).find(task => task.receiverThreadIds[0] === 'task-1')
    expect(finalTask).toMatchObject({ state: 'completed', prompt: 'OXESpace phone-desktop connectivity' })
    await f.adapter.dispose()
  })

  it('ends a running background task when the turn is stopped by ending the process', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native' }, event => f.events.push(event))
    await f.adapter.send('Delegate')
    f.emit(0, { type: 'system', subtype: 'task_started', task_id: 'count', description: 'Count lines of notes.txt', uuid: 'k1' })
    f.emit(0, { type: 'result', subtype: 'success', uuid: 'k2' })
    // With the turn over, stopping ends the process, and its background task with it.
    await f.adapter.interrupt()
    expect(latestTasks(f.events)).toEqual([expect.objectContaining({ state: 'interrupted', completedAt: expect.any(Number) })])
    await f.adapter.dispose()
  })

  it("keeps a background agent's prompt open after the turn, answers it later and lets the task complete", async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native', access: 'workspace-write' }, event => f.events.push(event))
    await f.adapter.send('Delegate')
    f.emit(0, { type: 'system', subtype: 'task_started', task_id: 'count', tool_use_id: 'toolu_count', description: 'Count lines of notes.txt', uuid: 'p1' })
    f.emit(0, { type: 'control_request', request_id: 'child-bash', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'wc -l notes.txt', description: 'Count lines and check trailing newline' }, tool_use_id: 'toolu_bash', agent_id: 'count' } })
    f.emit(0, { type: 'control_request', request_id: 'main-edit', request: { subtype: 'can_use_tool', tool_name: 'Edit', input: { file_path: '/project/a.ts' }, tool_use_id: 'toolu_edit' } })
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'request', id: 'child-bash', request: expect.objectContaining({ taskId: 'count', state: 'pending' }) }))
    expect(f.events.find(event => event.type === 'request' && event.id === 'main-edit')).not.toHaveProperty('request.taskId')
    const writes = f.turns[0].writes.length
    f.emit(0, { type: 'result', subtype: 'success', uuid: 'p2' })
    // Nothing is answered for the person: the turn's own prompt ends with the turn, the agent's prompt stays open.
    expect(f.turns[0].writes).toHaveLength(writes)
    await expect(f.adapter.respondRequest('main-edit', { decision: 'accept' })).rejects.toThrow('no longer pending')
    await f.adapter.respondRequest('child-bash', { decision: 'accept' })
    expect(f.turns[0].writes.at(-1)).toMatchObject({ type: 'control_response', response: { subtype: 'success', request_id: 'child-bash', response: { behavior: 'allow', updatedInput: { command: 'wc -l notes.txt' } } } })
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'request-resolved', id: 'child-bash', resolution: 'approved' }))
    // Allowed, the agent goes on and reports its own end with its result.
    f.emit(0, { type: 'system', subtype: 'task_notification', task_id: 'count', status: 'completed', summary: 'Count lines of notes.txt', result: { content: [{ type: 'text', text: 'notes.txt has 12 lines and ends with a newline.' }] }, uuid: 'p3' })
    expect(latestTasks(f.events)).toEqual([expect.objectContaining({ state: 'completed', agents: [{ threadId: 'count', status: 'completed', message: 'notes.txt has 12 lines and ends with a newline.' }] })])
    await f.adapter.dispose()
  })

  it("closes a background agent's open prompt as lost when the agent process ends", async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native', access: 'workspace-write' }, event => f.events.push(event))
    await f.adapter.send('Delegate')
    f.emit(0, { type: 'system', subtype: 'task_started', task_id: 'count', description: 'Count lines of notes.txt', uuid: 'l1' })
    f.emit(0, { type: 'control_request', request_id: 'child-bash', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'wc -l notes.txt' }, agent_id: 'count' } })
    f.emit(0, { type: 'result', subtype: 'success', uuid: 'l2' })
    expect(f.events.some(event => event.type === 'request-resolved' && event.id === 'child-bash')).toBe(false)
    f.turns[0].close()
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'request-resolved', id: 'child-bash', state: 'cancelled', resolution: 'connection-lost' }))
    expect(latestTasks(f.events)).toEqual([expect.objectContaining({ state: 'interrupted', completedAt: expect.any(Number) })])
    await expect(f.adapter.respondRequest('child-bash', { decision: 'accept' })).rejects.toThrow('no longer pending')
    await f.adapter.dispose()
  })

  it("maps a task_notification completion to completed with the task's result", async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native' }, event => f.events.push(event))
    await f.adapter.send('Delegate')
    f.emit(0, { type: 'system', subtype: 'task_started', task_id: 'count', tool_use_id: 'toolu_count', description: 'Count lines of notes.txt', task_type: 'local_agent', uuid: 'c1' })
    f.emit(0, { type: 'result', subtype: 'success', uuid: 'c2' })
    // Claude Code 2.1.332 reports the end twice, the status patch first and then the notification with the result.
    f.emit(0, { type: 'system', subtype: 'task_updated', task_id: 'count', patch: { status: 'completed', end_time: 1 }, uuid: 'c3' })
    f.emit(0, { type: 'system', subtype: 'task_notification', task_id: 'count', run_id: 'r1', tool_use_id: 'toolu_count', status: 'completed', output_file: '', summary: 'Count lines of notes.txt',
      usage: { total_tokens: 10, tool_uses: 1, duration_ms: 900 }, result: { content: [{ type: 'text', text: 'notes.txt has 12 lines and ends with a newline.' }] }, uuid: 'c4' })
    const [task] = latestTasks(f.events)
    expect(task).toMatchObject({ state: 'completed', completedAt: expect.any(Number), agents: [{ threadId: 'count', status: 'completed', message: 'notes.txt has 12 lines and ends with a newline.' }] })
    // Without a result the summary is shown.
    f.emit(0, { type: 'system', subtype: 'task_started', task_id: 'list', description: 'List repository files', uuid: 'c5' })
    f.emit(0, { type: 'system', subtype: 'task_notification', task_id: 'list', status: 'completed', summary: 'Found 4 files.', uuid: 'c6' })
    expect(latestTasks(f.events).find(event => event.receiverThreadIds[0] === 'list')).toMatchObject({ state: 'completed', agents: [{ status: 'completed', message: 'Found 4 files.' }] })
    expect(latestTasks(f.events).some(event => event.state === 'unknown' || event.state === 'running')).toBe(false)
    await f.adapter.dispose()
  })

  it('keeps a partial protocol line across user turns and ends running tasks when disconnected', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native' }, event => f.events.push(event))
    await f.adapter.send('Start')
    f.emit(0, { type: 'result', subtype: 'success' })
    f.turns[0].data(Buffer.from('{"type":"system","subtype":"task_'))
    await f.adapter.send('Continue')
    f.turns[0].data(Buffer.from('started","task_id":"A"}\n'))
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'subagent', state: 'running' }))
    f.turns[0].close()
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'subagent', state: 'interrupted', completedAt: expect.any(Number) }))
    await f.adapter.dispose()
  })
  it('streams thinking from partial messages into one reasoning block, closed when the block stops', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: null }, event => f.events.push(event))
    await f.adapter.send('Inspect')
    expect(f.turns[0].args).toContain('--include-partial-messages')
    expect(f.turns[0].args.join(' ')).toContain('--thinking-display summarized')
    f.emit(0, { type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_1' } } })
    f.emit(0, { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } })
    f.emit(0, { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Reading the ' } } })
    f.emit(0, { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'config first.' } } })
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'activity', phase: 'reasoning' }))
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'reasoning', id: 'thinking:msg_1:0', text: 'Reading the ' }))
    expect(f.events.some(event => event.type === 'native-signal')).toBe(true)
    f.emit(0, { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } })
    const done = f.events.filter(event => event.type === 'reasoning').at(-1)
    expect(done).toMatchObject({ id: 'thinking:msg_1:0', text: 'Reading the config first.', completedAt: expect.any(Number) })
    // The whole message repeats the thought; it is not added a second time.
    f.emit(0, { type: 'assistant', message: { id: 'msg_1', content: [{ type: 'thinking', thinking: 'Reading the config first.' }, { type: 'text', text: 'Done' }] } })
    expect(f.events.filter(event => event.type === 'reasoning' && event.completedAt !== undefined)).toHaveLength(1)
    await f.adapter.dispose()
  })
  it('keeps thinking that arrives only in the whole message, and closes a block left open when the turn ends', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: null }, event => f.events.push(event))
    await f.adapter.send('Inspect')
    f.emit(0, { type: 'assistant', message: { id: 'msg_2', content: [{ type: 'thinking', thinking: 'Whole thought' }, { type: 'text', text: 'Answer' }] } })
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'reasoning', id: 'thinking:msg_2:0', text: 'Whole thought', completedAt: expect.any(Number) }))
    f.emit(0, { type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_3' } } })
    f.emit(0, { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } })
    f.emit(0, { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Cut short' } } })
    f.emit(0, { type: 'result', subtype: 'success' })
    const completed = f.events.findIndex(event => event.type === 'completed')
    const closed = f.events.findIndex(event => event.type === 'reasoning' && event.id === 'thinking:msg_3:0' && event.completedAt !== undefined)
    expect(closed).toBeGreaterThan(-1)
    expect(closed).toBeLessThan(completed)
    await f.adapter.dispose()
  })
  it('shows todo progress only after the corresponding tool succeeds', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: null }, event => f.events.push(event))
    await f.adapter.send('Implement')
    const input = { todos: [{ content: 'Inspect', status: 'completed' }, { content: 'Implement', status: 'in_progress' }] }
    f.emit(0, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'todos', name: 'TodoWrite', input }] } })
    expect(f.events.some(event => event.type === 'plan')).toBe(false)
    f.emit(0, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'todos', content: 'Updated' }] } })
    expect(f.events.at(-1)).toMatchObject({ type: 'plan', steps: [{ label: 'Inspect', status: 'completed' }, { label: 'Implement', status: 'inProgress' }] })
    await f.adapter.dispose()
  })
  it('keeps edit inputs distinct from verified disk diffs and records the matching failed result', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: null }, event => f.events.push(event))
    await f.adapter.send('Edit a file')
    f.emit(0, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'edit', name: 'Edit', input: { file_path: '/project/a.ts', old_string: 'old', new_string: 'new' } }] } })
    expect(f.events.at(-1)).toMatchObject({ files: [{ path: '/project/a.ts', source: 'tool-input', state: 'running' }] })
    f.emit(0, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'edit', is_error: true, content: 'String not found' }] } })
    expect(f.events.at(-1)).toMatchObject({ state: 'failed', files: [{ source: 'tool-input', state: 'failed' }], output: 'String not found' })
    const last = f.events.at(-1)
    if (last?.type === 'tool') expect(last.files![0].additions).toBeUndefined()
    await f.adapter.dispose()
  })
  it('uses host approvals for workspace access and restarts with the saved session when configuration changes', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'saved', model: 'sonnet', reasoningEffort: 'high', access: 'workspace-write' }, event => f.events.push(event))
    await f.adapter.send('Inspect')
    expect(f.turns[0].args).toEqual(expect.arrayContaining(['--permission-prompts', 'host', '--effort', 'high', '--resume', 'saved']))
    f.emit(0, { type: 'control_request', request_id: 'approval', request: { subtype: 'can_use_tool', tool_name: 'Edit', input: { file_path: '/project/a' } } })
    expect(f.events.at(-1)).toMatchObject({ type: 'approval', id: 'approval' })
    await f.adapter.approve('approval', 'decline')
    expect(f.events.at(-1)).toEqual({ type: 'approval-resolved', id: 'approval' })
    f.emit(0, { type: 'result', subtype: 'success', session_id: 'saved' })
    await f.adapter.configure({ model: 'sonnet', reasoningEffort: 'low', access: 'read-only' })
    await f.adapter.send('Continue')
    expect(f.turns[1].args).toEqual(expect.arrayContaining(['--permission-prompts', 'host', '--tools', 'Read,Glob,Grep,AskUserQuestion', '--effort', 'low', '--resume', 'saved']))
    await f.adapter.dispose()
  })
  it('discovers a visual model picker without sending /model as a user prompt or resuming a discovery session', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'saved-session' }, event => f.events.push(event))
    const pending = f.adapter.send('/model')
    f.emit(0, { type: 'control_response', response: { request_id: 'commands', subtype: 'success', response: { commands: [], models: [{ value: 'sonnet', displayName: 'Sonnet', description: 'Native model' }], account: { accessToken: 'secret' } } } })
    await pending
    expect(f.turns[0].input).toBe('')
    expect(f.turns[0].args).toContain('--no-session-persistence')
    expect(f.turns[0].args).not.toContain('--resume')
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'model-picker', models: [{ id: 'sonnet', label: 'Sonnet', description: 'Native model', efforts: ['low', 'medium', 'high', 'max'], isDefault: false }] }))
    expect(JSON.stringify(f.events)).not.toContain('secret')
    await f.adapter.send('Continue')
    expect(f.turns[1].args).toEqual(expect.arrayContaining(['--resume', 'saved-session']))
    await f.adapter.dispose()
  })
  it('classifies expired OAuth as an operational failure, never assistant knowledge', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: null }, event => f.events.push(event))
    await f.adapter.send('oi')
    f.emit(0, { type: 'assistant', error: 'authentication_failed', message: { id: 'auth', content: [{ type: 'text', text: 'Failed to authenticate: OAuth session expired and could not be refreshed' }] } })
    f.emit(0, { type: 'result', subtype: 'success', is_error: false })
    const outcome = f.events.filter(event => event.type !== 'native-signal')
    expect(outcome).toHaveLength(1)
    expect(outcome[0]).toMatchObject({ type: 'completed', status: 'failed', errorCode: 'authentication' })
    expect(outcome[0]).toMatchObject({ failure: { detail: 'Failed to authenticate: OAuth session expired and could not be refreshed' } })
    await f.adapter.dispose()
  })
  it('retains native command state between turns and explicitly resumes after interruption', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: null }, event => f.events.push(event))
    await f.adapter.send('Investigate auth')
    expect(f.turns[0].input).toBe('Investigate auth')
    expect(f.turns[0].ended).toBe(false)
    expect(f.turns[0].args).toContain('--input-format')
    expect(f.turns[0].args).toContain('default')
    expect(f.turns[0].args).not.toContain('--disable-slash-commands')
    expect(f.turns[0].args).toContain('{"disableAllHooks":true,"disableSkillShellExecution":true}')
    expect(f.turns[0].args).not.toContain('--dangerously-skip-permissions')
    f.emit(0, { type: 'system', subtype: 'init', session_id: 'native-Claude' })
    f.emit(0, { type: 'assistant', message: { id: 'answer', content: [{ type: 'text', text: 'JWT HttpOnly' }, { type: 'thinking', thinking: 'not displayed' }] } })
    f.emit(0, { type: 'result', subtype: 'success', is_error: false })
    expect(f.events).toContainEqual({ type: 'message', id: 'answer', role: 'assistant', text: 'JWT HttpOnly' })
    await f.adapter.send('/model sonnet')
    expect(f.turns).toHaveLength(1)
    expect(f.turns[0].input).toBe('/model sonnet')
    f.emit(0, { type: 'result', subtype: 'success', result: 'Model set to sonnet', is_error: false })
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'message', text: 'Model set to sonnet' }))
    expect(f.events).toContainEqual({ type: 'configuration', model: 'sonnet' })
    await f.adapter.send('/oxe-plan Review auth')
    expect(f.turns[0].input).toBe('/oxe-plan Review auth')
    await f.adapter.interrupt()
    await f.adapter.send('Continue')
    expect(f.turns[1].args).toContain('--resume')
    expect(f.turns[1].args).toContain('native-Claude')
    expect(f.turns[1].args).toEqual(expect.arrayContaining(['--model', 'sonnet']))
    await f.adapter.dispose()
  })
  it('cancellation never becomes success or a subsequent failure', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: null }, event => f.events.push(event))
    await f.adapter.send('Investigate')
    await f.adapter.interrupt()
    f.emit(0, { type: 'result', subtype: 'success' })
    expect(f.events.filter(event => event.type !== 'native-signal')).toEqual([{ type: 'completed', status: 'interrupted' }])
    await f.adapter.dispose()
  })
  it('handles unavailable authentication without persisting provider secrets', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: null }, event => f.events.push(event))
    await f.adapter.send('Inspect')
    f.emit(0, { type: 'result', subtype: 'error', is_error: true, result: 'Request failed: api_key=private-secret' })
    const outcome = f.events.find(event => event.type === 'completed')
    expect(outcome).toMatchObject({ type: 'completed', status: 'failed' })
    expect(JSON.stringify(f.events)).not.toContain('private-secret')
    expect(outcome).toMatchObject({ failure: { detail: 'Request failed: api_key=[redacted]' } })
    await expect(f.adapter.approve('no-longer-pending', 'decline')).rejects.toThrow('no longer pending')
    await f.adapter.dispose()
  })
  it('returns a full-access conversation to bypass when its plan is approved, and only then', async () => {
    const full = fixture()
    await full.adapter.start({ rootPath: '/project', nativeSessionId: null, access: 'full-access', mode: 'plan' }, event => full.events.push(event))
    await full.adapter.send('Plan, then implement')
    expect(full.turns[0].args).toEqual(expect.arrayContaining(['--permission-mode', 'plan', '--allow-dangerously-skip-permissions']))
    full.emit(0, { type: 'control_request', request_id: 'plan', request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: 'Run echo hi' } } })
    await full.adapter.respondRequest!('plan', { decision: 'accept' })
    expect(full.turns[0].writes.at(-1)).toMatchObject({ response: { request_id: 'plan', response: { behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }] } } })
    await full.adapter.dispose()

    // Without full access an approved plan keeps the CLI's own (asking) mode and the launch flag is absent.
    const writable = fixture()
    await writable.adapter.start({ rootPath: '/project', nativeSessionId: null, access: 'workspace-write', mode: 'plan' }, event => writable.events.push(event))
    await writable.adapter.send('Plan, then implement')
    expect(writable.turns[0].args).not.toContain('--allow-dangerously-skip-permissions')
    writable.emit(0, { type: 'control_request', request_id: 'plan', request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: 'Run echo hi' } } })
    await writable.adapter.respondRequest!('plan', { decision: 'accept' })
    expect((writable.turns[0].writes.at(-1) as { response: { response: Record<string, unknown> } }).response.response).not.toHaveProperty('updatedPermissions')
    // CHAT-9: the conversation leaves plan mode with the CLI, so the switch does not stay on Plan while the agent edits.
    expect(writable.events).toContainEqual({ type: 'configuration', mode: 'default', confirmed: true })
    await writable.adapter.dispose()

    // A declined plan stays in plan mode.
    const declined = fixture()
    await declined.adapter.start({ rootPath: '/project', nativeSessionId: null, access: 'workspace-write', mode: 'plan' }, event => declined.events.push(event))
    await declined.adapter.send('Plan, then implement')
    declined.emit(0, { type: 'control_request', request_id: 'plan', request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: 'Run echo hi' } } })
    await declined.adapter.respondRequest!('plan', { decision: 'decline' })
    expect(declined.events.some(event => event.type === 'configuration' && event.mode !== undefined)).toBe(false)
    await declined.adapter.dispose()
  })
  it('answers AskUserQuestion in-process and maps full access to the native bypass mode', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: null, access: 'full-access' }, event => f.events.push(event))
    await f.adapter.send('Implement')
    expect(f.turns[0].args).toEqual(expect.arrayContaining(['--permission-mode', 'bypassPermissions', '--permission-prompts', 'host']))
    f.emit(0, { type: 'control_request', request_id: 'question', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ id: 'choice', question: 'Proceed?', options: [{ label: 'Yes' }] }] } } })
    expect(f.events.at(-1)).toMatchObject({ type: 'request', request: { kind: 'question', questions: [{ id: 'choice', question: 'Proceed?' }] } })
    await f.adapter.respondRequest!('question', { answers: { choice: ['Yes'] } })
    expect(f.turns[0].writes.at(-1)).toMatchObject({ type: 'control_response', response: { request_id: 'question', response: { behavior: 'allow', updatedInput: { answers: { 'Proceed?': 'Yes' } } } } })
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'request-resolved', id: 'question', resolution: 'answered' }))
    f.emit(0, { type: 'control_request', request_id: 'question-2', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ id: 'choice', question: 'Proceed?' }] } } })
    await f.adapter.respondRequest!('question-2', { decision: 'decline' })
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'request-resolved', id: 'question-2', resolution: 'declined' }))
    expect(f.turns[0].writes.at(-1)).toMatchObject({ response: { request_id: 'question-2', response: { behavior: 'deny' } } })
    await f.adapter.dispose()
  })
  it('loads native hooks only after explicit writable configuration', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: null, access: 'workspace-write', hooksEnabled: true }, event => f.events.push(event))
    await f.adapter.send('Use configured workflow')
    expect(f.turns[0].args).not.toContain('--settings')
    expect(f.turns[0].args).toEqual(expect.arrayContaining(['--permission-mode', 'default', '--permission-prompts', 'host', '--tools', 'default']))
    await f.adapter.dispose()
  })
  it('auto-accepts edits only when the conversation may write, and tells the agent why a request was declined', async () => {
    const writable = fixture()
    await writable.adapter.start({ rootPath: '/project', nativeSessionId: null, access: 'workspace-write', mode: 'acceptEdits' }, event => writable.events.push(event))
    await writable.adapter.send('Edit')
    expect(writable.turns[0].args).toEqual(expect.arrayContaining(['--permission-mode', 'acceptEdits']))
    writable.emit(0, { type: 'control_request', request_id: 'bash', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'git push' } } })
    expect(writable.events.at(-2)).toMatchObject({ type: 'request', request: { toolName: 'Bash', command: 'git push' } })
    await writable.adapter.respondRequest!('bash', { decision: 'decline', reason: 'Blocked by a rule.' })
    expect(writable.turns[0].writes.at(-1)).toMatchObject({ response: { request_id: 'bash', response: { behavior: 'deny', message: 'Blocked by a rule.' } } })
    await writable.adapter.dispose()

    const readOnly = fixture()
    await readOnly.adapter.start({ rootPath: '/project', nativeSessionId: null, access: 'read-only', mode: 'acceptEdits' }, event => readOnly.events.push(event))
    await readOnly.adapter.send('Look')
    expect(readOnly.turns[0].args).toEqual(expect.arrayContaining(['--permission-mode', 'default']))
    await readOnly.adapter.dispose()
  })
})

describe('Claude context usage', () => {
  it('asks the idle session for its context report and correlates the reply', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native' }, event => f.events.push(event))
    expect(await f.adapter.contextUsage()).toBeNull()
    await f.adapter.send('Hello')
    f.emit(0, { type: 'result', subtype: 'success' })
    const pending = f.adapter.contextUsage()
    const request = f.turns[0].writes.at(-1) as { request_id: string; request: { subtype: string } }
    expect(request.request.subtype).toBe('get_context_usage')
    f.emit(0, { type: 'control_response', response: { subtype: 'success', request_id: request.request_id, response: { totalTokens: 1000, maxTokens: 10000, categories: [{ name: 'Messages', tokens: 1000, kind: 'used' }] } } })
    await expect(pending).resolves.toMatchObject({ usedTokens: 1000, percentage: 10, source: 'claude-control' })
    expect(f.events.some(event => event.type === 'context-usage')).toBe(false)
    await f.adapter.dispose()
  })

  it('does not interleave a control request with a running turn', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native' }, event => f.events.push(event))
    await f.adapter.send('Working')
    await expect(f.adapter.contextUsage()).resolves.toBeNull()
    await f.adapter.dispose()
  })
})

describe('Claude MCP server status', () => {
  it('keeps name and known status of each server reported at init', async () => {
    const { mcpServerStatuses } = await import('../electron/main/services/conversation/claude-conversation')
    expect(mcpServerStatuses([{ name: 'github', status: 'connected' }, { name: 'jira', status: 'needs-auth' }, { name: 'x', status: 'weird' }, { status: 'failed' }]))
      .toEqual([{ name: 'github', status: 'connected' }, { name: 'jira', status: 'needs-auth' }, { name: 'x', status: 'unknown' }])
  })
})

describe('Claude session location', () => {
  it('reports the model the session really runs, from the init message', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: null }, event => f.events.push(event))
    await f.adapter.send('Hello')
    f.emit(0, { type: 'system', subtype: 'init', session_id: 'native-model', model: 'claude-fable-5-2' })
    expect(f.events.find(event => event.type === 'session')).toMatchObject({ nativeSessionId: 'native-model', model: 'claude-fable-5-2' })
    // A value that is not a model id is not passed on.
    const other = fixture()
    await other.adapter.start({ rootPath: '/project', nativeSessionId: null }, event => other.events.push(event))
    await other.adapter.send('Hello')
    other.emit(0, { type: 'system', subtype: 'init', session_id: 'native-odd', model: 'not a model id' })
    expect(other.events.find(event => event.type === 'session')).toEqual({ type: 'session', nativeSessionId: 'native-odd' })
  })

  it('reports the init directory and the worktree EnterWorktree moved into, and the root again on ExitWorktree', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native' }, event => f.events.push(event))
    await f.adapter.send('Work in a worktree')
    f.emit(0, { type: 'system', subtype: 'init', session_id: 'native', cwd: '/project' })
    f.emit(0, { type: 'assistant', message: { id: 'a', content: [{ type: 'tool_use', id: 'enter', name: 'EnterWorktree', input: { name: 'fix' } }] } })
    f.emit(0, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'enter', content: 'Created worktree at /project/.claude/worktrees/fix on branch worktree-fix.' }] } })
    f.emit(0, { type: 'assistant', message: { id: 'b', content: [{ type: 'tool_use', id: 'exit', name: 'ExitWorktree', input: {} }] } })
    f.emit(0, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'exit', content: 'Returned to the original directory.' }] } })
    // A failed EnterWorktree does not move the session.
    f.emit(0, { type: 'assistant', message: { id: 'c', content: [{ type: 'tool_use', id: 'failed', name: 'EnterWorktree', input: {} }] } })
    f.emit(0, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'failed', is_error: true, content: 'Cannot create /elsewhere' }] } })
    expect(f.events.filter(event => event.type === 'location')).toEqual([
      { type: 'location', cwd: '/project' },
      { type: 'location', cwd: '/project/.claude/worktrees/fix' },
      { type: 'location', cwd: '/project' }
    ])
    await f.adapter.dispose()
  })

  it('finds the directory in an EnterWorktree result on Windows and POSIX', async () => {
    const { enteredWorktreePath } = await import('../electron/main/services/conversation/claude-conversation')
    expect(enteredWorktreePath(String.raw`Switched to C:\repo\.claude\worktrees\a.`)).toBe(String.raw`C:\repo\.claude\worktrees\a`)
    expect(enteredWorktreePath('Now working in /home/u/repo/.claude/worktrees/b (branch b)')).toBe('/home/u/repo/.claude/worktrees/b')
    expect(enteredWorktreePath('no path here')).toBeNull()
  })

  it('reads the path from the wording Claude Code 2.1.301 actually uses, spaces included', async () => {
    const { enteredWorktreePath } = await import('../electron/main/services/conversation/claude-conversation')
    // Verbatim from a live `claude -p` session on Windows (2026-10-18), with the profile name changed.
    const live = String.raw`Created worktree at C:\Users\Jane Doe\repo\.claude\worktrees\fix on branch worktree-fix. The session is now working in the worktree. Use ExitWorktree to leave mid-session, or exit the session to be prompted.`
    expect(enteredWorktreePath(live)).toBe(String.raw`C:\Users\Jane Doe\repo\.claude\worktrees\fix`)
    expect(enteredWorktreePath('Created worktree at /home/jane doe/repo/.claude/worktrees/x on branch worktree-x.')).toBe('/home/jane doe/repo/.claude/worktrees/x')
    // Also seen live with the same version: the path in typographic quotes.
    expect(enteredWorktreePath(String.raw`Created worktree at “C:\Users\Jane Doe\repo\.claude\worktrees\undo” on branch worktree-undo.`)).toBe(String.raw`C:\Users\Jane Doe\repo\.claude\worktrees\undo`)
    expect(enteredWorktreePath('Created worktree at `/repo/.claude/worktrees/y` on branch worktree-y.')).toBe('/repo/.claude/worktrees/y')
    expect(enteredWorktreePath('Switched to “/repo/.claude/worktrees/z”.')).toBe('/repo/.claude/worktrees/z')
  })
})

describe('Claude steering', () => {
  it('adds a message to the running turn and refuses when no turn is running', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: null }, event => f.events.push(event))
    await expect(f.adapter.steer('too early')).rejects.toThrow(/no active turn/)
    await f.adapter.send('Run the checks')
    f.emit(0, { type: 'system', subtype: 'init', session_id: 'native-steer' })
    await f.adapter.steer('Also run lint')
    const users = f.turns[0].writes.filter(value => (value as { type?: string }).type === 'user') as Array<{ session_id: string; message: { content: unknown } }>
    expect(users.map(user => user.message.content)).toEqual(['Run the checks', 'Also run lint'])
    expect(users[1].session_id).toBe('native-steer')
    // Nothing new is started: steering never opens another process or turn.
    expect(f.turns).toHaveLength(1)
    f.emit(0, { type: 'result', subtype: 'success', result: 'Checks and lint pass', session_id: 'native-steer' })
    await expect(f.adapter.steer('after the end')).rejects.toThrow(/no active turn/)
    expect(f.adapter.capabilities.steering).toBe(true)
    await f.adapter.dispose()
  })

  it('emits subagent events immediately for Agent/Task and background Bash tool_use, updating on tool_result or handing off to system/task_*', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native-bg', access: 'workspace-write' }, event => f.events.push(event))
    await f.adapter.send('Run subagents')

    // Case 1: Agent tool_use completed via tool_result without system/task_* events
    f.emit(0, {
      type: 'assistant',
      message: {
        id: 'm1',
        content: [
          { type: 'tool_use', id: 'toolu_agent', name: 'Agent', input: { description: 'Audit routes', prompt: 'Check routes' } },
          { type: 'tool_use', id: 'toolu_bg_bash', name: 'Bash', input: { command: 'npm run watch', run_in_background: true } }
        ]
      }
    })

    expect(f.adapter.hasPendingBackground()).toBe(true)
    const started = f.events.filter((e): e is Extract<ThreadEvent, { type: 'subagent' }> => e.type === 'subagent')
    expect(started).toHaveLength(2)
    expect(started[0]).toMatchObject({ action: 'Background agent', state: 'running', prompt: 'Audit routes' })
    expect(started[1]).toMatchObject({ action: 'Background command', state: 'running', prompt: 'npm run watch' })

    // Case 2: system/task_started adopts toolu_bg_bash using the SAME event id (no duplicate row)
    f.emit(0, { type: 'system', subtype: 'task_started', task_id: 'bg-bash-1', tool_use_id: 'toolu_bg_bash', task_type: 'local_bash', description: 'npm run watch' })

    // tool_result arrives for both: toolu_agent finishes, while toolu_bg_bash stays owned by system/task_*
    f.emit(0, {
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_agent', content: 'All 4 routes OK' },
          { type: 'tool_result', tool_use_id: 'toolu_bg_bash', content: 'Started in background' }
        ]
      }
    })

    const latestById = new Map(f.events.flatMap(e => e.type === 'subagent' ? [[e.id, e] as const] : []))
    expect(latestById.size).toBe(2)
    expect(latestById.get(started[0].id)).toMatchObject({
      state: 'completed',
      agents: [{ threadId: 'toolu_agent', status: 'completed', message: 'All 4 routes OK' }]
    })
    expect(latestById.get(started[1].id)).toMatchObject({
      state: 'running',
      receiverThreadIds: ['bg-bash-1']
    })

    expect(f.adapter.hasPendingBackground()).toBe(true)
    // Later system/task_notification finishes bg-bash-1 on the same id
    f.emit(0, { type: 'system', subtype: 'task_notification', task_id: 'bg-bash-1', status: 'completed', summary: 'Watcher done' })
    expect(f.adapter.hasPendingBackground()).toBe(false)
    const finalById = new Map(f.events.flatMap(e => e.type === 'subagent' ? [[e.id, e] as const] : []))
    expect(finalById.size).toBe(2)
    expect(finalById.get(started[1].id)).toMatchObject({
      state: 'completed',
      agents: [{ threadId: 'bg-bash-1', status: 'completed', message: 'Watcher done' }]
    })

    await f.adapter.dispose()
  })

  it('recycles a reused Claude CLI process once when stale in-memory OAuth fails, resuming cleanly on fresh credentials', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native-oauth-1', access: 'workspace-write' }, event => f.events.push(event))

    // Turn 1 succeeds on process 0
    await f.adapter.send('First prompt')
    f.emit(0, { type: 'assistant', message: { id: 'm-ok-1', content: [{ type: 'text', text: 'First answer' }] } })
    f.emit(0, { type: 'result', subtype: 'success', is_error: false, session_id: 'native-oauth-1' })
    expect(f.turns).toHaveLength(1)

    // Turn 2 reuses process 0, which fails because another process rotated the OAuth refresh token on disk
    await f.adapter.send('Second prompt after token rotation')
    f.emit(0, {
      type: 'assistant',
      error: 'authentication_failed',
      message: { id: 'm-auth-err', content: [{ type: 'text', text: 'Failed to authenticate: OAuth session expired and could not be refreshed' }] }
    })
    f.emit(0, {
      type: 'result',
      subtype: 'error',
      is_error: true,
      result: 'Failed to authenticate: OAuth session expired and could not be refreshed',
      session_id: 'native-oauth-1'
    })

    // Adapter should transparently close process 0, spawn process 1 with --resume, and resend the prompt without failing
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(f.turns).toHaveLength(2)
    expect(f.turns[1].args).toContain('--resume')
    expect(f.turns[1].args).toContain('native-oauth-1')
    expect(f.events.filter(e => e.type === 'completed' && e.status === 'failed')).toHaveLength(0)

    // Fresh process 1 reads updated credentials and answers cleanly
    f.emit(1, { type: 'assistant', message: { id: 'm-ok-2', content: [{ type: 'text', text: 'Recovered seamlessly' }] } })
    f.emit(1, { type: 'result', subtype: 'success', is_error: false, session_id: 'native-oauth-1' })

    const completed = f.events.filter((e): e is Extract<ThreadEvent, { type: 'completed' }> => e.type === 'completed')
    expect(completed).toHaveLength(2)
    expect(completed.every(e => e.status === 'completed')).toBe(true)
    expect(f.events.some(e => e.type === 'message' && e.text === 'Recovered seamlessly')).toBe(true)
    await f.adapter.dispose()
  })

  it('closes the stale Claude CLI process after a definitive authentication failure so Try again spawns a fresh process', async () => {
    const f = fixture()
    await f.adapter.start({ rootPath: '/project', nativeSessionId: 'native-oauth-2', access: 'workspace-write' }, event => f.events.push(event))

    // Fresh process 0 fails authentication (account truly signed out)
    await f.adapter.send('Prompt while signed out')
    f.emit(0, {
      type: 'result',
      subtype: 'error',
      is_error: true,
      result: 'Failed to authenticate: OAuth session expired and could not be refreshed',
      session_id: 'native-oauth-2'
    })

    const failed = f.events.find((e): e is Extract<ThreadEvent, { type: 'completed' }> => e.type === 'completed' && e.status === 'failed')
    expect(failed?.errorCode).toBe('authentication')
    expect(f.turns).toHaveLength(1)

    // After user reconnects and clicks Try again, adapter MUST launch a fresh process (process 1), not reuse dead process 0
    await f.adapter.send('Prompt after reconnect')
    expect(f.turns).toHaveLength(2)
    f.emit(1, { type: 'assistant', message: { id: 'm-reconnected', content: [{ type: 'text', text: 'Back online' }] } })
    f.emit(1, { type: 'result', subtype: 'success', is_error: false, session_id: 'native-oauth-2' })
    expect(f.events.some(e => e.type === 'message' && e.text === 'Back online')).toBe(true)
    await f.adapter.dispose()
  })
})

it('keeps native artifact links once, including tool-only results, without leaking them across turns', async () => {
  const f = fixture()
  await f.adapter.start({ rootPath: '/project', nativeSessionId: 'session', access: 'workspace-write' }, e => f.events.push(e))
  const url = 'https://claude.ai/code/artifact/1abc-def?v=2&revision=12#chart'
  const tool = (id: string, name: string, content: string, error = false) => {
    f.emit(0, { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: {} }] } })
    f.emit(0, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: error }] } })
  }
  await f.adapter.send('first')
  tool('one', 'Artifact', JSON.stringify({ url }))
  tool('two', 'Artifact', url)
  tool('bad', 'Artifact', url + '-error', true)
  tool('other', 'Bash', url + '-other')
  f.emit(0, { type: 'result', subtype: 'success', result: 'done' })
  f.emit(0, { type: 'assistant', message: { content: [] } })
  f.emit(0, { type: 'result', subtype: 'success', result: 'follow-up' })
  await f.adapter.send('second')
  tool('three', 'Artifact', url)
  f.emit(0, { type: 'result', subtype: 'success', result: '[view](' + url + ')' })
  await f.adapter.send('third')
  f.emit(0, { type: 'result', subtype: 'success', result: 'done' })
  expect(f.events.flatMap(e => e.type === 'message' ? [e.text] : [])).toEqual(['done', url, 'follow-up', '[view](' + url + ')', 'done'])
})
