import { randomUUID } from 'node:crypto'
import type { FactoryChanged, FactoryEvent, FactoryEvidence, FactoryNode, FactorySnapshot } from '../../../../shared/types/factory'
import type { AppDatabase } from '../../db'
import { FactoryAttempts } from './attempts'
import type { ResolveIdentity } from './identity'
import { evaluateGate } from './evidence'
import { digest, ensure } from './policy'
import { eligible, effectKind, type Effect, type FactoryHost, type Target } from './runtime'

type Run = FactorySnapshot
type Job = { host: FactoryHost; timer?: NodeJS.Timeout; pending?: Promise<void>; delay: number }
const active = ['running', 'queued', 'awaiting_merge']
export function proofs(db: AppDatabase, run: Run) {
  const rows = db.prepare('SELECT proof FROM factory_evidence WHERE run=? AND version=? AND sha=? ORDER BY rowid')
    .all(run.runId, run.planRevision, run.candidateSha ?? '') as { proof: string }[]
  return rows.map(r => JSON.parse(r.proof) as FactoryEvidence)
}

export class FactoryEngine {
  private jobs = new Map<string, Job>()
  private stopped = false
  constructor(private db: AppDatabase, private changed: (change: FactoryChanged) => void,
    private supports: (id: string, provider: string, model: string) => boolean, private resolveIdentity?: ResolveIdentity) {}

  recover() {
    const rows = this.db.prepare("SELECT snapshot FROM factory_runs WHERE json_extract(snapshot,'$.state') IN ('running','queued','awaiting_merge')").all() as { snapshot: string }[]
    for (const row of rows) this.interrupt(JSON.parse(row.snapshot), 'AUTHORITY_REQUIRED')
  }

  private get(id: string): Run {
    const row = this.db.prepare('SELECT snapshot FROM factory_runs WHERE id=?').get(id) as { snapshot: string }
    return JSON.parse(row.snapshot)
  }

  private save(run: Run, kind: string, proof?: FactoryEvidence) {
    const next = this.db.transaction(() => {
      if (this.get(run.runId).revision !== run.revision) return false
      const { workspaceId, runId, planRevision } = run
      if (proof) this.db.prepare('INSERT INTO factory_evidence VALUES(?,?,?,?,?,?,?)').run(
        proof.id, runId, planRevision, proof.nodeId, proof.attempt, proof.candidateSha, JSON.stringify(proof))
      const cursor = randomUUID()
      const operationId = randomUUID()
      const at = new Date().toISOString()
      const revision = run.revision + 1
      const event: FactoryEvent = { workspaceId, runId, planRevision, revision, cursor, operationId, at, origin: 'main',
        kind, summary: run.queue.reasonCode ?? kind }
      run.queue.active = run.nodes.filter(n => ['implement', 'review', 'check'].includes(n.kind) &&
        (n.state === 'running' || n.state === 'review')).length
      run.queue.waiting = run.nodes.filter(n => n.state === 'ready').length
      this.db.prepare('UPDATE factory_runs SET snapshot=? WHERE id=?').run(
        JSON.stringify({ ...run, lastEventAt: at, revision, cursor, allowedActions: [] }), runId)
      this.db.prepare('INSERT INTO factory_events VALUES(?,?,?,?,?,?,?,?)').run(runId, revision, cursor, JSON.stringify(event),
        'main', operationId, digest(event), JSON.stringify({ ...event, status: 'completed' }))
      return { workspaceId, runId, revision }
    })()
    if (next) this.changed(next)
    return !!next
  }

  private interrupt(run: Run, reason: string) {
    if (['HEAD_CHANGED', 'BASE_CHANGED', 'DIRTY_CHECKOUT', 'TARGET_CHANGED', 'WRONG_ROOT', 'WRONG_PROJECT', 'MISSING_PARENT'].includes(reason)) {
      run.state = 'blocked'
      run.queue.reasonCode = reason
      for (const gate of run.gates) {
        gate.approved = 0
        gate.state = 'stale'
        gate.reasons = [reason]
        gate.evidenceIds = []
      }
      for (const node of run.nodes) {
        if (['check', 'review', 'gate'].includes(node.kind)) node.state = 'stale'
      }
      this.save(run, 'candidate.invalidated')
      return
    }
    run.state = 'interrupted'
    run.queue.reasonCode = reason
    this.save(run, 'run.interrupted')
  }

  async stop() {
    this.stopped = true
    const jobs = [...this.jobs.values()]
    this.jobs.clear()
    for (const job of jobs) {
      clearTimeout(job.timer)
      job.host.close?.()
    }
    await Promise.allSettled(jobs.map(j => j.pending))
  }

  wake(id: string, host?: FactoryHost, delivery?: Effect) {
    if (this.stopped) return
    const old = this.jobs.get(id)
    if (!host && !old) return
    const job = old ?? { host: host!, delay: 1000 } as Job
    if (host) job.delay = 1000
    if (host && !old?.pending) job.host = host
    this.jobs.set(id, job)
    clearTimeout(job.timer)
    if (job.pending) {
      void job.pending.then(() => this.wake(id, host, delivery)).catch(() => this.jobs.delete(id))
      return
    }
    job.pending = this.advance(id, job.host, delivery).catch(error => {
      if (this.stopped) return
      const run = this.get(id)
      const reason = error instanceof Error && /^[A-Z][A-Z_]{2,63}$/.test(error.message)
        ? error.message : 'RECONCILIATION_REQUIRED'
      // The coordinator may have disconnected while a delegated read awaited Git.
      // A lost session requires explicit reattachment, not another anonymous retry.
      const lostOrigin = (reason === 'RECONCILIATION_REQUIRED' || reason === 'COORDINATION_ACCESS_DENIED') && !job.host.live()
      if (active.includes(run.state)) this.interrupt(run, lostOrigin ? 'AUTHORITY_REQUIRED' : reason)
    }).finally(() => {
      job.pending = undefined
      if (this.stopped) return
      const run = this.get(id)
      if (!active.includes(run.state)) {
        if (run.state !== 'paused' && run.state !== 'blocked') this.jobs.delete(id)
        return
      }
      job.delay = Math.min(job.delay * 2, run.state === 'awaiting_merge' ? 60000 : 10000)
      job.timer = setTimeout(() => this.wake(id), job.delay)
      job.timer.unref()
    })
    void job.pending.catch(() => this.jobs.delete(id))
  }

  private async advance(id: string, host: FactoryHost, effect?: Effect) {
    for (let i = 0; i < 96 && !this.stopped; i++) {
      const run = this.get(id)
      if (run.state === 'cancelled') {
        const tasks = this.db.prepare('SELECT task FROM factory_attempts WHERE run=? AND task IS NOT NULL').all(id) as { task: string }[]
        const stopped = await Promise.allSettled(tasks.map(row => host.cancel(row.task)))
        run.queue.reasonCode = stopped.some(r => r.status === 'rejected') ? 'STOP_UNCONFIRMED' : undefined
        this.save(run, 'run.cancelled')
        return
      }
      if (!active.includes(run.state)) return
      if (!host.live()) return this.interrupt(run, 'AUTHORITY_REQUIRED')
      if (this.resolveIdentity && run.roles.some(r => r.executor === 'agent' &&
        this.resolveIdentity!(r, run.workspaceId).hash !== r.briefingHash)) return this.interrupt(run, 'BRIEF_CHANGED')
      if (run.roles.some(r => r.executor === 'agent' && !this.supports(r.agentProfileId!, r.provider!, r.model!))) {
        return this.interrupt(run, 'PROFILE_CHANGED')
      }
      const current = () => !this.stopped && host.live() && this.get(id).revision === run.revision
      if (effect || run.state === 'awaiting_merge') {
        await this.remote(run, host, current, effect)
        return
      }
      if (run.state === 'queued') {
        run.state = 'running'
        this.save(run, 'run.running')
        continue
      }
      if (!await this.step(run, host, current)) return
    }
  }

  private async step(run: Run, host: FactoryHost, current: () => boolean) {
    const nodes = run.nodes
    for (const node of nodes.filter(n => n.state === 'running' || n.state === 'review')) {
      if (!current()) return false
      if (node.kind === 'check') {
        node.state = 'failed'
        node.reasonCode = 'CHECK_INTERRUPTED'
        run.state = 'blocked'
        run.queue.reasonCode = node.reasonCode
        return this.save(run, 'attempt.interrupted')
      }
      const role = run.roles.find(r => r.id === node.roleId)!
      const result = await host.read(run, node)
      if (!current()) return false
      if (result.state === 'running' && Date.now() - Date.parse(node.startedAt!) > role.timeoutSeconds * 1000) {
        await host.cancel(node.taskId!)
        result.state = 'failed'
        result.reason = 'TIMEOUT'
      }
      if (result.state === 'running' || result.state === 'review') {
        if (node.state === result.state && node.threadId === result.threadId && node.reasonCode === result.reason) continue
        node.threadId = result.threadId
        node.state = result.state
        run.queue.reasonCode = node.reasonCode = result.reason
        return this.save(run, 'attempt.observed')
      }
      node.threadId = result.threadId
      delete node.reasonCode
      if (result.state === 'failed') {
        node.state = 'failed'
        run.state = 'blocked'
        run.queue.reasonCode = node.reasonCode = result.reason ?? 'TASK_FAILED'
        return this.save(run, 'attempt.failed')
      }
      if (node.kind === 'review') {
        ensure(result.sha === run.candidateSha && node.threadId, 'WRONG_REVIEW')
        return this.settle(run, node, result.state === 'passed')
      }
      ensure(result.sha && result.state === 'passed', 'INVALID_RESULT')
      node.candidateSha = result.sha
      node.state = 'passed'
      delete run.queue.reasonCode
      return this.save(run, 'attempt.settled')
    }
    for (const node of nodes) {
      if (node.state === 'waiting' && eligible(run, node)) {
        node.state = 'ready'
        return this.save(run, 'node.ready')
      }
    }
    const node = nodes.find(n => n.state === 'ready' && n.kind === 'check') ?? nodes.find(n => n.state === 'ready')
    if (!node) {
      if (run.queue.active) return false
      const gate = run.gates[0]
      run.gates[0] = evaluateGate(run, gate, proofs(this.db, run))
      run.state = 'blocked'
      run.queue.reasonCode = 'REQUIREMENT_FAILED'
      return this.save(run, 'gate.evaluated')
    }
    if (node.kind === 'isolate') {
      await host.base(run)
    } else if (node.kind === 'implement' || node.kind === 'review') {
      if (!await host.capacity()) {
        if (run.queue.reasonCode !== 'CONCURRENCY_LIMIT') {
          run.queue.reasonCode = 'CONCURRENCY_LIMIT'
          this.save(run, 'queue.waiting')
        }
        return false
      }
      if (!current()) return false
      const attempts = new FactoryAttempts(this.db, { authorized: current, create: input => host.create(input), find: key => host.find(key) })
      const receipt = await attempts.dispatch(run.runId, node.id, run.revision)
      if (!current()) return false
      if (!receipt.task) {
        this.interrupt(run, 'SPAWN_UNKNOWN')
        return false
      }
      node.taskId = receipt.task
      node.startedAt = new Date().toISOString()
      node.attempt++
      node.state = 'running'
      delete run.queue.reasonCode
      return this.save(run, 'attempt.started')
    } else if (node.kind === 'integrate') {
      run.candidateSha = node.candidateSha = await host.integrate(run)
      run.gates = run.gates.map(g => evaluateGate(run, g, []))
    } else if (node.kind === 'check') {
      node.jobId = randomUUID()
      node.attempt++
      node.startedAt = new Date().toISOString()
      node.state = 'running'
      if (!this.save(run, 'attempt.started')) return false
      const started = this.get(run.runId)
      if (!host.live() || started.revision !== run.revision + 1) return false
      const check = started.nodes.find(n => n.id === node.id)!
      let passed: boolean
      try { passed = await host.check(started, check) }
      catch (error) {
        const code = (error as { code?: string })?.code
        // A denied preflight has not started a process. Keep its budget for the authorized retry.
        const preflight = error instanceof Error && ['JOB_SCOPE_REQUIRED', 'JOB_ACCESS_REQUIRED'].includes(error.message)
        if (!preflight && code !== 'approval-pending' && code !== 'denied') throw error
        check.attempt--
        check.state = 'ready'
        delete check.jobId
        delete check.startedAt
        started.state = 'paused'
        started.queue.reasonCode = preflight ? error.message : code === 'approval-pending' ? 'JOB_CONFIRMATION_REQUIRED' : 'JOB_DENIED'
        return this.save(started, 'job.decision')
      }
      if (!host.live()) return false
      return this.settle(started, check, passed)
    } else if (node.kind === 'gate') {
      run.gates[0] = evaluateGate(run, run.gates[0], proofs(this.db, run))
      ensure(run.gates[0].state === 'passed', 'INVALID_GATE')
    } else {
      run.state = 'awaiting_merge'
      run.queue.reasonCode = 'PUSH_REQUIRED'
      return this.save(run, 'delivery.ready')
    }
    if (!current()) return false
    node.state = 'passed'
    node.attempt++
    return this.save(run, node.kind === 'integrate' ? 'candidate.changed' : node.kind === 'gate' ? 'gate.evaluated' : 'node.passed')
  }

  private settle(run: Run, node: FactoryNode, passed: boolean) {
    node.state = passed ? 'passed' : 'failed'
    node.candidateSha = run.candidateSha
    const proof: FactoryEvidence = {
      id: randomUUID(), nodeId: node.id, attempt: node.attempt, candidateSha: run.candidateSha!,
      planRevision: run.planRevision, runId: run.runId, observedAt: new Date().toISOString(),
      source: node.kind === 'check' ? 'job' : 'review', sourceId: node.jobId ?? node.taskId!, reviewerId: node.threadId,
      result: passed ? 'passed' : 'failed', summary: passed ? 'PASSED' : 'REJECTED'
    }
    node.evidenceIds = [proof.id]
    run.gates[0] = evaluateGate(run, run.gates[0], [...proofs(this.db, run), proof])
    delete run.queue.reasonCode
    return this.save(run, 'attempt.settled', proof)
  }

  private async remote(run: Run, host: FactoryHost, current: () => boolean, effect?: Effect) {
    const record = this.db.prepare('SELECT target FROM factory_delivery WHERE run=? AND version=? AND sha=? LIMIT 1')
      .get(run.runId, run.planRevision, run.candidateSha) as { target: string } | undefined
    if (!record) return
    const target: Target = JSON.parse(record.target)
    ensure(run.candidateSha === target.sha && evaluateGate(run, run.gates[0], proofs(this.db, run)).state === 'passed', 'INVALID_GATE')
    if (!current()) return
    const status = await host.deliver(effect ?? 'observe', run, target).catch(error => {
      if (error instanceof Error && ['HEAD_CHANGED', 'BASE_CHANGED', 'DIRTY_CHECKOUT', 'TARGET_CHANGED', 'WRONG_ROOT',
        'WRONG_PROJECT', 'MISSING_PARENT', 'DELIVERY_DENIED', 'AUTHORITY_REQUIRED'].includes(error.message)) throw error
      return { ...run.delivery, push: run.delivery?.push ?? 'unknown', checks: 'unknown', review: 'unknown',
        merge: 'unknown', queued: false, reasonCode: 'REMOTE_UNKNOWN' } as NonNullable<Run['delivery']>
    })
    if (!current()) return
    const before = digest(run)
    run.delivery = status
    if (status.reasonCode === 'HEAD_CHANGED' || status.reasonCode === 'BASE_CHANGED') {
      this.interrupt(run, status.reasonCode)
      return
    }
    const get = (kind: FactoryNode['kind']) => run.nodes.find(n => n.kind === kind)!
    if (status.push === 'pushed') get('push').state = 'passed'
    if (status.pr) get('pr').state = 'passed'
    get('ci').state = status.checks === 'passed' || status.checks === 'none_required' ? 'passed' : 'waiting'
    for (const action of Object.keys(effectKind) as Effect[]) {
      const node = get(effectKind[action])
      if (node.state === 'waiting' && eligible(run, node)) node.state = 'ready'
    }
    if (get('merge').state === 'running' && status.merge !== 'merged') get('merge').state = 'review'
    if (status.merge === 'merged' && status.mergeSha && status.pr?.state === 'merged') {
      run.state = 'merged'
      get('merge').state = 'passed'
    }
    run.queue.reasonCode = status.reasonCode
    if (before !== digest(run)) this.save(run, 'delivery.observed')
  }
}
