import { describe, expect, it } from 'vitest'
import type { ThreadEvent } from '../shared/types/thread'
import { isTerminalToolState, nextToolState } from '../electron/main/services/conversation/kernel/tool-call-machine'
import { AntigravityConversationAdapter } from '../electron/main/services/conversation/antigravity-conversation'
import type { ConversationTransport } from '../electron/main/services/conversation/codex-conversation'

describe('Antigravity adapter tool normalization', () => {
  it('treats cancelled tools as terminal, maps list to LS, and reads CommandLine', async () => {
    let onData: ((chunk: Buffer) => void) | undefined
    const emitJson = (payload: unknown) => onData?.(Buffer.from(`${JSON.stringify(payload)}\n`))
    const transport: ConversationTransport = {
      write: (line: string) => {
        const msg = JSON.parse(line) as { id?: number; method?: string }
        queueMicrotask(() => {
          if (msg.method === 'initialize') {
            emitJson({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { version: '1.6.0' } } })
          } else if (msg.method === 'session/new') {
            emitJson({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1', models: { availableModels: [] }, modes: { currentModeId: 'default', availableModes: ['default'] } } })
          } else if (msg.id !== undefined) {
            emitJson({ jsonrpc: '2.0', id: msg.id, result: {} })
          }
        })
      },
      onData: cb => { onData = cb },
      onClose: () => {},
      close: async () => {}
    }
    const events: ThreadEvent[] = []
    const adapter = new AntigravityConversationAdapter(() => transport)
    await adapter.start({ rootPath: '/repo', nativeSessionId: null, access: 'workspace-write' }, event => events.push(event))

    emitJson({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's1',
        update: { sessionUpdate: 'tool_call', toolCallId: 'c1', kind: 'execute', status: 'cancelled', rawInput: { CommandLine: 'npm run dev' } }
      }
    })
    emitJson({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's1',
        update: { sessionUpdate: 'tool_call', toolCallId: 'c2', kind: 'list', status: 'completed', title: 'List src' }
      }
    })

    const cancelledTool = events.find(e => e.type === 'tool' && e.id === 'c1')
    expect(cancelledTool).toMatchObject({ type: 'tool', state: 'cancelled', detail: 'npm run dev' })
    if (cancelledTool?.type !== 'tool') throw new Error('Missing cancellation')
    expect(isTerminalToolState(cancelledTool.state)).toBe(true)
    expect(nextToolState(cancelledTool.state, 'running')).toBe('cancelled')
    const listTool = events.find(e => e.type === 'tool' && e.id === 'c2')
    expect(listTool).toMatchObject({ type: 'tool', name: 'LS', state: 'completed' })
    await adapter.dispose()
  })
})
