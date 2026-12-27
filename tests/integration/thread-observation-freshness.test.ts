import { ThreadObservations, type ObserveHost } from '../../electron/main/services/conversation/thread-observe'
import { recoveryReference } from '../../shared/threadRecoveryIdentity'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentConversationAdapter, ThreadEvent, ThreadProviderObservation } from '../../shared/types/thread'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import { ThreadHistory } from '../../electron/main/services/conversation/thread-history'

let db: AppDatabase
let manager: ThreadManager
afterEach(async () => {
  vi.useRealTimers()
  await manager.stop()
  db.close()
})

const terminal: ThreadProviderObservation = { state: 'completed', source: 'codex-app-server', nativeTurnId: 'native', observedAt: 1, detail: 'Finished' }
async function fixture() {
  db = openInMemoryDatabase()
  db.exec("INSERT INTO workspaces (id,name,root_path,layout,default_shell_profile_id) VALUES ('ws','Repo','/repo','1x1','builtin-claude')")
  let emit!: (event: ThreadEvent) => void
  let finish!: (value: ThreadProviderObservation) => void
  const observe = vi.fn<() => Promise<ThreadProviderObservation>>().mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const adapter: AgentConversationAdapter = {
    capabilities: { resume: true, approvals: true, attachments: false, modelSelection: false },
    start: async (_, callback) => { emit = callback; emit({ type: 'session', nativeSessionId: 'session' }) },
    send: vi.fn(async () => {}), interrupt: async () => {}, approve: async () => {}, dispose: async () => {}, observe
  }
  manager = new ThreadManager(db, async () => adapter, vi.fn())
  const id = manager.create({ workspaceId: 'ws', projectId: 'project', rootPath: '/repo', provider: 'codex' }).thread.id
  await manager.send(id, 'Fixture')
  emit({ type: 'turn-accepted', nativeTurnId: 'native', at: 1 })
  return { id, observe, emit, adapter, finish: () => finish(terminal) }
}

it('clears persisted observations on a fresh signal and rejects late results from the old check', async () => {
  const f = await fixture()
  f.observe.mockResolvedValueOnce(terminal)
  await manager.observe(f.id)
  const history = new ThreadHistory(db)
  expect(history.readThread(f.id)?.providerObservation).toEqual(terminal)
  f.emit({ type: 'native-signal', at: 2 })
  expect(history.readThread(f.id)?.providerObservation).toBeUndefined()
  const pending = expect(manager.observe(f.id)).rejects.toThrow('changed')
  f.emit({ type: 'native-signal', at: 3 })
  await pending
  f.observe.mockResolvedValueOnce({ ...terminal, state: 'running' })
  await manager.observe(f.id)
  f.finish()
  await Promise.resolve()
  expect(history.readThread(f.id)?.providerObservation?.state).toBe('running')
  expect(f.adapter.send).toHaveBeenCalledTimes(1)
})

it('releases a timed-out check and fences its result from a later observation', async () => {
  const f = await fixture()
  vi.useFakeTimers()
  const pending = expect(manager.observe(f.id)).rejects.toThrow('timed out')
  await vi.advanceTimersByTimeAsync(30000)
  await pending
  f.observe.mockResolvedValueOnce({ ...terminal, state: 'running' })
  await manager.observe(f.id)
  f.finish()
  await Promise.resolve()
  expect(f.observe).toHaveBeenCalledTimes(2)
  expect(manager.read(f.id).thread.providerObservation?.state).toBe('running')
  expect(f.adapter.send).toHaveBeenCalledTimes(1)
})

it('blocks a stale terminal observation after the local turn has already ended', async () => {
  const f = await fixture()
  const pending = expect(manager.observe(f.id)).rejects.toThrow('changed')
  f.emit({ type: 'completed', status: 'completed' })
  f.finish()
  await pending
  expect(manager.read(f.id).thread.providerObservation).toBeUndefined()
})

it('only checks the acknowledged interrupted turn, keeping the queue and all prior evidence intact', async () => {
  const f = await fixture()
  const snapshot = structuredClone(manager.read(f.id))
  const turn = snapshot.turns!.at(-1)!
  const tool = { type: 'tool', name: 'Bash', id: 'cmd', state: 'unknown', turnId: turn.id, interrupted: true, detail: 'inspect' } as const
  snapshot.thread.queue = [{ id: 'draft', text: 'pending message', createdAt: 1, state: 'unknown' }]
  snapshot.events.push(tool)
  const reference = recoveryReference(tool, snapshot.thread.generation)
  const before = structuredClone(snapshot)
  const reader = vi.fn().mockResolvedValue(terminal)
  const observations = new ThreadObservations()
  const host = { read: () => snapshot, isStopping: () => false,
    stateReader: { observe: reader }, save: vi.fn() } as unknown as ObserveHost
  const check = () => observations.observe(host, f.id, reference)
  await expect(Promise.all([check(), check()])).resolves.toEqual([terminal, terminal])
  expect(reader).toHaveBeenCalledTimes(1)
  expect(host.save).not.toHaveBeenCalled()
  expect(snapshot).toEqual(before)
  reader.mockResolvedValueOnce({ ...terminal, nativeTurnId: 'wrong' })
  await expect(check()).rejects.toThrow('changed')
  const pending = check()
  snapshot.events.push({ ...tool })
  await expect(pending).rejects.toThrow('changed')
  await expect(check()).resolves.toMatchObject({ state: 'unknown' })
  snapshot.events.pop()
  const previousAccount = check()
  snapshot.thread.accountId = 'replacement'
  await expect(previousAccount).rejects.toThrow('changed')
  turn.nativeId = undefined
  await expect(check()).resolves.toMatchObject({ state: 'unknown' })
  expect(reader).toHaveBeenCalledTimes(4)
  expect(f.adapter.send).toHaveBeenCalledTimes(1)
})
