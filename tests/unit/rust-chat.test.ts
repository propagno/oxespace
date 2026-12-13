import { channel } from 'node:diagnostics_channel'
import { afterEach, expect, it, vi } from 'vitest'
import { ThreadDeltaStream } from '../../electron/main/services/conversation/thread-delta-stream'
import { rustChat, rustChatEnabled } from '../../electron/main/services/conversation/rust-chat'
import { resolveTerminalContext } from '../../electron/main/services/conversation/thread-context-sources'
import type { ThreadStreamChunk } from '../../shared/types/thread'

const requestRpc = vi.hoisted(() => vi.fn())
vi.mock('../../electron/main/services/terminal/daemon-pty-module', () => ({
  getActivePtyDaemonClient: () => ({ requestRpc })
}))

afterEach(() => { vi.unstubAllEnvs(); requestRpc.mockReset() })

it('scopes the inventory by default and supports an explicit rollback', () => {
  vi.stubEnv('OXE_RUST_CHAT', undefined)
  expect(rustChatEnabled('resources')).toBe(true)
  expect(rustChatEnabled('checkpoint-auto')).toBe(false)
  vi.stubEnv('OXE_RUST_CHAT', 'resources,checkpoint-auto')
  expect(rustChatEnabled('checkpoint-auto')).toBe(true)
  expect(rustChatEnabled('checkpoint-node')).toBe(false)
  vi.stubEnv('OXE_RUST_CHAT', 'resources')
  expect(rustChatEnabled('checkpoint-auto')).toBe(false)
  expect(rustChatEnabled('events')).toBe(false)
  vi.stubEnv('OXE_RUST_CHAT', 'off')
  expect(rustChatEnabled('resources')).toBe(false)
})

it('sends only an authorized oversized Unicode screen and falls back on disconnect', async () => {
  const terminal = {
    peek: () => null,
    readScreen: () => ({ screen: '文'.repeat(5000), oscTitle: 'Shell', oscProgress: '' })
  }
  const input = { terminal, paneId: 'screen' }
  vi.stubEnv('OXE_RUST_CHAT', 'text')
  expect(await resolveTerminalContext(input)).toBeNull()
  expect(requestRpc).not.toHaveBeenCalled()
  requestRpc.mockRejectedValueOnce(new Error('offline'))
  const result = await resolveTerminalContext({ ...input, isAllowedPane: () => true })
  expect(requestRpc).toHaveBeenCalledOnce()
  expect(result?.bytes).toBe(8190)
  expect(result?.truncated).toBe(true)
  expect(result?.block).not.toContain('�')
})

it('defaults to local, honors individual flags and falls back on old daemons and oversized requests', async () => {
  vi.stubEnv('OXE_RUST_CHAT', '')
  expect(await rustChat('git', {})).toBeUndefined()
  vi.stubEnv('OXE_RUST_CHAT', 'text, events')
  expect(rustChatEnabled('events')).toBe(true)
  expect(rustChatEnabled('git')).toBe(false)
  expect(await rustChat('text', { text: '🚀'.repeat(530000) })).toBeUndefined()
  expect(requestRpc).not.toHaveBeenCalled()
  requestRpc.mockRejectedValueOnce(new Error('invalid_json'))
  expect(await rustChat('events', [])).toBeUndefined()
  expect(requestRpc).toHaveBeenCalledOnce()
})

it('does not delay a flush, duplicate a delayed answer or revive a discarded burst', async () => {
  vi.stubEnv('OXE_RUST_CHAT', 'events')
  const sent: ThreadStreamChunk[][] = []
  const live = new ThreadDeltaStream(() => {}, () => 0)
  live.setLive((_id, chunks) => sent.push(chunks))
  let release!: (chunks: ThreadStreamChunk[]) => void
  requestRpc.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
  const burst = () => {
    for (let i = 0; i < 50; i++) live.push('t', { type: 'delta', id: 'm', text: '🚀' })
  }
  burst()
  await new Promise(resolve => setImmediate(resolve))
  live.flush('t')
  expect(sent).toEqual([[{ id: 'm', at: 0, text: '🚀'.repeat(50) }]])
  burst()
  live.discard('t')
  release([{ id: 'm', at: 0, text: 'late' }])
  await new Promise(resolve => setImmediate(resolve))
  live.flushAll()
  expect(sent).toHaveLength(1)
  expect(requestRpc).toHaveBeenCalledOnce()
})

it('distinguishes native congestion and failure without exposing input, errors or results', async () => {
  vi.stubEnv('OXE_RUST_CHAT', 'text')
  const records: unknown[] = []
  const stream = channel('oxespace.chat.native')
  const capture = (record: unknown) => { records.push(record) }
  stream.subscribe(capture)
  try {
    requestRpc.mockResolvedValueOnce('sensitive result').mockRejectedValueOnce(new Error('sensitive error'))
    const first = rustChat('text', 'sensitive input')
    expect(await rustChat('text', 'second')).toBeUndefined()
    expect(await first).toBe('sensitive result')
    expect(await rustChat('text', 'third')).toBeUndefined()
    await rustChat('text', 'x'.repeat(2 ** 21))
    expect(records).toEqual(['busy', 'returned', 'failed', 'oversize'].map(result => ({
      operation: 'text', route: 'rpc', result, elapsedMs: expect.any(Number)
    })))
  } finally {
    stream.unsubscribe(capture)
  }
})
