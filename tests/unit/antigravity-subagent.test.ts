import { describe, expect, test } from 'vitest'
import { AntigravityConversationAdapter } from '../../electron/main/services/conversation/antigravity-conversation'
import type { ConversationTransport } from '../../electron/main/services/conversation/codex-conversation'
import type { ThreadEvent } from '../../shared/types/thread'

function createAcpFixture() {
  const events: ThreadEvent[] = []
  let onData: ((chunk: Buffer) => void) | null = null
  const push = (payload: unknown): void => { onData?.(Buffer.from(JSON.stringify(payload) + '\n', 'utf8')) }
  const transport: ConversationTransport = {
    write: (line: string) => {
      const msg = JSON.parse(line) as { id?: number; method?: string }
      if (msg.method === 'initialize') {
        push({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { version: '1.6.0' } } })
      } else if (msg.method === 'session/new') {
        push({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'agy-s1' } })
      } else if (msg.method === 'session/set_mode') {
        push({ jsonrpc: '2.0', id: msg.id, result: {} })
      } else if (msg.method === 'session/prompt') {
        queueMicrotask(() => {
          push({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'agy-s1',
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'tc-sub-1',
                title: 'invoke_subagent',
                kind: 'other',
                status: 'in_progress',
                rawInput: { Role: 'Codebase Auditor', Prompt: 'Audit API routes' }
              }
            }
          })
          push({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'agy-s1',
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'tc-daemon-1',
                title: 'run_command',
                kind: 'execute',
                status: 'in_progress',
                rawInput: { CommandLine: 'npm run dev', IsDaemon: true }
              }
            }
          })
          push({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'agy-s1',
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId: 'tc-sub-1',
                status: 'completed',
                rawOutput: 'Found 3 routes'
              }
            }
          })
          push({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'agy-s1',
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId: 'tc-daemon-1',
                status: 'failed',
                rawOutput: 'EADDRINUSE'
              }
            }
          })
          push({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
        })
      }
    },
    onData: (cb) => { onData = cb },
    onClose: () => undefined,
    close: async () => undefined
  }
  const adapter = new AntigravityConversationAdapter(() => transport)
  return { adapter, events }
}

describe('Item 14 · Antigravity subagent & background command events', () => {
  test('emits subagent events transitioning running -> completed / failed for invoke_subagent and daemon run_command', async () => {
    const { adapter, events } = createAcpFixture()
    await adapter.start({ rootPath: '/repo', nativeSessionId: null, access: 'workspace-write' }, (event) => events.push(event))
    await adapter.send('Run background checks')
    await new Promise((resolve) => setTimeout(resolve, 30))

    const subEvents = events.filter((event): event is Extract<ThreadEvent, { type: 'subagent' }> => event.type === 'subagent')
    expect(subEvents).toHaveLength(4)

    expect(subEvents[0]).toMatchObject({
      action: 'Background agent',
      state: 'running',
      prompt: 'Codebase Auditor',
      receiverThreadIds: ['tc-sub-1']
    })
    expect(subEvents[1]).toMatchObject({
      action: 'Background command',
      state: 'running',
      prompt: 'npm run dev',
      receiverThreadIds: ['tc-daemon-1']
    })
    expect(subEvents[2]).toMatchObject({
      id: subEvents[0].id,
      action: 'Background agent',
      state: 'completed',
      agents: [{ threadId: 'tc-sub-1', status: 'completed', message: 'Found 3 routes' }]
    })
    expect(subEvents[3]).toMatchObject({
      id: subEvents[1].id,
      action: 'Background command',
      state: 'failed',
      agents: [{ threadId: 'tc-daemon-1', status: 'failed', message: 'EADDRINUSE' }]
    })
    await adapter.dispose()
  })
})
