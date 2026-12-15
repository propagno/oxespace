// @vitest-environment node
import { channel } from 'node:diagnostics_channel'
import { expect, it } from 'vitest'
import { THREAD_PROVIDERS } from '../../shared/threadProviders'
import type { ThreadProvider } from '../../shared/types/thread'
import { ClaudeConversationAdapter } from '../../electron/main/services/conversation/claude-conversation'
import { CodexConversationAdapter, type ConversationTransport } from '../../electron/main/services/conversation/codex-conversation'
import { AntigravityConversationAdapter } from '../../electron/main/services/conversation/antigravity-conversation'
import { ThreadDeltaStream } from '../../electron/main/services/conversation/thread-delta-stream'
import { observeLaunch } from '../../electron/main/services/conversation/chat-timing'

// Real adapters and stream, synthetic stdio. Deliberately reuse native IDs across
// providers to detect accidental routing by message ID instead of conversation.
function agent(provider: ThreadProvider) {
  let receive: (data: Uint8Array) => void = () => {}
  const emit = (data: unknown) => receive(Buffer.from(JSON.stringify(data) + '\n'))
  const transport: ConversationTransport & { endInput(): void } = {
    onData(listener) { receive = listener },
    onClose() {}, endInput() {}, async close() {},
    write(line) {
      const msg = JSON.parse(line)
      if (msg.request_id === 'initialize') {
        emit({ type: 'control_response', response: { request_id: 'initialize', subtype: 'success', response: {} } })
      }
      if (msg.id === undefined || !msg.method || msg.method === 'session/prompt') return
      const result = msg.method === 'thread/start' ? { thread: { id: 'session' } }
        : msg.method === 'turn/start' ? { turn: { id: 'turn' } }
        : msg.method === 'session/new' ? { sessionId: 'session' }
        : msg.method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {} } : {}
      queueMicrotask(() => emit({ id: msg.id, result }))
    }
  }
  const adapter = provider === 'codex' ? new CodexConversationAdapter(transport)
    : provider === 'claude' ? new ClaudeConversationAdapter(() => transport)
    : new AntigravityConversationAdapter(() => transport, {})
  return { provider, adapter, delta(text: string) {
    if (provider === 'codex') emit({ method: 'item/agentMessage/delta', params: { threadId: 'session', turnId: 'turn', itemId: 'same', delta: text } })
    if (provider === 'claude') emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })
    if (provider === 'antigravity') emit({ method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
  } }
}

it.each([1, 2, 3, 4, 8, 16])('isolates %i interleaved provider streams and reports one sample per send', async count => {
  const agents = Array.from({ length: count }, (_, i) => agent(THREAD_PROVIDERS[i % THREAD_PROVIDERS.length]))
  const visible = agents.map(() => ''), saved = agents.map(() => '')
  const stream = new ThreadDeltaStream((id, event) => { saved[Number(id)] += event.text }, id => saved[Number(id)].length)
  stream.setLive((id, chunks) => { for (const chunk of chunks) visible[Number(id)] += chunk.text })
  const samples: unknown[] = []
  const metrics = channel('oxespace.chat.provider')
  const capture = (sample: unknown) => { samples.push(sample) }
  metrics.subscribe(capture)
  try {
    await Promise.all(agents.map(async ({ adapter, provider }, i) => {
      const launch = observeLaunch(provider)
      await adapter.start({ rootPath: '/fixture', nativeSessionId: null }, event => {
        if (event.type === 'delta') stream.push(String(i), event)
      })
      launch('connected', adapter)
      await adapter.send('synthetic')
      launch('acknowledged')
    }))
    for (let j = 0; j < 64; j++) agents.forEach((item, i) => item.delta(i + 'é🚀'))
    stream.flushAll()
    expect(saved).toEqual(agents.map((_, i) => (i + 'é🚀').repeat(64)))
    expect(visible).toEqual(saved)
    expect(samples).toEqual(agents.map(({ provider }) => ({
      id: expect.any(Number), provider, localMs: expect.any(Number), firstDeltaMs: expect.any(Number)
    })))
  } finally {
    metrics.unsubscribe(capture)
    await Promise.all(agents.map(({ adapter }) => adapter.dispose()))
    stream.flushAll()
  }
})
