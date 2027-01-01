// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { DELEGATION_TOOLS } from '../../electron/main/mcp-internal/delegation-tools'
import type { ToolContext } from '../../electron/main/mcp-internal/tool-registry'
import { ExecutionRegistry, type AgentExecution } from '../../electron/main/services/execution-registry'
import { WorkspaceService } from '../../electron/main/services/workspace.service'
import { DelegationService } from '../../electron/main/services/delegation.service'
import type { DelegationEvent, DelegationTask } from '../../shared/types/delegation'

// Receipt projection must not read the developer's checkout for the optional diff summary.
vi.mock('../../electron/main/utils/safe-git', async importOriginal => ({
  ...await importOriginal<typeof import('../../electron/main/utils/safe-git')>(),
  execGit: vi.fn(async () => ({ stdout: '', stderr: '' }))
}))
vi.mock('../../electron/main/services/project-identity', () => ({ projectIdentity: async () => 'fixture' }))

it('relays A→B→C→D→A explicitly with four unique deliveries and acknowledgements', async () => {
  const db = openInMemoryDatabase()
  const executions = new ExecutionRegistry()
  const launch = vi.fn()
  const service = new DelegationService(db, { workspace: new WorkspaceService(db), executions,
    git: {} as never, launch, changed: vi.fn(), stop: vi.fn(), validateAgent: vi.fn() })
  const workspaceId = 'fixture'
  const cwd = process.cwd()
  const actor = (id: string) => {
    const owner = { kind: 'thread' as const, id }
    executions.register({ owner, workspaceId, cwd })
    return executions.forOwner(owner)!
  }
  const origin = actor('origin')
  const keys = ['A', 'B', 'C', 'D']
  const workers = keys.map(actor)
  const call = async <T>(who: AgentExecution, name: string, args = {}): Promise<T> => {
    const tool = DELEGATION_TOOLS.find(entry => entry.descriptor.name === 'oxespace_delegation_' + name)!
    const ctx = { delegation: service, executions, executionId: who.id, executionToken: who.token, workspaceId } as ToolContext
    const result = await tool.handler(args, ctx)
    return JSON.parse((result.content[0] as { text: string }).text)
  }
  type Delivery = { ok: true; cursor: number; duplicate: boolean; consumed: boolean }
  const send = (who: AgentExecution, taskId: string, text: string, eventId?: string) =>
    call<Delivery>(who, 'message', { taskId, text, eventId })
  const inbox = (who: AgentExecution) => call<DelegationEvent[]>(who, 'inbox')
  const ack = (who: AgentExecution, { taskId, cursor }: DelegationEvent) => call(who, 'acknowledge', { taskId, cursor })
  try {
    for (const [i, id] of keys.entries()) {
      const task: DelegationTask = { id, key: id, workspaceId, originWorkspaceId: workspaceId, originExecutionId: origin.id,
        originPaneId: origin.paneId, project: 'fixture', destinationExecutionId: workers[i].id, destinationThreadId: id,
        state: 'accepted', mode: 'analysis', surface: 'thread', agentProfileId: 'codex', objective: id, handoff: id, acceptance: id,
        cwd, path: cwd, branch: id, baseSha: 'fixture', localChanges: '', createdAt: 1, updatedAt: 1 }
      db.prepare('INSERT INTO delegations(id, origin_execution, request_key, workspace_id, payload) VALUES (?,?,?,?,?)')
        .run(id, origin.id, id, workspaceId, JSON.stringify(task))
      service.coordinator.initialize(task)
      await service.coordinator.bind(task, 'requester', origin)
      await service.coordinator.bind(task, 'executor', workers[i])
    }
    for (const [i, id] of keys.entries()) {
      await expect(send(workers[i], keys[(i + 1) % 4], 'foreign')).rejects.toThrow(/scope/)
      await send(workers[i], id, 'proposal-' + id, 'start-' + id)
    }
    const initial = await inbox(origin)
    expect(initial).toHaveLength(4)
    for (const [i, source] of initial.entries()) {
      const index = (i + 1) % 4
      const target = keys[index]
      const recipient = workers[index]
      const relay = () => send(origin, target, source.text, 'relay-' + source.cursor)
      const deliveries = await Promise.all([relay(), relay()])
      expect(deliveries.map(d => d.duplicate).sort()).toEqual([false, true])
      expect(deliveries[0].cursor).toBe(deliveries[1].cursor)
      expect(deliveries[0].consumed).toBe(false)
      await expect(send(origin, target, 'changed', 'relay-' + source.cursor)).rejects.toThrow(/eventId/)
      await ack(origin, source)
      const seen = await inbox(recipient)
      expect(seen.every(e => e.taskId === target)).toBe(true)
      const messages = seen.filter(e => e.kind === 'origin-message')
      expect(messages).toHaveLength(1)
      expect(messages[0]).toMatchObject({ cursor: deliveries[0].cursor, text: 'proposal-' + keys[i] })
      const receipt = async () => (await service.readDetails(workspaceId, target)).events.find(event => event.cursor === deliveries[0].cursor)
      expect((await receipt())?.consumed).toBe(false)
      expect((await relay()).consumed).toBe(false)
      await ack(recipient, messages[0])
      await ack(recipient, messages[0])
      expect((await relay()).consumed).toBe(true)
      expect((await receipt())?.consumed).toBe(true)
      expect(await inbox(recipient)).toEqual([])
      const reply = () => send(recipient, target, 'ack-' + source.cursor, 'ack-' + source.cursor)
      await Promise.all([reply(), reply()])
    }
    const replies = (await inbox(origin)).filter(e => e.kind === 'agent-message')
    expect(replies.map(e => e.text)).toEqual(initial.map(e => 'ack-' + e.cursor))
    for (const reply of replies) await ack(origin, reply)
    expect(await inbox(origin)).toEqual([])
    expect(await inbox(actor('foreign'))).toEqual([])
    await expect(call(workers[1], 'result', { taskId: 'A' })).rejects.toThrow(/scope/)
    await expect(send(origin, 'A', 'invalid', '*')).rejects.toThrow(/eventId/)
    expect(await send(origin, 'A', 'legacy')).toEqual({ ok: true })
    service.coordinator.authorization.revoke(service.coordinator.participant(service.get('A'), 'executor'))
    await expect(send(workers[0], 'A', 'proposal-A', 'start-A')).rejects.toThrow(/DENIED/)
    expect(launch).not.toHaveBeenCalled()
    expect(db.prepare('SELECT COUNT(*) AS n FROM delegation_events').get()).toEqual({ n: 13 })
  } finally { await service.stop(); db.close() }
})
