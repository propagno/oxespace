import { expect, it, vi } from 'vitest'
import { ThreadModelService } from '../electron/main/services/conversation/thread-models'
import type { ConversationThread } from '../shared/types/thread'
import type { ConversationTransport } from '../electron/main/services/conversation/codex-conversation'

it('shares discovery, caches by project and closes every native transport', async () => {
  const requests: string[] = [], close = vi.fn(async () => {})
  const spawn = vi.fn((): ConversationTransport => {
    let receive = (_data: Uint8Array) => {}
    return { close, onClose: () => {}, onData: callback => { receive = callback }, write: line => {
      const message = JSON.parse(line)
      requests.push(message.method)
      if (message.id === undefined) return
      queueMicrotask(() => receive(Buffer.from(JSON.stringify({ id: message.id, result: message.method === 'model/list' ? { data: [{ model: 'native', displayName: 'Native', isDefault: true, defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] }] } : {} }) + '\n')))
    } }
  })
  const service = new ThreadModelService(() => 'codex', spawn, async () => ({ mayOverride: false }))
  const thread = { provider: 'codex', rootPath: '/one' } as ConversationThread
  const [first, second] = await Promise.all([service.list(thread), service.list(thread, true)])
  expect(first).toEqual(second)
  expect(first).toMatchObject({ defaultModel: 'native', defaultKnown: true, models: [{ id: 'native', efforts: ['low', 'high'] }] })
  await service.list(thread)
  expect(spawn).toHaveBeenCalledTimes(1)
  await service.list({ ...thread, rootPath: '/two' })
  expect(spawn).toHaveBeenCalledTimes(2)
  expect(close).toHaveBeenCalledTimes(2)
  expect(requests).not.toContain('turn/start')
  await service.stop()
  await expect(service.list(thread)).rejects.toThrow('shutting down')
})

function codexTransport(): { spawn: () => ConversationTransport } {
  return { spawn: () => {
    let receive = (_data: Uint8Array) => {}
    return { close: async () => {}, onClose: () => {}, onData: callback => { receive = callback }, write: line => {
      const message = JSON.parse(line)
      if (message.id === undefined) return
      queueMicrotask(() => receive(Buffer.from(JSON.stringify({ id: message.id, result: message.method === 'model/list' ? { data: [{ model: 'native', displayName: 'Native', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }] } : {} }) + String.fromCharCode(10))))
    } }
  } }
}

it('queries and caches Codex models using the conversation account', async () => {
  const spawn = vi.fn((_command, _args, _cwd, _accountEnv) => codexTransport().spawn())
  const detectOverride = vi.fn(async () => ({ mayOverride: false }))
  const service = new ThreadModelService(() => 'codex', spawn, detectOverride,
    thread => ({ CODEX_HOME: thread.accountId ?? 'default' }))
  const thread = { provider: 'codex', rootPath: '/repo', accountId: 'first' } as ConversationThread
  try {
    await service.list(thread)
    await service.list(thread)
    await service.list({ ...thread, accountId: 'second' })
    expect(spawn.mock.calls.map(call => call[3])).toEqual([{ CODEX_HOME: 'first' }, { CODEX_HOME: 'second' }])
    expect(detectOverride).toHaveBeenLastCalledWith('codex', '/repo', expect.objectContaining({ CODEX_HOME: 'second' }))
  } finally {
    await service.stop()
  }
})

it('names no default when project or user settings may choose another model without a resolved id', async () => {
  const service = new ThreadModelService(() => 'codex', codexTransport().spawn, async () => ({ mayOverride: true }))
  const catalog = await service.list({ provider: 'codex', rootPath: '/override' } as ConversationThread)
  expect(catalog.defaultKnown).toBe(false)
  expect(catalog.defaultModel).toBeUndefined()
  expect(catalog.models.map(model => model.isDefault)).toEqual([false])
  await service.stop()
})

it('preserves defaultKnown and resolved defaultModel when settings provide a concrete overrideModel', async () => {
  const service = new ThreadModelService(() => 'codex', codexTransport().spawn, async () => ({ mayOverride: true, overrideModel: 'gpt-5.4-codex' }))
  const catalog = await service.list({ provider: 'codex', rootPath: '/override-known' } as ConversationThread)
  expect(catalog.defaultKnown).toBe(true)
  expect(catalog.defaultModel).toBe('gpt-5.4-codex')
  await service.stop()
})

it('marks a concrete defaultModel for Antigravity catalogs so the chip never falls back to Provider default', async () => {
  const spawn = vi.fn((): ConversationTransport => {
    let onData = (_chunk: Uint8Array) => {}
    let onClose = () => {}
    return {
      close: async () => {},
      write: () => {},
      onData: cb => { onData = cb },
      onClose: cb => {
        onClose = cb
        queueMicrotask(() => {
          onData(Buffer.from('gemini-4-carbon-low\tGemini 4 Carbon (Low)\ngemini-4-carbon-medium\tGemini 4 Carbon (Medium)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\n'))
          onClose()
        })
      }
    }
  })
  const service = new ThreadModelService(() => 'agy', spawn, async () => ({ mayOverride: false }))
  const catalog = await service.list({ provider: 'antigravity', rootPath: '/agy' } as ConversationThread)
  expect(catalog.defaultKnown).toBe(true)
  expect(catalog.defaultModel).toBe('gemini-4-carbon')
  expect(catalog.models.find(model => model.id === 'gemini-4-carbon')?.isDefault).toBe(true)
  await service.stop()
})

it('exposes low/medium/high/max efforts for compatible Claude models when CLI omits supportedEffortLevels', async () => {
  const spawn = vi.fn((): ConversationTransport => {
    let receive = (_data: Uint8Array) => {}
    return {
      close: async () => {},
      onClose: () => {},
      onData: callback => { receive = callback },
      write: line => {
        const message = JSON.parse(line)
        if (message.type !== 'control_request') return
        queueMicrotask(() => receive(Buffer.from(JSON.stringify({
          type: 'control_response',
          response: {
            request_id: message.request_id,
            subtype: 'success',
            response: {
              commands: [],
              models: [
                { value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5' },
                { value: 'claude-opus-5-5', displayName: 'Claude Opus 5.5', description: 'Deep reasoning' },
                { value: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5', description: 'Balanced' },
                { value: 'claude-haiku-4-5', displayName: 'Claude Haiku 4.5', description: 'Fast' }
              ]
            }
          }
        }) + '\n')))
      }
    }
  })
  const service = new ThreadModelService(() => 'claude', spawn, async () => ({ mayOverride: false }))
  const catalog = await service.list({ provider: 'claude', rootPath: '/claude' } as ConversationThread)
  expect(catalog.defaultModel).toBe('default')
  expect(catalog.models.find(model => model.id === 'default')?.efforts).toEqual(['low', 'medium', 'high', 'max'])
  expect(catalog.models.find(model => model.id === 'claude-opus-5-5')?.efforts).toEqual(['low', 'medium', 'high', 'max'])
  expect(catalog.models.find(model => model.id === 'claude-sonnet-5-5')?.efforts).toEqual(['low', 'medium', 'high', 'max'])
  expect(catalog.models.find(model => model.id === 'claude-haiku-4-5')?.efforts).toEqual([])
  await service.stop()
})
