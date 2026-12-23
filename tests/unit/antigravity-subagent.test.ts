import { describe, expect, test } from 'vitest'
import { AntigravityConversationAdapter } from '../../electron/main/services/conversation/antigravity-conversation'
import type { ConversationTransport } from '../../electron/main/services/conversation/codex-conversation'
import { threadCapabilityManifest } from '../../electron/main/services/conversation/thread-capabilities'
import { stopRunningTask } from '../../electron/main/services/conversation/thread-orchestrator-helpers'
import type { ThreadEvent } from '../../shared/types/thread'

function createAcpHarness(onPrompt: (id: number, push: (payload: unknown) => void, turnIndex: number) => void) {
  const events: ThreadEvent[] = []
  let onData: ((chunk: Buffer) => void) | null = null
  let turnIndex = 0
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
      } else if (msg.method === 'session/prompt' && msg.id !== undefined) {
        const currentTurn = ++turnIndex
        queueMicrotask(() => onPrompt(msg.id!, push, currentTurn))
      }
    },
    onData: (cb) => { onData = cb },
    onClose: () => undefined,
    close: async () => undefined
  }
  const adapter = new AntigravityConversationAdapter(() => transport, { reactiveIdleMs: 25 })
  return { adapter, events, push }
}

describe('Item 14 · Antigravity subagent & background command events', () => {
  test('keeps async invoke_subagent running after launch returns completed and settles on reactive turn completion', async () => {
    const { adapter, events, push } = createAcpHarness((id, send) => {
      send({
        jsonrpc: '2.0', method: 'session/update',
        params: {
          sessionId: 'agy-s1',
          update: {
            sessionUpdate: 'tool_call', toolCallId: 'tc-sub-1', title: 'invoke_subagent', kind: 'other',
            status: 'in_progress', rawInput: { Role: 'Wave I3-A Worktree Engine', Prompt: 'Implement worktree_mgr.rs' }
          }
        }
      })
      send({
        jsonrpc: '2.0', method: 'session/update',
        params: {
          sessionId: 'agy-s1',
          update: {
            sessionUpdate: 'tool_call', toolCallId: 'tc-daemon-1', title: 'run_command', kind: 'execute',
            status: 'in_progress', rawInput: { CommandLine: 'npm run dev', IsDaemon: true }
          }
        }
      })
      // Launch tool returns status=completed immediately with child conversationId while subagent runs in background.
      send({
        jsonrpc: '2.0', method: 'session/update',
        params: {
          sessionId: 'agy-s1',
          update: {
            sessionUpdate: 'tool_call_update', toolCallId: 'tc-sub-1', status: 'completed',
            rawOutput: { conversationId: 'conv-wave-i3-a' }
          }
        }
      })
      // Failed daemon transitions immediately to failed.
      send({
        jsonrpc: '2.0', method: 'session/update',
        params: {
          sessionId: 'agy-s1',
          update: {
            sessionUpdate: 'tool_call_update', toolCallId: 'tc-daemon-1', status: 'failed',
            rawOutput: 'EADDRINUSE'
          }
        }
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    })

    await adapter.start({ rootPath: '/repo', nativeSessionId: null, access: 'workspace-write' }, (event) => events.push(event))
    await adapter.send('Launch wave I3')
    await new Promise((resolve) => setTimeout(resolve, 35))

    const latestById = (): Map<string, Extract<ThreadEvent, { type: 'subagent' }>> => {
      const map = new Map<string, Extract<ThreadEvent, { type: 'subagent' }>>()
      for (const event of events) {
        if (event.type === 'subagent') map.set(event.id, event)
      }
      return map
    }

    // After Turn 1 ends, the launched subagent MUST still be running (not 0s Completed) while the failed daemon is failed.
    const afterLaunch = latestById()
    const subRunning = afterLaunch.get('antigravity-task:agy-s1:tc-sub-1')
    expect(subRunning).toMatchObject({
      action: 'Background agent',
      state: 'running',
      prompt: 'Wave I3-A Worktree Engine',
      receiverThreadIds: ['conv-wave-i3-a']
    })
    expect(subRunning?.completedAt).toBeUndefined()
    expect(afterLaunch.get('antigravity-task:agy-s1:tc-daemon-1')).toMatchObject({
      action: 'Background command',
      state: 'failed',
      agents: [{ threadId: 'tc-daemon-1', status: 'failed', message: 'EADDRINUSE' }]
    })

    // Reactive wakeup turn arrives once subagent finishes and concludes without scheduling new work.
    push({
      jsonrpc: '2.0', method: 'session/update',
      params: {
        sessionId: 'agy-s1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Wave I3-A finished.' } }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 60))

    const afterReactive = latestById().get('antigravity-task:agy-s1:tc-sub-1')
    expect(afterReactive).toMatchObject({
      action: 'Background agent',
      state: 'completed',
      receiverThreadIds: ['conv-wave-i3-a'],
      agents: [{ threadId: 'conv-wave-i3-a', status: 'completed' }]
    })
    expect(afterReactive?.completedAt).toBeTypeOf('number')
    await adapter.dispose()
  })

  test('completes synchronous timed run_command immediately while keeping backgrounded run_command running until killed', async () => {
    const { adapter, events } = createAcpHarness((id, send, turn) => {
      if (turn === 1) {
        // Synchronous command with NotificationTimeoutSeconds that finishes inside the wait window.
        send({
          jsonrpc: '2.0', method: 'session/update',
          params: {
            sessionId: 'agy-s1',
            update: {
              sessionUpdate: 'tool_call', toolCallId: 'tc-sync-cmd', title: 'run_command', kind: 'execute',
              status: 'in_progress', rawInput: { CommandLine: 'npm run test:rust', NotificationTimeoutSeconds: 120 }
            }
          }
        })
        send({
          jsonrpc: '2.0', method: 'session/update',
          params: {
            sessionId: 'agy-s1',
            update: {
              sessionUpdate: 'tool_call_update', toolCallId: 'tc-sync-cmd', status: 'completed',
              rawOutput: 'Command exited with code 0.'
            }
          }
        })
        // Command that moved to background after WaitMsBeforeAsync.
        send({
          jsonrpc: '2.0', method: 'session/update',
          params: {
            sessionId: 'agy-s1',
            update: {
              sessionUpdate: 'tool_call', toolCallId: 'tc-bg-cmd', title: 'run_command', kind: 'execute',
              status: 'in_progress', rawInput: { CommandLine: 'cargo watch', NotificationTimeoutSeconds: 120 }
            }
          }
        })
        send({
          jsonrpc: '2.0', method: 'session/update',
          params: {
            sessionId: 'agy-s1',
            update: {
              sessionUpdate: 'tool_call_update', toolCallId: 'tc-bg-cmd', status: 'completed',
              rawOutput: 'Tool is running as a background task with task id: task-42'
            }
          }
        })
        send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
      } else {
        // Explicitly kill the background task.
        send({
          jsonrpc: '2.0', method: 'session/update',
          params: {
            sessionId: 'agy-s1',
            update: {
              sessionUpdate: 'tool_call', toolCallId: 'tc-kill-1', title: 'manage_task', kind: 'other',
              status: 'completed', rawInput: { Action: 'kill', TaskId: 'task-42' }
            }
          }
        })
        send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
      }
    })

    await adapter.start({ rootPath: '/repo', nativeSessionId: null, access: 'workspace-write' }, (event) => events.push(event))
    await adapter.send('Run builds')
    await new Promise((resolve) => setTimeout(resolve, 35))

    const byId = new Map<string, Extract<ThreadEvent, { type: 'subagent' }>>()
    for (const event of events) {
      if (event.type === 'subagent') byId.set(event.id, event)
    }
    expect(byId.get('antigravity-task:agy-s1:tc-sync-cmd')?.state).toBe('completed')
    expect(byId.get('antigravity-task:agy-s1:tc-bg-cmd')).toMatchObject({
      action: 'Background command',
      state: 'running',
      receiverThreadIds: ['task-42']
    })

    await adapter.send('Stop cargo watch')
    await new Promise((resolve) => setTimeout(resolve, 35))
    for (const event of events) {
      if (event.type === 'subagent') byId.set(event.id, event)
    }
    expect(byId.get('antigravity-task:agy-s1:tc-bg-cmd')?.state).toBe('interrupted')
    await adapter.dispose()
  })

  test('stopTask interrupts a tracked async background task and clears pending background hold', async () => {
    const { adapter, events } = createAcpHarness((id, send) => {
      send({
        jsonrpc: '2.0', method: 'session/update',
        params: {
          sessionId: 'agy-s1',
          update: {
            sessionUpdate: 'tool_call', toolCallId: 'tc-bg-bench', title: 'run_command', kind: 'execute',
            status: 'in_progress', rawInput: { CommandLine: 'Write-Output bench', NotificationTimeoutSeconds: 120 }
          }
        }
      })
      send({
        jsonrpc: '2.0', method: 'session/update',
        params: {
          sessionId: 'agy-s1',
          update: {
            sessionUpdate: 'tool_call_update', toolCallId: 'tc-bg-bench', status: 'completed',
            rawOutput: 'Tool is running as a background task with task id: task-bench-1'
          }
        }
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    })

    await adapter.start({ rootPath: '/repo', nativeSessionId: null, access: 'workspace-write' }, (event) => events.push(event))
    expect(adapter.capabilities.stopTasks).toBe(true)
    await adapter.send('Run bench')
    await new Promise((resolve) => setTimeout(resolve, 35))
    expect(adapter.hasPendingBackground()).toBe(true)

    expect(adapter.capabilities.taskStopScope).toBe('tracking')
    expect(threadCapabilityManifest('antigravity', adapter.capabilities).features.subagentLifecycle.enabled).toBe(false)
    const count = events.length
    await expect(stopRunningTask(adapter, events, 'task-bench-1')).rejects.toThrow('cannot stop background tasks')
    expect(events).toHaveLength(count)
    expect(adapter.hasPendingBackground()).toBe(true)

    await adapter.stopTask('task-bench-1')
    const latest = [...events].reverse().find((event): event is Extract<ThreadEvent, { type: 'subagent' }> => event.type === 'subagent')
    expect(latest).toMatchObject({ state: 'interrupted', receiverThreadIds: ['task-bench-1'] })
    expect(adapter.hasPendingBackground()).toBe(false)
    await adapter.dispose()
  })
})
