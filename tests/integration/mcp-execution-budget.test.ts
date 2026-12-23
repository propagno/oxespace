import { afterEach, describe, expect, it } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { executionSignal, ExecutionRegistry } from '../../electron/main/services/execution-registry'
import { ExecutionBudget } from '../../electron/main/services/execution-budget'
import { PaneBusService } from '../../electron/main/services/agent-state/pane-bus.service'

const databases: ReturnType<typeof openInMemoryDatabase>[] = []
afterEach(() => { for (const db of databases.splice(0)) db.close() })

function setup() {
  const db = openInMemoryDatabase()
  databases.push(db)
  const registry = new ExecutionRegistry({ db, limits: { depth: 2, concurrent: 2, calls: 3, inputBytes: 100 } })
  const register = (id: string, kind: 'pane' | 'thread' = 'pane') => {
    registry.register({ owner: { kind, id }, workspaceId: 'project', cwd: '/project' })
    return registry.forOwner({ kind, id })!
  }
  const root = register('source')
  return { db, registry, register, root, budget: registry.budget! }
}

describe('shared MCP root admission', () => {
  it('reserves before launch, charges across routes and releases just the ended slot', () => {
    const { db, registry, budget, register, root } = setup()
    const pane = budget.reserve(root, 'launch', 'workspace-write')
    budget.bind(pane, { kind: 'pane', id: 'helper' })
    const helper = register('helper')
    expect(helper).toMatchObject({ depth: 1, rootExecutionId: root.id, parentExecutionId: root.id, access: 'workspace-write' })
    const delegated = budget.reserve(helper, 'delegation:1')
    budget.bindDelegation('1', { kind: 'thread', id: 'worker' })
    const worker = register('worker', 'thread')
    expect(worker).toMatchObject({ depth: 2, parentExecutionId: helper.id, rootExecutionId: root.id, access: 'workspace-write' })
    expect(() => budget.reserve(worker)).toThrow('depth')
    expect(() => budget.reserve(root)).toThrow('concurrency')
    const reopened = new ExecutionBudget(db, { concurrent: 2 })
    expect(() => reopened.reserve(root)).toThrow('concurrency')
    registry.admitToolCall(root, 'lookup', 10)
    registry.admitToolCall(helper, 'lookup', 10)
    registry.admitToolCall(worker, 'lookup', 10)
    expect(() => registry.admitToolCall(root, 'lookup', 10)).toThrow('budget exhausted')
    registry.endOwner(worker.owner)
    expect(() => registry.admitToolCall(worker, 'lookup', 1)).toThrow('ended')
    const slot = budget.reserve(root)
    budget.release(slot)
    expect(() => budget.reserve(root)).not.toThrow()
    expect(delegated).toBe('delegation:1')
  })

  it('revokes a branch including earlier generations, keeping unrelated siblings alive', () => {
    const { registry, register, root, budget } = setup()
    const branch = budget.reserve(root)
    budget.bind(branch, { kind: 'pane', id: 'child' })
    const child = register('child')
    const leaf = budget.reserve(child, 'delegation:leaf')
    budget.bind(leaf, { kind: 'thread', id: 'leaf' })
    const descendant = register('leaf', 'thread')
    const replaced = register('child')
    registry.revokeBranch(branch)
    expect(executionSignal(descendant.owner)?.aborted).toBe(true)
    expect(executionSignal(replaced.owner)?.aborted).toBe(true)
    expect(registry.isLive(root.id)).toBe(true)
    expect(() => register('leaf', 'thread')).toThrow('revoked')
    expect(() => budget.retryDelegation('leaf', true)).toThrow('revoked')
    expect(budget.attach(replaced, true)).toBe(false)
    expect(() => budget.reserve(root)).not.toThrow()
  })

  it('holds a retry slot before provisioning and releases it when the provider fails to start', () => {
    const { registry, register, root, budget } = setup()
    const reservation = budget.reserve(root, 'delegation:retry')
    budget.bindDelegation('retry', { kind: 'pane', id: 'helper' })
    const helper = register('helper')
    registry.endOwner(helper.owner)
    budget.reserve(root)
    budget.retryDelegation('retry')
    expect(() => budget.reserve(root)).toThrow('concurrency')
    budget.release(reservation)
    expect(() => budget.reserve(root)).not.toThrow()
  })

  it('detects loops, resets windows on time and admits independent progress', async () => {
    const { db, root } = setup()
    let now = 1
    const budget = new ExecutionBudget(db, { inputBytes: 10, windowMs: 100, expansions: 1 }, () => now)
    expect(() => budget.admit(root, 11)).toThrow('budget exhausted')
    budget.admit(root, 10)
    budget.release(budget.reserve(root))
    expect(() => budget.reserve(root)).toThrow('budget exhausted')
    for (let i = 0; i < 3; i++) budget.checkBurst(root.id, 'pane', 'digest', 1)
    expect(() => budget.checkBurst(root.id, 'pane', 'digest', 1)).toThrow('without progress')
    budget.checkBurst(root.id, 'pane', 'digest', 2)
    now = 102
    budget.admit(root, 10)
    budget.checkBurst(root.id, 'pane', 'digest', 1)
    expect(() => budget.reserve(root)).not.toThrow()
    await budget.waiting('a', 'b', async () => {
      await budget.waiting('b', 'c', async () => {
        await expect(budget.waiting('c', 'a', async () => true)).rejects.toThrow('Circular')
      })
    })
    await expect(budget.waiting('b', 'a', async () => true)).resolves.toBe(true)
  })

  it('cancels a blocked bus wait without cancelling the target', async () => {
    const { db, root, registry } = setup()
    const signal = new AbortController()
    const bus = new PaneBusService(db)
    const pending = bus.waitForReply({ toPaneId: 'source', timeoutMs: 60_000 }, signal.signal)
    signal.abort(new Error('stop waiting'))
    await expect(pending).rejects.toThrow('stop waiting')
    expect(registry.isLive(root.id)).toBe(true)
  })
})
