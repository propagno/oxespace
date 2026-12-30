import { describe, expect, it, vi } from 'vitest'
import { CodexConversationAdapter, type ConversationTransport } from '../../electron/main/services/conversation/codex-conversation'
import { fallbackModel, readCodexCatalog, refusedForModel } from '../../electron/main/services/conversation/codex-model-fallback'
import type { ThreadEvent } from '../../shared/types/thread'

/**
 * OXE-519: a fresh profile whose Codex config names a model the account does not have (gpt-6-astra) failed every turn.
 * The stand-in app-server below answers like the real one: `thread/start` reports the config's model, `model/list` the
 * account's catalog, and `turn/start` refuses a model the account cannot use.
 */
type Catalog = Array<{ model: string; isDefault?: boolean; efforts?: string[] }> | 'error' | 'silent'
function server(options: { session?: Promise<void>; configModel?: string; catalog: Catalog; refuse?: string[] }) {
  let receive: (chunk: Uint8Array) => void = () => {}
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  const reply = (value: unknown) => queueMicrotask(() => receive(Buffer.from(JSON.stringify(value) + '\n')))
  const transport: ConversationTransport = {
    write: line => {
      const message = JSON.parse(line)
      if (!message.method || message.id === undefined) return
      requests.push({ method: message.method, params: message.params ?? {} })
      if (message.method === 'model/list') {
        if (options.catalog === 'silent') return
        if (options.catalog === 'error') { reply({ id: message.id, error: { code: -32601, message: 'Method not found' } }); return }
        reply({ id: message.id, result: { data: options.catalog.map(entry => ({ id: entry.model, model: entry.model, displayName: entry.model, isDefault: entry.isDefault === true,
          supportedReasoningEfforts: (entry.efforts ?? ['low', 'medium']).map(reasoningEffort => ({ reasoningEffort })), defaultReasoningEffort: (entry.efforts ?? ['low', 'medium'])[0] })) } })
        return
      }
      if (message.method === 'turn/start' && options.refuse?.includes(String(message.params.model))) {
        reply({ id: message.id, error: { code: -32600, message: `The model \`${message.params.model}\` does not exist or you do not have access to it.` } })
        return
      }
      const result = message.method === 'thread/start' || message.method === 'thread/resume'
        ? { thread: { id: 'native-A' }, ...(options.configModel ? { model: options.configModel } : {}), reasoningEffort: 'medium' }
        : message.method === 'turn/start' ? { turn: { id: `turn-${requests.length}` } } : {}
      if (options.session && message.method === 'thread/start') {
        void options.session.then(() => reply({ id: message.id, result }))
      } else reply({ id: message.id, result })
    },
    onData: listener => { receive = listener },
    onClose: () => {},
    close: vi.fn(async () => {})
  }
  const events: ThreadEvent[] = []
  const adapter = new CodexConversationAdapter(transport)
  const turnStarts = () => requests.filter(request => request.method === 'turn/start')
  const notices = () => events.filter(event => event.type === 'tool' && event.name === 'modelFallback')
  const notify = (value: unknown) => receive(Buffer.from(JSON.stringify(value) + '\n'))
  return { adapter, events, requests, turnStarts, notices, notify, start: (model?: string) => adapter.start({ rootPath: '/project', nativeSessionId: null, ...(model ? { model } : {}) }, event => events.push(event)) }
}
const ACCOUNT: Catalog = [{ model: 'gpt-6-luna' }, { model: 'gpt-5.6-terra' }, { model: 'gpt-5.6-luna' }]

describe('Codex model fallback (OXE-519)', () => {
  it("a configured model missing from the account's catalog falls back to a listed one and says so once", async () => {
    const f = server({ configModel: 'gpt-6-astra', catalog: [{ model: 'gpt-5.6-terra' }, { model: 'gpt-6-luna', isDefault: true }], refuse: ['gpt-6-astra'] })
    await f.start()
    await f.adapter.send('First')
    f.notify({ method: 'turn/completed', params: { threadId: 'native-A', turn: { status: 'completed' } } })
    await f.adapter.send('Second')
    expect(f.turnStarts()).toHaveLength(2)
    expect(f.turnStarts()[0].params.model).toBe('gpt-6-luna')
    expect(f.turnStarts().every(request => request.params.model === 'gpt-6-luna')).toBe(true)
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'configuration', model: 'gpt-6-luna' }))
    expect(f.notices()).toHaveLength(1)
    expect(f.notices()[0]).toMatchObject({ state: 'completed', detail: expect.stringContaining('gpt-6-astra') })
    expect(f.events.some(event => event.type === 'completed' && event.status === 'failed')).toBe(false)
    await f.adapter.dispose()
  })

  it('reads an explicit model alongside opening, without exposing an unconfirmed session', async () => {
    let release!: () => void
    const session = new Promise<void>(resolve => { release = resolve })
    const f = server({ session, catalog: ACCOUNT })
    const starting = f.start('unavailable')
    try {
      await vi.waitFor(() => expect(f.requests.map(r => r.method)).toEqual(['initialize', 'thread/start', 'model/list']))
      expect(f.events.some(event => event.type === 'session' || event.type === 'configuration')).toBe(false)
      expect(f.turnStarts()).toHaveLength(0)
    } finally {
      release()
      await starting
    }
    await f.adapter.send('Hello')
    expect(f.turnStarts()[0].params.model).toBe('gpt-6-luna')
    expect(f.requests.filter(r => r.method === 'model/list')).toHaveLength(1)
    await f.adapter.dispose()
  })

  it('a catalog without a default falls back to its first model', async () => {
    const f = server({ configModel: 'gpt-6-astra', catalog: ACCOUNT, refuse: ['gpt-6-astra'] })
    await f.start()
    await f.adapter.send('Hello')
    expect(f.turnStarts()).toHaveLength(1)
    expect(f.turnStarts()[0].params.model).toBe('gpt-6-luna')
    expect(fallbackModel('gpt-6-astra', [{ id: 'b', isDefault: false, efforts: [] }, { id: 'c', isDefault: false, efforts: [] }])?.id).toBe('b')
    await f.adapter.dispose()
  })

  it('a model in the catalog is kept and nothing is said', async () => {
    const f = server({ catalog: ACCOUNT })
    await f.start('gpt-5.6-terra')
    await f.adapter.send('Hello')
    expect(f.turnStarts()[0].params.model).toBe('gpt-5.6-terra')
    expect(f.notices()).toEqual([])
    // Without a configured model the CLI picks its own: the catalog is not even read.
    const g = server({ catalog: ACCOUNT })
    await g.start()
    await g.adapter.send('Hello')
    expect(g.requests.map(request => request.method)).not.toContain('model/list')
    expect(g.turnStarts()[0].params).not.toHaveProperty('model')
    await f.adapter.dispose(); await g.adapter.dispose()
  })

  it('a turn the server refuses for its model is sent again once on the fallback', async () => {
    // The catalog still lists the model, but the server refuses it (a plan change between the list and the turn).
    const f = server({ catalog: [{ model: 'gpt-6-astra' }, { model: 'gpt-6-luna', isDefault: true }], refuse: ['gpt-6-astra'] })
    await f.start('gpt-6-astra')
    await f.adapter.send('Hello')
    expect(f.turnStarts().map(request => request.params.model)).toEqual(['gpt-6-astra', 'gpt-6-luna'])
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'turn-accepted' }))
    expect(f.notices()).toHaveLength(1)
    // A refusal that is not about the model is not retried.
    expect(refusedForModel(new Error('Rate limit reached for requests'))).toBe(false)
    expect(refusedForModel(new Error('The model `gpt-6-astra` does not exist or you do not have access to it.'))).toBe(true)
    // With nothing else to use, the refusal stands as a failed turn.
    const g = server({ catalog: [{ model: 'gpt-6-astra' }], refuse: ['gpt-6-astra'] })
    await g.start('gpt-6-astra')
    await expect(g.adapter.send('Hello')).rejects.toThrow()
    expect(g.turnStarts()).toHaveLength(1)
    await f.adapter.dispose(); await g.adapter.dispose()
  })

  it('a catalog that cannot be read keeps the configured model', async () => {
    const f = server({ catalog: 'error' })
    await f.start('gpt-6-astra')
    await f.adapter.send('Hello')
    expect(f.turnStarts()[0].params.model).toBe('gpt-6-astra')
    expect(f.notices()).toEqual([])
    await f.adapter.dispose()
    // A catalog that never answers costs at most the limit, then the model stays.
    const silent = { request: vi.fn(() => new Promise<unknown>(() => undefined)) }
    const startedAt = Date.now()
    expect(await readCodexCatalog(silent, 50)).toBeNull()
    expect(Date.now() - startedAt).toBeLessThan(1_000)
  })
})

it('keeps the configured model from a late page and never falls back on a partial catalog', async () => {
  let page = 0
  const catalog = await readCodexCatalog({ request: async () => ({
    data: [{ model: 'm' + ++page }], nextCursor: page < 6 ? String(page) : null
  }) })
  expect(catalog).toHaveLength(6)
  expect(fallbackModel('m6', catalog)).toBeNull()
  const incomplete = await readCodexCatalog({ request: async () => ({ data: [{ model: 'other' }], nextCursor: 'repeat' }) })
  expect(incomplete).toBeNull()
})
