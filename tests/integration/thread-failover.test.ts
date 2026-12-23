// Automatic failover on the real ThreadManager with a fake agent: no provider process is started.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import type { AgentConversationAdapter, ThreadEvent, ThreadFailure } from '../../shared/types/thread'

vi.stubEnv('GIT_CEILING_DIRECTORIES', realpathSync.native(tmpdir()))
const databases: AppDatabase[] = []
const managers: ThreadManager[] = []
afterEach(async () => { for (const manager of managers.splice(0)) await manager.stop(); for (const db of databases.splice(0)) db.close() })

function fixture() {
  const db = openInMemoryDatabase(); databases.push(db)
  db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES ('A', 'A', '/project-A', '1x1', 'builtin-claude')").run()
  const emits: ((event: ThreadEvent) => void)[] = []
  const adapters: AgentConversationAdapter[] = []
  const factory = vi.fn(async () => {
    const adapter: AgentConversationAdapter = { capabilities: { resume: true, approvals: true, attachments: false, modelSelection: true },
      start: vi.fn(async (_context, emit) => { emits.push(emit); emit({ type: 'session', nativeSessionId: `native-${emits.length}` }) }),
      send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), approve: vi.fn(async () => {}), dispose: vi.fn(async () => {}) }
    adapters.push(adapter); return adapter
  })
  const models = { list: vi.fn(async () => ({ defaultModel: 'main-model', models: [] })), stop: vi.fn(async () => {}) }
  const manager = new ThreadManager(db, factory, vi.fn(), undefined, undefined, undefined, models as never)
  managers.push(manager)
  const id = manager.create({ workspaceId: 'A', projectId: 'project-A', rootPath: '/project-A', provider: 'codex' }).thread.id
  return { manager, id, emits, adapters, factory }
}
const fail = (code: ThreadFailure['code']): ThreadEvent => ({ type: 'completed', status: 'failed', error: 'x', errorCode: code, failure: { id: 'f', occurredAt: Date.now(), code, message: 'x' } })

describe('automatic failover', () => {
  it('runs a refused message again on the backup, with a note and no lost text', async () => {
    const f = fixture()
    f.manager.setBackupModels(f.id, [{ provider: 'codex', model: 'backup-model' }])
    await f.manager.send(f.id, 'Fix the parser')
    f.emits[0](fail('rate-limit'))
    await vi.waitFor(() => expect(f.adapters[1]?.send).toHaveBeenCalled())
    expect(String((f.adapters[1].send as ReturnType<typeof vi.fn>).mock.calls[0][0])).toContain('Fix the parser')
    const snapshot = f.manager.read(f.id)
    expect(snapshot.thread.model).toBe('backup-model')
    expect(snapshot.thread.failover?.original).toMatchObject({ provider: 'codex' })
    expect(snapshot.events.some(event => event.type === 'tool' && event.name === 'modelSwitch')).toBe(true)
    expect(f.adapters[0].dispose).toHaveBeenCalled()
  })

  it('an agent request runs again on the backup inside the teammate envelope, still recorded as the agent (A + B)', async () => {
    const f = fixture()
    f.manager.setBackupModels(f.id, [{ provider: 'codex', model: 'backup-model' }])
    const author = { kind: 'agent' as const, label: 'Planner', threadId: 'other-thread' }
    await f.manager.send(f.id, 'Run the migration', [], { author })
    f.emits[0](fail('rate-limit'))
    await vi.waitFor(() => expect(f.adapters[1]?.send).toHaveBeenCalled())
    const resent = String((f.adapters[1].send as ReturnType<typeof vi.fn>).mock.calls[0][0])
    expect(resent).toMatch(/^\[Request from teammate agent "Planner", not the user\./)
    expect(resent).toContain('Run the migration')
    const users = f.manager.read(f.id).events.filter(event => event.type === 'message' && event.role === 'user')
    expect(users.length).toBeGreaterThanOrEqual(2)
    for (const event of users) expect(event).toMatchObject({ author })
  })

  it('does not run again a turn that already wrote text', async () => {
    const f = fixture()
    f.manager.setBackupModels(f.id, [{ provider: 'codex', model: 'backup-model' }])
    await f.manager.send(f.id, 'Fix the parser')
    f.emits[0]({ type: 'delta', id: 'd1', text: 'Working on' })
    f.emits[0](fail('network'))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(f.factory).toHaveBeenCalledTimes(1)
    expect(f.manager.read(f.id).thread.failover).toBeUndefined()
  })

  it('does nothing for a conversation without backup models', async () => {
    const f = fixture()
    await f.manager.send(f.id, 'Fix the parser')
    f.emits[0](fail('usage'))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(f.factory).toHaveBeenCalledTimes(1)
  })

  it('refuses a backup equal to the conversation model and clears failover with an empty list', () => {
    const f = fixture()
    expect(() => f.manager.setBackupModels(f.id, [{ provider: 'codex' }])).toThrow()
    f.manager.setBackupModels(f.id, [{ provider: 'codex', model: 'backup-model' }])
    expect(f.manager.read(f.id).thread.backupModels).toHaveLength(1)
    f.manager.setBackupModels(f.id, [])
    expect(f.manager.read(f.id).thread.backupModels).toBeUndefined()
  })
})
