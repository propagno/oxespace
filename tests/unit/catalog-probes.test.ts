import { expect, it, vi } from 'vitest'
import type { ConversationThread } from '../../shared/types/thread'
import type { ConversationTransport } from '../../electron/main/services/conversation/codex-conversation'
import { ThreadCommandService } from '../../electron/main/services/conversation/thread-commands'
import { ThreadModelService } from '../../electron/main/services/conversation/thread-models'
import { CatalogProbes, probeScope } from '../../electron/main/services/conversation/catalog-probes'

const thread = { provider: 'codex', rootPath: '/synthetic/repo', accountId: 'a', agentProfileId: 'one' } as ConversationThread
const scope = probeScope(thread, 'fixture')
function fixture() {
  const requests: string[] = []
  const closed = vi.fn()
  const spawn = vi.fn((): ConversationTransport => {
    let receive: (data: Uint8Array) => void = () => {}
    let exit = () => {}
    return {
      onData(callback) { receive = callback },
      onClose(callback) { exit = callback },
      async close() { closed(); exit() },
      write(line) {
        const { id, method, request_id: requestId } = JSON.parse(line)
        requests.push(method ?? requestId)
        if (method === 'initialized') return
        const response = requestId === 'commands' ? {
          type: 'control_response',
          response: { subtype: 'success', request_id: requestId, response: {
            commands: [{ name: 'sample' }], models: [{ value: 'default', displayName: 'Default' }]
          } }
        } : {
          id, result: method === 'skills/list'
            ? { data: [{ skills: [{ name: 'sample', path: '/synthetic/sample' }] }] }
            : method === 'model/list' ? { data: [{ model: 'default', displayName: 'Default', isDefault: true }] } : {}
        }
        queueMicrotask(() => receive(Buffer.from(JSON.stringify(response) + '\n')))
      }
    }
  })
  const env = (item: ConversationThread) => ({ CODEX_HOME: item.accountId ?? 'unknown' })
  const models = new ThreadModelService(() => 'fixture', spawn, async () => ({ mayOverride: false }), env)
  const commands = new ThreadCommandService(() => 'fixture', { home: '/synthetic/home', probes: models.probes, accountEnvironment: env })
  return { spawn, closed, requests, models, commands }
}

it.each(['claude', 'codex'] as const)('uses a single %s discovery child and no session for concurrent catalog reads', async provider => {
  const { models, commands, spawn, closed, requests } = fixture()
  const item = { ...thread, provider }
  const [catalog, list] = await Promise.all([commands.list(item), models.list(item)])
  expect(spawn).toHaveBeenCalledOnce()
  expect(closed).toHaveBeenCalledOnce()
  expect(list.models[0]?.id).toBe('default')
  expect(catalog.commands.some(c => c.name === 'sample')).toBe(true)
  expect(requests.sort()).toEqual(provider === 'claude' ? ['commands'] : ['initialize', 'initialized', 'model/list', 'skills/list'])
  await Promise.all([models.list(item, true), commands.list(item, true)])
  expect(spawn).toHaveBeenCalledTimes(2)
  expect(closed).toHaveBeenCalledTimes(2)
  await commands.list({ ...item, accountId: 'b' })
  expect(spawn).toHaveBeenCalledTimes(3)
  expect(spawn).toHaveBeenLastCalledWith('fixture', expect.any(Array), item.rootPath, { CODEX_HOME: 'b' })
  await Promise.all([models.stop(), commands.stop()])
  expect(closed).toHaveBeenCalledTimes(3)
})

it('never joins probes across roots, accounts, profiles, commands or account homes', async () => {
  const { spawn, closed } = fixture()
  const probes = new CatalogProbes(spawn)
  const scopes = [
    scope, probeScope({ ...thread, rootPath: '/other' }, 'fixture'),
    probeScope({ ...thread, accountId: 'b' }, 'fixture'),
    probeScope({ ...thread, agentProfileId: 'two' }, 'fixture'),
    probeScope(thread, 'other'), probeScope(thread, 'fixture', { CODEX_HOME: 'other' })
  ]
  await Promise.all(scopes.map(key => probes.codex(key, async () => true)))
  expect(spawn).toHaveBeenCalledTimes(scopes.length)
  expect(closed).toHaveBeenCalledTimes(scopes.length)
})

it('keeps a shared peer alive if one reader fails, then closes it exactly once', async () => {
  const { spawn, closed } = fixture()
  const probes = new CatalogProbes(spawn)
  let finish!: () => void
  const reading = new Promise<void>(resolve => { finish = resolve })
  const first = probes.codex(scope, async () => { throw Error('unavailable') })
  const second = probes.codex(scope, async peer => { await reading; return peer.request('model/list', {}) })
  await expect(first).rejects.toThrow('unavailable')
  expect(closed).not.toHaveBeenCalled()
  finish()
  await expect(second).resolves.toHaveProperty('data')
  expect(closed).toHaveBeenCalledOnce()
})

it('stops a pending handshake once and rejects both readers and further discovery', async () => {
  let exit = () => {}
  const close = vi.fn(async () => exit())
  const probes = new CatalogProbes(() => ({ onData() {}, onClose(callback) { exit = callback }, write() {}, close }))
  const calls = Promise.allSettled([probes.codex(scope, async () => 1), probes.codex(scope, async () => 2)])
  await Promise.all([probes.stop(), probes.stop()])
  expect((await calls).map(c => c.status)).toEqual(['rejected', 'rejected'])
  expect(close).toHaveBeenCalledOnce()
  await expect(probes.codex(scope, async () => 3)).rejects.toThrow('shutting down')
})
