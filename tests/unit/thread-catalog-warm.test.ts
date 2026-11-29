import { afterEach, describe, expect, it, vi } from 'vitest'
import { ThreadModelService } from '../../electron/main/services/conversation/thread-models'
import { ThreadCommandService } from '../../electron/main/services/conversation/thread-commands'
import { scheduleCatalogWarm, warmCatalogs, type CatalogWarmHost } from '../../electron/main/services/conversation/thread-catalog-warm'
import type { ConversationTransport } from '../../electron/main/services/conversation/codex-conversation'
import type { ConversationThread } from '../../shared/types/thread'

/**
 * OXE-517: a new conversation waited on the CLI for its models (3.8 s), commands (3.8 s) and account (3.1 s). Expired
 * catalogs now answer at once while one new read runs, and the latest conversation of each agent warms them at idle.
 */
const thread = { id: 't', workspaceId: 'thread:p', projectId: 'p', rootPath: '/repo', provider: 'codex' } as ConversationThread

/** A `codex app-server` that answers `model/list` and `skills/list` once `gate` opens; each start is counted. */
function appServer() {
  const spawned: string[] = []
  let release: () => void = () => {}, gate = Promise.resolve(), generation = 0
  const factory = (command: string) => {
    spawned.push(command)
    const label = `v${++generation}`, held = gate
    let receive: (chunk: Uint8Array) => void = () => {}
    const transport: ConversationTransport = {
      onData: listener => { receive = listener }, onClose: () => {}, close: vi.fn(async () => {}),
      write: line => {
        const message = JSON.parse(line)
        if (message.id === undefined) return
        const result = message.method === 'model/list' ? { data: [{ id: `model-${label}`, model: `model-${label}`, displayName: label, isDefault: true }] }
          : message.method === 'skills/list' ? { data: [{ skills: [{ name: `skill-${label}`, description: label, path: `/skills/${label}/SKILL.md`, enabled: true }] }] } : {}
        void held.then(() => receive(Buffer.from(JSON.stringify({ id: message.id, result }) + '\n')))
      }
    }
    return transport
  }
  return { factory, spawned, hold: () => { gate = new Promise(resolve => { release = resolve }) }, release: () => { release(); gate = Promise.resolve() } }
}
const settled = async <T>(promise: Promise<T>): Promise<boolean> => {
  let done = false
  void promise.then(() => { done = true }, () => { done = true })
  for (let i = 0; i < 20; i++) await Promise.resolve()
  return done
}
/** Whether a promise answers while the CLI is held: file reads take real time, so this waits up to a second. */
const answers = <T>(promise: Promise<T>): Promise<boolean> => Promise.race([promise.then(() => true, () => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 1_000))])
let clock: ReturnType<typeof vi.spyOn> | undefined
afterEach(() => { clock?.mockRestore(); clock = undefined })
const freeze = () => { let now = 1_000_000; clock = vi.spyOn(Date, 'now').mockImplementation(() => now); return (ms: number) => { now += ms } }

describe('new conversation catalogs (OXE-517)', () => {
  it('an expired model catalog answers at once and is read again in the background', async () => {
    const advance = freeze(), server = appServer()
    const service = new ThreadModelService(() => 'codex', command => server.factory(command), async () => ({ mayOverride: false }))
    expect((await service.list(thread)).models.map(model => model.id)).toEqual(['model-v1'])
    advance(60_001)
    server.hold()
    // Expired: the catalog that was read answers without waiting for the CLI.
    const stale = service.list(thread)
    expect(await answers(stale)).toBe(true)
    expect((await stale).models.map(model => model.id)).toEqual(['model-v1'])
    expect(await answers(service.list(thread))).toBe(true)
    expect(server.spawned).toHaveLength(2)
    server.release()
    await vi.waitFor(async () => expect((await service.list(thread)).models.map(model => model.id)).toEqual(['model-v2']))
    expect(server.spawned).toHaveLength(2)
    // An explicit refresh still waits for the CLI.
    server.hold()
    const forced = service.list(thread, true)
    expect(await settled(forced)).toBe(false)
    server.release()
    expect((await forced).models.map(model => model.id)).toEqual(['model-v3'])
    await service.stop()
  })

  it('an expired command catalog answers at once and is read again in the background', async () => {
    const advance = freeze(), server = appServer()
    const service = new ThreadCommandService(() => 'codex', { home: '/no-home', transport: command => server.factory(command) })
    const names = async () => (await service.list(thread)).commands.map(command => command.name)
    expect(await names()).toContain('skill-v1')
    advance(60_001)
    server.hold()
    const stale = service.list(thread)
    expect(await answers(stale)).toBe(true)
    expect((await stale).commands.map(command => command.name)).toContain('skill-v1')
    expect(server.spawned).toHaveLength(2)
    server.release()
    await vi.waitFor(async () => expect(await names()).toContain('skill-v2'))
    expect(server.spawned).toHaveLength(2)
    await service.stop()
  })

  it("the idle warm-up reads account, models and commands of each agent's latest conversation once", async () => {
    const host: CatalogWarmHost = {
      list: () => [
        { id: 'codex-old', provider: 'codex', workspaceId: 'thread:a', updatedAt: 10 },
        { id: 'codex-new', provider: 'codex', workspaceId: 'thread:b', updatedAt: 30 },
        { id: 'claude-archived', provider: 'claude', workspaceId: 'thread:a', updatedAt: 50, archived: true },
        { id: 'claude-latest', provider: 'claude', workspaceId: 'thread:a', updatedAt: 20 }
      ],
      account: vi.fn(async () => ({})), models: vi.fn(async () => ({})), commands: vi.fn(async () => { throw Error('CLI missing') })
    }
    vi.useFakeTimers()
    try {
      const warm = scheduleCatalogWarm(host, 5_000)
      await vi.advanceTimersByTimeAsync(4_999)
      expect(host.models).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(await warm.done).toEqual(['codex', 'claude'])
    } finally { vi.useRealTimers() }
    expect(vi.mocked(host.models).mock.calls.map(call => call[0])).toEqual(['codex-new', 'claude-latest'])
    expect(vi.mocked(host.commands).mock.calls.map(call => call[0])).toEqual(['codex-new', 'claude-latest'])
    expect(host.account).toHaveBeenCalledWith({ provider: 'codex', workspaceId: 'thread:b', threadId: 'codex-new' })
    expect(host.account).toHaveBeenCalledWith({ provider: 'claude', workspaceId: 'thread:a', threadId: 'claude-latest' })
  })

  it('the warm-up starts nothing without conversations', async () => {
    const host: CatalogWarmHost = { list: () => [], account: vi.fn(async () => ({})), models: vi.fn(async () => ({})), commands: vi.fn(async () => ({})) }
    expect(await warmCatalogs(host)).toEqual([])
    expect(host.account).not.toHaveBeenCalled()
    expect(host.models).not.toHaveBeenCalled()
    expect(host.commands).not.toHaveBeenCalled()
    // Cancelled before it runs (the app closing), it reads nothing either.
    const busy: CatalogWarmHost = { ...host, list: () => [{ id: 'x', provider: 'codex', workspaceId: 'thread:a', updatedAt: 1 }] }
    vi.useFakeTimers()
    try {
      scheduleCatalogWarm(busy, 5_000).cancel()
      await vi.advanceTimersByTimeAsync(10_000)
    } finally { vi.useRealTimers() }
    expect(busy.models).not.toHaveBeenCalled()
  })
})
