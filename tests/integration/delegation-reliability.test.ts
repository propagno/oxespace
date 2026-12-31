import { afterEach, expect, test, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { DelegationService, type DelegationDependencies } from '../../electron/main/services/delegation.service'
import { DelegationAdmission } from '../../electron/main/services/delegation/delegation-admission'
import { DelegationRepository } from '../../electron/main/services/delegation/delegation.repository'
import { ExecutionRegistry } from '../../electron/main/services/execution-registry'
import type { DelegationTask } from '../../shared/types/delegation'

vi.mock('../../electron/main/services/project-identity', () => ({ projectIdentity: async (cwd: string) => cwd }))

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of cleanup.splice(0)) await close() })

function fixture() {
  const db = openInMemoryDatabase()
  const executions = new ExecutionRegistry({ db })
  const project = process.cwd()
  const workspaceId = 'workspace'
  executions.register({ paneId: 'parent', workspaceId, cwd: project })
  const origin = executions.forPane('parent')!
  const host = { stop: vi.fn(async () => {}), sendMessage: vi.fn(async () => {}), start: vi.fn() }
  const deps = { executions, changed: vi.fn(), threadHost: host, workspace: {}, git: {} } as unknown as DelegationDependencies
  const service = new DelegationService(db, deps)
  const repo = new DelegationRepository(db)
  db.prepare('INSERT INTO delegation_settings(project,enabled) VALUES(?,1)').run(project)
  cleanup.push(async () => { await service.stop(); db.close() })
  const save = (id: string, overrides: Partial<DelegationTask> = {}) => {
    const task: DelegationTask = {
      id, key: id, originExecutionId: origin.id, originPaneId: origin.paneId, workspaceId, project, cwd: project,
      branch: id, baseSha: 'a'.repeat(40), path: project, localChanges: '', surface: 'thread', destinationThreadId: id,
      state: 'accepted', objective: id, handoff: 'handoff', acceptance: 'tests', agentProfileId: 'codex',
      createdAt: 1, updatedAt: 1, ...overrides
    }
    repo.save(task)
    return task
  }
  return { db, service, origin, executions, save, repo, workspaceId, project, host }
}

test.each([false, true])('reserves before asynchronous replacement and releases on stop failure, global=%s', async global => {
  const f = fixture()
  for (let i = 0; i < 3; i++) f.save('local' + i)
  if (global) for (let i = 0; i < 8; i++) f.save('remote' + i, { project: 'external' + Math.floor(i / 4) })
  const previous = f.save('previous', { state: 'failed', lastReport: 'original' })
  const other = f.save('other', { state: 'interrupted', project: global ? 'other' : f.project })
  f.db.prepare('INSERT INTO delegation_settings(project,enabled) VALUES(?,1) ON CONFLICT DO NOTHING').run(other.project)
  let rejectStop!: (error: Error) => void
  f.host.stop.mockReturnValueOnce(new Promise<void>((_, reject) => { rejectStop = reject }))
  const first = f.service.control(f.workspaceId, previous.id, 'new-session')
  try {
    await vi.waitFor(() => expect(f.host.stop).toHaveBeenCalledTimes(1))
    await expect(f.service.control(f.workspaceId, other.id, 'new-session')).rejects.toThrow(/concurrency limit/)
    expect(f.service.get(other.id)).toMatchObject({ state: 'interrupted', destinationThreadId: other.id })
    expect(f.repo.activeCount(f.project)).toBe(4)
    expect(f.repo.activeCount()).toBe(global ? 12 : 4)
    if (global) {
      f.executions.register({ paneId: 'outside', workspaceId: 'remote-workspace', cwd: other.project })
      const outside = f.executions.forPane('outside')!
      expect(await f.service.capabilities(outside)).toMatchObject({ activeCount: 0, globalActiveCount: 12,
        globalLimit: 12, canDelegate: false, reason: 'GLOBAL_CONCURRENCY_LIMIT' })
    }
  } finally {
    rejectStop(Error('controlled failure'))
    await expect(first).rejects.toThrow('controlled failure')
  }
  expect(f.repo.activeCount()).toBe(global ? 11 : 3)
  expect(f.service.get(previous.id)).toMatchObject({ state: 'failed', lastReport: 'original', destinationThreadId: previous.id })
  expect((await f.service.capabilities(f.origin)).canDelegate).toBe(true)
  expect(f.host.start).not.toHaveBeenCalled()
})

test('a stale stop cannot replace the new native binding or consume a slot', async () => {
  const f = fixture()
  const session = { provider: 'codex' as const, nativeSessionId: 'old', observedAt: 1,
    generation: 1, canonicalRoot: f.project, resumable: true }
  const task = f.save('stale', { state: 'interrupted', nativeSession: session })
  f.host.stop.mockImplementationOnce(async () => {
    f.repo.save({ ...f.service.get(task.id), nativeSession: { ...session, generation: 2, nativeSessionId: 'new' } })
  })
  await expect(f.service.control(f.workspaceId, task.id, 'new-session')).rejects.toThrow('destination changed')
  expect(f.service.get(task.id).nativeSession?.nativeSessionId).toBe('new')
  expect(f.repo.activeCount()).toBe(0)
  expect(f.host.start).not.toHaveBeenCalled()
})

test('cancelling during replacement cannot resurrect the task', async () => {
  const f = fixture()
  const task = f.save('task', { state: 'failed' })
  let release!: () => void
  f.host.stop.mockReturnValueOnce(new Promise<void>(resolve => { release = resolve }))
  const replacing = f.service.control(f.workspaceId, task.id, 'new-session')
  try {
    await vi.waitFor(() => expect(f.host.stop).toHaveBeenCalled())
    await f.service.control(f.workspaceId, task.id, 'cancel')
    expect(f.repo.activeCount()).toBe(0)
  } finally {
    release()
    await expect(replacing).rejects.toThrow('cancelled')
  }
  expect(f.service.get(task.id).state).toBe('cancelled')
  expect(f.host.start).not.toHaveBeenCalled()
})

test('cancelled ancestors release all queue slots, transient failures still wait for approval', async () => {
  const f = fixture()
  const start = vi.fn()
  const admission = new DelegationAdmission(f.db, f.repo, vi.fn(), start, vi.fn(), async () => true)
  const parent = f.save('parent', { state: 'failed' })
  for (let i = 0; i < 12; i++) {
    const id = 'wait' + i
    f.save(id, { state: 'preparing', dependsOn: [i === 11 ? 'wait0' : parent.id],
      admission: { version: 1, revision: 1, phase: 'waiting', reason: 'dependency', pendingCount: 1 } })
    admission.wait(id)
  }
  await Promise.resolve()
  expect(f.repo.waitingCount()).toBe(12)
  await f.service.control(f.workspaceId, parent.id, 'cancel')
  admission.changed()
  await Promise.resolve()
  expect(f.repo.waitingCount()).toBe(0)
  expect(start).not.toHaveBeenCalled()
  expect(f.service.get('wait11').admission).toMatchObject({ phase: 'held', reason: 'unavailable' })
  expect(() => f.repo.prerequisite('wait11', f.origin.id, f.workspaceId, f.project)).toThrow('dependency unavailable')
  admission.stop()
})

test('failed Chat sends surface without false confirmation or a duplicate on explicit retry', async () => {
  const f = fixture()
  const task = f.save('chat')
  const events = () => f.db.prepare('SELECT kind, text FROM delegation_events WHERE task_id=? ORDER BY cursor').all(task.id)
  f.host.sendMessage.mockRejectedValueOnce(Error('private provider details'))
  const send = () => f.service.sendUserMessage(f.workspaceId, task.id, ' Retry me ')
  await expect(send()).rejects.toThrow('delivery was not confirmed')
  expect(events()).toEqual([{ kind: 'message-delivery-failed', text: expect.not.stringContaining('private') }])
  expect(f.service.get(task.id).lastMessage).toBeUndefined()
  await send()
  expect(f.host.sendMessage).toHaveBeenCalledTimes(2)
  expect(events()).toEqual([
    expect.objectContaining({ kind: 'message-delivery-failed' }),
    { kind: 'origin-message', text: 'Retry me' },
    expect.objectContaining({ kind: 'message-submitted' })
  ])
  expect(f.service.get(task.id).lastMessage).toBe('Retry me')
})

test('a late Chat acknowledgement never posts the message to a replacement destination', async () => {
  const f = fixture()
  const task = f.save('chat')
  f.host.sendMessage.mockImplementationOnce(async () => {
    f.repo.save({ ...task, destinationThreadId: 'replacement' })
  })
  await expect(f.service.sendUserMessage(f.workspaceId, task.id, 'Old thread only')).rejects.toThrow('destination changed')
  expect(f.service.get(task.id)).toMatchObject({ destinationThreadId: 'replacement' })
  expect(f.service.get(task.id).lastMessage).toBeUndefined()
  expect(f.db.prepare('SELECT kind FROM delegation_events WHERE task_id=?').all(task.id)).toEqual([{ kind: 'message-delivery-unknown' }])
})

test('paginates after scope filtering and respects both saved and explicit cursors', async () => {
  const f = fixture()
  f.save('other', { project: 'other-project' })
  f.save('visible')
  const write = f.db.prepare("INSERT INTO delegation_events(task_id,kind,text,created_at) VALUES(?,'agent-message',?,1)")
  f.db.transaction(() => {
    for (let i = 1; i <= 102; i++) {
      write.run('other', 'private')
      write.run('visible', String(i))
    }
  })()
  vi.spyOn(f.service.coordinator, 'cursor').mockReturnValue(4)
  const first = await f.service.inbox(f.origin)
  expect(first).toHaveLength(50)
  const second = await f.service.inbox(f.origin, first[49].cursor)
  expect(second).toHaveLength(50)
  expect([...first, ...second].map(event => event.text)).toEqual(Array.from({ length: 100 }, (_, i) => String(i + 3)))
  expect(await f.service.inbox(f.origin, second[49].cursor)).toHaveLength(0)
  expect((await f.service.inbox(f.origin, 0))[0].text).toBe('1')
})
