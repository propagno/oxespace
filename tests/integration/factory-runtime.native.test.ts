// @vitest-environment node
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import { factoryPlan } from '../fixtures/factory'
import { FactoryService } from '../../electron/main/services/factory/service'
import type { FactoryHost, Target } from '../../electron/main/services/factory/runtime'
import type { FactorySnapshot, FactoryReceipt } from '../../shared/types/factory'
import { githubDelivery } from '../../electron/main/services/factory/github'

const target: Target = { repo: 'demo/orders', base: 'main', head: 'factory/test', sha: 'c'.repeat(40), baseSha: factoryPlan.baseSha }
function setup() {
  const db = new Database(':memory:')
  for (const file of ['124_factory', '125_factory_runtime']) db.exec(readFileSync('electron/main/db/migrations/' + file + '.sql', 'utf8'))
  const service = new FactoryService(db, () => true, () => {})
  service.enable()
  let author = 0
  let published = false
  let opened = false
  let merged = false
  const host: FactoryHost = {
    identity: 'test', live: () => true, capacity: async () => true, base: async () => {},
    create: vi.fn(async input => ({ id: input.key, key: input.key, agentProfileId: input.agentProfileId, baseSha: input.branchIntent!.baseRef! })),
    find: async () => undefined,
    read: async (run, n) => {
      if (n.kind === 'implement') author++
      return { state: 'passed', threadId: n.id + n.attempt, sha: author === 1 ? 'b'.repeat(40) : target.sha }
    },
    cancel: vi.fn(async () => {}),
    integrate: async run => run.nodes.find(n => n.kind === 'implement')!.candidateSha!,
    check: async () => author > 1,
    target: async () => target,
    deliver: vi.fn(async effect => {
      if (effect === 'push') published = true
      if (effect === 'create_pr') opened = true
      if (effect === 'observe' && opened) merged = true
      return { push: published ? 'pushed' : 'pending', checks: opened ? 'passed' : 'pending', review: 'approved',
        queued: false, merge: merged ? 'merged' : 'pending', mergeSha: merged ? 'd'.repeat(40) : undefined,
        pr: opened ? { id: 'pr', number: 1, url: 'https://github.com/demo/orders/pull/1', state: merged ? 'merged' : 'open' } : undefined }
    })
  }
  const scope = { workspaceId: 'w', root: 'root', user: false, owner: 'thread:coordinator', host }
  const receipt = service.call(scope, 'command', { action: 'propose', workspaceId: 'w', requestId: 'proposal', plan: factoryPlan }) as FactoryReceipt
  const key = { workspaceId: 'w', runId: receipt.runId }
  const read = () => service.call(scope, 'get', key) as FactorySnapshot
  let index = 0
  function command(action: string, extra = {}, confirmed?: Target) {
    const { planRevision, revision } = read()
    return service.call({ ...scope, user: action === 'approve', confirmed }, 'command',
      { action, ...key, planRevision, expectedRevision: revision, requestId: 'op' + ++index, ...extra })
  }
  const wait = (condition: (run: FactorySnapshot) => boolean) =>
    vi.waitFor(() => expect(condition(read()), JSON.stringify(read().queue)).toBe(true), { timeout: 3000, interval: 15 })
  const close = async () => { await service.stop(); db.close() }
  return { service, db, host, read, command, wait, close }
}

test.each([true, false])('distinguishes an expired origin during a read from denied access, live=%s', async live => {
  const { command, read, wait, close, host } = setup()
  try {
    host.read = async () => {
      host.live = () => live
      throw Error('COORDINATION_ACCESS_DENIED')
    }
    command('request_approval')
    command('approve')
    command('start')
    await wait(r => r.state === 'interrupted')
    expect(read().queue.reasonCode).toBe(live ? 'COORDINATION_ACCESS_DENIED' : 'AUTHORITY_REQUIRED')
    expect(host.create).toHaveBeenCalledTimes(1)
  } finally { await close() }
})

test('a checkout awaiting authorization keeps its check available without spending a job attempt', async () => {
  const { command, read, wait, close, host } = setup()
  try {
    const check = vi.fn<FactoryHost['check']>()
      .mockRejectedValueOnce(Error('JOB_SCOPE_REQUIRED'))
      .mockResolvedValueOnce(true)
    host.check = check
    command('request_approval')
    command('approve')
    command('start')
    await wait(r => r.queue.reasonCode === 'JOB_SCOPE_REQUIRED')
    const paused = read()
    expect(paused.state).toBe('paused')
    const node = paused.nodes.find(n => n.kind === 'check')!
    expect(node).toMatchObject({ state: 'ready', attempt: 0 })
    expect(node.jobId).toBeUndefined()
    expect(node.startedAt).toBeUndefined()
    expect(paused.evidence?.some(p => p.nodeId === node.id)).toBeFalsy()
    command('resume')
    await wait(r => r.state === 'awaiting_merge')
    expect(check).toHaveBeenCalledTimes(2)
    expect(read().nodes.find(n => n.id === node.id)).toMatchObject({ state: 'passed', attempt: 1 })
    expect(read().gates[0]).toMatchObject({ approved: 4, candidateSha: paused.candidateSha })
  } finally { await close() }
})

test('closed panel lifecycle, failed proof, correction, exact delivery decisions and external merge', async () => {
  const { command, read, wait, close, host } = setup()
  try {
    expect(() => command('start')).toThrow('ACTION_DENIED')
    command('request_approval')
    command('approve')
    expect(host.create).not.toHaveBeenCalled()
    command('start')
    await wait(r => r.state === 'blocked')
    expect(read().gates[0]).toMatchObject({ approved: 3, required: 4, state: 'failed' })
    expect(() => command('push', {}, target)).toThrow('ACTION_DENIED')
    const proof = read().evidence!.find(p => p.result === 'failed')!
    const input = { nodeId: proof.nodeId, evidenceId: proof.id, candidateSha: proof.candidateSha }
    expect(() => command('request_correction', { ...input, candidateSha: target.sha })).toThrow('INVALID_EVIDENCE')
    command('request_correction', input)
    await wait(r => r.state === 'awaiting_merge')
    expect(read().gates[0]).toMatchObject({ candidateSha: target.sha, approved: 4 })
    expect(read().evidence!.every(p => p.attempt === 2 && p.candidateSha === target.sha)).toBe(true)
    expect(() => command('push')).toThrow('CONFIRMATION_REQUIRED')
    expect(() => command('push', {}, { ...target, sha: proof.candidateSha })).toThrow('CONFIRMATION_REQUIRED')
    command('push', {}, target)
    await wait(r => r.delivery?.push === 'pushed')
    command('create_pr', {}, target)
    await wait(r => !!r.delivery?.pr)
    expect(read().state).toBe('awaiting_merge')
    command('request_merge', {}, target)
    await wait(r => r.state === 'awaiting_merge' && r.queue.reasonCode !== 'DELIVERY_IN_PROGRESS')
    command('reconcile')
    await wait(r => r.delivery?.merge === 'merged')
    expect(read()).toMatchObject({ state: 'merged', candidateSha: target.sha, delivery: { mergeSha: 'd'.repeat(40) } })
  } finally { await close() }
}, 15000)

test('a lost PR response is reconciled only by observation after reconnect', async () => {
  const { command, read, wait, close, host } = setup()
  try {
    host.check = async () => true
    const deliver = host.deliver
    let online = true
    host.deliver = vi.fn(async (effect, run, candidate) => {
      if (!online) throw Error('OFFLINE')
      const result = await deliver(effect, run, candidate)
      if (effect === 'create_pr') {
        online = false
        throw Error('CONNECTION_RESET')
      }
      return result
    })
    command('request_approval')
    command('approve')
    command('start')
    await wait(run => run.state === 'awaiting_merge')
    const candidate = { ...target, sha: read().candidateSha! }
    command('push', {}, candidate)
    await wait(run => run.delivery?.push === 'pushed')
    command('create_pr', {}, candidate)
    await wait(run => run.queue.reasonCode === 'REMOTE_UNKNOWN')
    expect(read().delivery).toMatchObject({ merge: 'unknown', checks: 'unknown' })
    expect(read().allowedActions.some(a => a.action === 'create_pr' || a.action === 'request_merge')).toBe(false)
    command('reconcile')
    await wait(run => run.queue.reasonCode === 'REMOTE_UNKNOWN')
    online = true
    command('reconcile')
    await wait(run => run.state === 'merged')
    expect(read().delivery?.pr?.number).toBe(1)
    const calls = vi.mocked(host.deliver).mock.calls.map(([effect]) => effect)
    expect(calls.filter(effect => effect !== 'observe')).toEqual(['push', 'create_pr'])
  } finally { await close() }
}, 15000)

test('capacity, pause and cancellation prevent new work', async () => {
  const { command, read, wait, close, host } = setup()
  try {
    host.capacity = async () => false
    command('request_approval')
    command('approve')
    command('start')
    await wait(r => r.queue.reasonCode === 'CONCURRENCY_LIMIT')
    command('pause')
    expect(read().state).toBe('paused')
    host.capacity = async () => true
    command('cancel')
    expect(read().state).toBe('cancelled')
    expect(host.create).not.toHaveBeenCalled()
  } finally { await close() }
})

test('a head moved after confirmation invalidates every local proof and prevents publication', async () => {
  const { command, read, wait, close, host } = setup()
  try {
    host.check = async () => true
    host.deliver = async () => { throw Error('HEAD_CHANGED') }
    command('request_approval')
    command('approve')
    command('start')
    await wait(run => run.state === 'awaiting_merge')
    expect(read().gates[0].approved).toBe(4)
    command('push', {}, { ...target, sha: read().candidateSha! })
    await wait(run => run.state === 'blocked')
    expect(read().gates[0]).toMatchObject({ state: 'stale', approved: 0, reasons: ['HEAD_CHANGED'] })
    expect(read().allowedActions.map(a => a.action)).toEqual(['cancel'])
  } finally { await close() }
})

test('only the person may save a scoped template and a new proposal must rebind the role', async () => {
  const { service, read, close } = setup()
  try {
    const user = { workspaceId: 'w', root: 'root', user: true, owner: 'renderer' }
    const input = { workspaceId: 'w', name: 'orders', runId: read().runId, planRevision: 1, expectedRevision: 1 }
    expect(() => service.call({ ...user, user: false }, 'save_template', input)).toThrow('STALE_OR_DENIED')
    service.call(user, 'save_template', input)
    const lookup = { workspaceId: 'w', name: 'orders' }
    expect(service.call(user, 'template', lookup)).toEqual({ plan: factoryPlan })
    expect(() => service.call({ ...user, root: 'other' }, 'template', lookup)).toThrow('TEMPLATE_NOT_FOUND')
  } finally { await close() }
})

test('a paused run ignores a late worker response and reuses the bound task', async () => {
  const { command, read, wait, close, host } = setup()
  try {
    let finish: () => void = () => {}
    let waiting = false
    const initial = host.read
    host.read = async (run, node) => {
      waiting = true
      await new Promise<void>(resolve => { finish = resolve })
      return initial(run, node)
    }
    command('request_approval')
    command('approve')
    command('start')
    await wait(() => waiting)
    command('pause')
    const paused = read()
    host.read = initial
    finish()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(read()).toEqual(paused)
    expect(host.create).toHaveBeenCalledTimes(1)
    command('cancel')
    await wait(() => vi.mocked(host.cancel).mock.calls.length === 1)
  } finally { await close() }
})

test('restart interrupts active work without authority or another spawn', async () => {
  const { command, db, read, wait, close, host, service } = setup()
  try {
    host.capacity = async () => false
    command('request_approval')
    command('approve')
    command('start')
    await wait(r => r.queue.reasonCode === 'CONCURRENCY_LIMIT')
    await service.stop()
    const reopened = new FactoryService(db, () => true, () => {})
    reopened.enable()
    expect(read()).toMatchObject({ state: 'interrupted', queue: { reasonCode: 'AUTHORITY_REQUIRED' } })
    await reopened.stop()
    expect(host.create).not.toHaveBeenCalled()
  } finally { await close() }
})

test('controlled GitHub reconciles existing PR, pending checks, fork and external squash', async () => {
  const { read, close } = setup()
  try {
    const pr = { id: 'P1', number: 4, url: 'https://github.com/demo/orders/pull/4', headRefName: target.head,
      baseRefName: target.base, headRefOid: target.sha, baseRefOid: target.baseSha, headRepositoryOwner: { login: 'demo' },
      headRepository: { name: 'orders' }, isCrossRepository: false, mergeable: 'MERGEABLE', state: 'OPEN',
      statusCheckRollup: [{ status: 'IN_PROGRESS' }], reviewDecision: 'APPROVED', mergeCommit: { oid: 'e'.repeat(40) } }
    const git = async (_: string, args: string[]) => (args.at(-1)!.endsWith('/main') ? target.baseSha : target.sha) + '\t' + args.at(-1)
    const gh = vi.fn(async () => JSON.stringify([pr]))
    const observe = () => githubDelivery('root', read(), target, 'create_pr', git, gh, async () => {})
    expect(await observe()).toMatchObject({ checks: 'pending', merge: 'blocked' })
    expect(gh).toHaveBeenCalledTimes(1)
    pr.isCrossRepository = true
    await expect(observe()).rejects.toThrow('UNVERIFIED_PR')
    pr.isCrossRepository = false
    pr.state = 'MERGED'
    expect(await observe()).toMatchObject({ merge: 'merged', mergeSha: pr.mergeCommit.oid })
  } finally { await close() }
})
