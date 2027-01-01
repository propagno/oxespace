// @vitest-environment node
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import { factoryPlan, factoryFixtures } from '../fixtures/factory'
import { FactoryAttempts } from '../../electron/main/services/factory/attempts'
import { FactoryService } from '../../electron/main/services/factory/service'
import { validatePlan } from '../../electron/main/services/factory/policy'
import { evaluateGate, observeMerge } from '../../electron/main/services/factory/evidence'
import type { FactoryReceipt, FactoryEvidence } from '../../shared/types/factory'

const origin = { workspaceId: 'ws', root: 'root', owner: 'thread:1', user: false }
const proposal = { action: 'propose', requestId: 'r1', workspaceId: 'ws', plan: factoryPlan }
test('role revisions are scoped to the selected project and run, even with identical role ids', () => {
  const db = new Database(':memory:')
  try {
    db.exec(readFileSync('electron/main/db/migrations/124_factory.sql', 'utf8'))
    const changed = vi.fn()
    const service = new FactoryService(db, () => true, changed)
    const propose = (requestId: string) => service.call(origin, 'command', { ...proposal, requestId }) as FactoryReceipt
    const first = propose('first')
    const second = propose('second')
    const key = { workspaceId: origin.workspaceId, runId: first.runId }
    const edit = (requestId: string, responsibility: string) => ({
      ...key, action: 'revise', requestId, expectedRevision: first.revision, planRevision: first.planRevision,
      plan: { ...factoryPlan, roles: factoryPlan.roles.map(role => role.id === 'author' ? { ...role, responsibility } : role) }
    })
    const winner = service.call(origin, 'command', edit('one', 'review orders')) as FactoryReceipt
    const stale = edit('two', 'obsolete')
    expect(() => service.call(origin, 'command', stale)).toThrow('STALE_REVISION')
    expect(() => service.call(origin, 'command', { ...stale, expectedRevision: winner.revision })).toThrow('STALE_REVISION')
    expect(() => service.call({ ...origin, workspaceId: 'other' }, 'command', { ...stale, workspaceId: 'other' })).toThrow('RUN_NOT_FOUND')
    expect(service.call(origin, 'get', key)).toMatchObject({
      revision: 2, planRevision: 2, roles: expect.arrayContaining([expect.objectContaining({ id: 'author', responsibility: 'review orders' })])
    })
    expect(service.call(origin, 'get', { ...key, runId: second.runId })).toMatchObject({
      revision: 1, planRevision: 1, roles: factoryPlan.roles
    })
    expect(changed).toHaveBeenCalledTimes(3)
  } finally { db.close() }
})

test('SQLite replay across service restart, scope, decision and stale revisions', async () => {
  const db = new Database(':memory:')
  try {
    db.exec(readFileSync('electron/main/db/migrations/124_factory.sql', 'utf8'))
    const changed = vi.fn()
    const create = () => new FactoryService(db, () => true, changed)
    const service = create()
    const [a, b] = await Promise.all([1, 2].map(() => Promise.resolve().then(() => service.call(origin, 'command', proposal) as FactoryReceipt)))
    expect(a).toEqual(b)
    expect(create().call(origin, 'command', proposal)).toEqual(a)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(() => service.call(origin, 'command', { ...proposal, actor: 'user' })).toThrow('REQUEST_CONFLICT')
    const key = { workspaceId: 'ws', runId: a.runId }
    expect(() => service.call({ ...origin, root: 'other' }, 'get', key)).toThrow('RUN_NOT_FOUND')
    const request = { ...key, action: 'request_approval', requestId: 'r2', expectedRevision: 1, planRevision: 1 }
    service.call(origin, 'command', request)
    expect(() => service.call(origin, 'command', { ...request, requestId: 'stale' })).toThrow('STALE_REVISION')
    const approve = { ...request, action: 'approve', requestId: 'r3', expectedRevision: 2 }
    expect(() => service.call(origin, 'command', approve)).toThrow('ACTION_DENIED')
    service.call({ ...origin, user: true }, 'command', approve)
    expect(service.call(origin, 'get', key)).toMatchObject({ state: 'paused', queue: { reasonCode: 'EXECUTION_DISABLED' } })
    service.call(origin, 'command', { ...request, action: 'revise', plan: factoryPlan, requestId: 'r4', expectedRevision: 3 })
    expect(service.call(origin, 'get', key)).toMatchObject({ state: 'proposed', planRevision: 2 })
    expect(service.call(origin, 'events', { ...key, cursor: 'bad' })).toEqual({ items: [], resyncRequired: true })
    expect(service.call(origin, 'events', key)).toMatchObject({ items: [1, 2, 3, 4].map(revision => ({ revision })) })
    expect(db.prepare('SELECT COUNT(*) AS n FROM factory_plans').get()).toEqual({ n: 2 })
  } finally { db.close() }
})

test('lost response binds the original delegation on restart without another spawn', async () => {
  const db = new Database(':memory:')
  try {
    db.exec(readFileSync('electron/main/db/migrations/124_factory.sql', 'utf8'))
    const run = structuredClone(factoryFixtures.proposed)
    run.state = 'running'
    run.nodes[0].state = 'passed'
    run.nodes[1].state = 'ready'
    db.prepare('INSERT INTO factory_runs VALUES(?,?,?,?,?,?)').run(run.runId, 'test', 'root', 'owner', JSON.stringify(run), run.lastEventAt)
    db.prepare('INSERT INTO factory_plans VALUES(?,?,?)').run(run.runId, 1, JSON.stringify(factoryPlan))
    let accepted = ''
    const create = vi.fn(async ({ key }: { key: string }) => {
      accepted = key
      throw Error('LOST_RESPONSE')
    })
    const port = {
      authorized: () => true, create,
      find: async (key: string) => key === accepted ? { key, id: 'original', baseSha: run.baseSha, agentProfileId: 'author' } : undefined
    }
    const dispatch = () => new FactoryAttempts(db, port).dispatch(run.runId, 'write', run.revision)
    await expect(dispatch()).rejects.toThrow('LOST_RESPONSE')
    await expect(dispatch()).resolves.toMatchObject({ state: 'bound', task: 'original' })
    await expect(dispatch()).resolves.toMatchObject({ task: 'original' })
    port.authorized = () => false
    await expect(dispatch()).rejects.toThrow('AUTHORITY_REQUIRED')
    expect(create).toHaveBeenCalledTimes(1)
  } finally { db.close() }
})

test('DAG, scope and incompatible profiles', () => {
  const plan = structuredClone(factoryPlan)
  expect(() => validatePlan(plan, () => false)).toThrow('PROFILE_UNAVAILABLE')
  expect(() => validatePlan({ ...plan, actor: 'person' }, () => true)).toThrow('INVALID_PLAN')
  plan.nodes[0].dependsOn.push('merge')
  expect(() => validatePlan(plan, () => true)).toThrow('CYCLE')
  plan.nodes[0].dependsOn = []
  plan.nodes[0].codeDependencies = ['merge']
  expect(() => validatePlan(plan, () => true)).toThrow('INVALID_EDGE')
})

test('only evidence from the bound attempt on this exact candidate counts', () => {
  const run = structuredClone(factoryFixtures.ciPending)
  const gate = run.gates[0]
  const proofs: FactoryEvidence[] = gate.requirementIds.map(id => {
    const n = run.nodes.find(node => node.id === id)!
    n.candidateSha = run.candidateSha
    n.taskId = n.jobId = n.threadId = id
    return { id, runId: run.runId, nodeId: id, attempt: 1, planRevision: 1, candidateSha: run.candidateSha!,
      source: n.kind === 'check' ? 'job' : 'review', sourceId: id, reviewerId: id, result: 'passed',
      observedAt: run.lastEventAt, summary: id }
  })
  expect(evaluateGate(run, gate, proofs).approved).toBe(4)
  proofs[0].result = 'failed'
  expect(evaluateGate(run, gate, proofs)).toMatchObject({ approved: 3, state: 'failed' })
  proofs[0].attempt++
  expect(evaluateGate(run, gate, proofs).state).toBe('pending')
  run.candidateSha = 'f'.repeat(40)
  expect(evaluateGate(run, gate, proofs).approved).toBe(0)
})

test('queue and open PR cannot prove a merge, fork and stale heads fail closed', () => {
  const target = { repo: 'a/b', base: 'main', head: 'feature', sha: 'a'.repeat(40), prId: '42' }
  const remote = { ...target, headRepo: 'a/b', state: 'OPEN', checks: 'passed', review: 'approved', queued: true } as const
  expect(observeMerge(target, remote).merge).toBe('pending')
  const merged = { ...remote, state: 'MERGED', mergeSha: 'b'.repeat(40) } as const
  expect(observeMerge(target, merged).mergeSha).toBe(merged.mergeSha)
  expect(observeMerge(target, { ...merged, headRepo: 'fork/b' }).merge).toBe('unknown')
  expect(observeMerge(target, { ...merged, sha: 'c'.repeat(40) }).merge).toBe('unknown')
  expect(observeMerge(target).merge).toBe('unknown')
})
