import type { FactoryAction, FactoryEvidence, FactoryNode, FactorySnapshot, DeliveryStatus } from '../../../../shared/types/factory'
import type { DelegationInput } from '../../../../shared/types/delegation'
import { ensure } from './policy'

export type Effect = 'push' | 'create_pr' | 'request_merge'
export interface Binding { id: string; key: string; baseSha: string; agentProfileId: string }
export interface TaskResult {
  state: 'running' | 'review' | 'failed' | 'passed' | 'rejected'
  threadId?: string
  sha?: string
  reason?: string
}
export interface Target { repo: string; base: string; head: string; sha: string; baseSha: string }
export interface FactoryHost {
  identity: string
  close?(): void
  live(): boolean
  capacity(): Promise<boolean>
  base(run: FactorySnapshot): Promise<void>
  create(input: DelegationInput): Promise<Binding>
  find(key: string): Promise<Binding | undefined>
  read(run: FactorySnapshot, node: FactoryNode): Promise<TaskResult>
  cancel(taskId: string): Promise<void>
  integrate(run: FactorySnapshot): Promise<string>
  check(run: FactorySnapshot, node: FactoryNode): Promise<boolean>
  target(run: FactorySnapshot): Promise<Target>
  deliver(effect: Effect | 'observe', run: FactorySnapshot, target: Target): Promise<DeliveryStatus>
}
export const effectKind = { push: 'push', create_pr: 'pr', request_merge: 'merge' } as const
export const isEffect = (action: string): action is Effect => Object.hasOwn(effectKind, action)
export function eligible(run: FactorySnapshot, node: FactoryNode) {
  return node.dependsOn.every(id => run.nodes.some(n => n.id === id && n.state === 'passed'))
}
export function limit(run: FactorySnapshot, node: FactoryNode) {
  return run.roles.find(r => r.id === node.roleId)!.maxAttempts
}
export function runtimeActions(run: FactorySnapshot, user: boolean, connected: boolean) {
  const result: FactorySnapshot['allowedActions'] = []
  const add = (action: FactoryAction, targetId = run.runId) => result.push({
    action, targetId, available: true, confirmationRequired: isEffect(action)
  })
  if (['cancelled', 'merged', 'failed', 'proposed', 'awaiting_approval'].includes(run.state)) return result
  if (run.state === 'paused' && run.queue.reasonCode === 'APPROVED') {
    if (!user && connected) add('start')
    return result
  }
  add('cancel')
  if (run.gates.some(g => g.state === 'stale') && run.state === 'blocked') return result
  if (['running', 'queued'].includes(run.state)) add('pause')
  if (user || !connected) return result
  if (run.state === 'paused' || run.state === 'interrupted') add('resume')
  if (run.state !== 'paused' && (!run.queue.active || run.state === 'awaiting_merge')) add('reconcile')
  if (run.state === 'blocked') {
    for (const n of run.nodes) {
      if (n.state !== 'failed') continue
      if (n.evidenceIds.length && run.nodes.some(w => w.kind === 'implement' && w.attempt < limit(run, w)) &&
        run.nodes.filter(w => ['check', 'review'].includes(w.kind)).every(w => w.attempt < limit(run, w))) add('request_correction', n.id)
      if (!n.evidenceIds.length && n.attempt < limit(run, n)) add('retry', n.id)
    }
  }
  if (run.state === 'awaiting_merge' && run.gates.every(g => g.state === 'passed' && g.candidateSha === run.candidateSha)) {
    for (const effect of Object.keys(effectKind) as Effect[]) {
      const node = run.nodes.find(n => n.kind === effectKind[effect])
      if (effect === 'request_merge' && (run.delivery?.review !== 'approved' || run.delivery.merge !== 'pending')) continue
      if (node && node.state === 'ready' && eligible(run, node)) add(effect)
    }
  }
  return result
}

export function control(run: FactorySnapshot, action: string, input: Record<string, unknown>, proofs: FactoryEvidence[]) {
  if (action === 'cancel') {
    run.state = 'cancelled'
    for (const n of run.nodes) if (!['passed', 'failed', 'stale'].includes(n.state)) n.state = 'cancelled'
    run.queue.reasonCode = run.queue.active ? 'STOP_REQUESTED' : undefined
    return
  }
  if (action === 'pause') {
    run.state = 'paused'
    run.queue.reasonCode = 'PAUSED'
    return
  }
  if (action === 'request_correction' || action === 'retry') {
    const node = run.nodes.find(n => n.id === input.nodeId)
    ensure(node && node.state === 'failed' && run.allowedActions.some(a => a.action === action && a.targetId === node.id), 'INVALID_TARGET')
    if (action === 'request_correction') {
      const proof = proofs.find(p => p.id === input.evidenceId && p.nodeId === node.id && p.attempt === node.attempt &&
        p.result === 'failed' && p.candidateSha === input.candidateSha && run.candidateSha === p.candidateSha)
      ensure(proof && node.evidenceIds.includes(proof.id), 'INVALID_EVIDENCE')
      const writers = run.nodes.filter(n => n.kind === 'implement')
      ensure(writers.length === 1 && !run.queue.active, 'PLAN_REVISION_REQUIRED')
      run.correction = { nodeId: node.id, evidenceId: proof.id, candidateSha: proof.candidateSha }
      delete run.candidateSha
      for (const n of run.nodes) {
        if (n.kind === 'isolate') continue
        n.state = n.kind === 'implement' ? 'ready' : 'waiting'
        n.evidenceIds = []
        delete n.taskId
        delete n.threadId
        delete n.jobId
        delete n.reasonCode
        delete n.candidateSha
        delete n.startedAt
      }
      run.gates.forEach(g => Object.assign(g, { state: 'stale', approved: 0, evidenceIds: [], reasons: ['CANDIDATE_CHANGED'] }))
    } else {
      node.state = 'ready'
      delete node.taskId
      delete node.threadId
      delete node.startedAt
      delete node.reasonCode
    }
  }
  run.state = run.delivery || run.state === 'awaiting_merge' ? 'awaiting_merge' : 'queued'
  delete run.queue.reasonCode
}
