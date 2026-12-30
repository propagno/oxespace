import type { DeliveryStatus, FactoryEvidence, FactoryGate, FactorySnapshot } from '../../../../shared/types/factory'

const sha = /^[a-f0-9]{40}$/
export function evaluateGate(run: FactorySnapshot, gate: FactoryGate, proofs: FactoryEvidence[]): FactoryGate {
  const requirements = new Set(gate.requirementIds)
  const evidenceIds: string[] = []
  const reasons: string[] = []
  let approved = 0
  let failed = false
  for (const id of requirements) {
    const node = run.nodes.find(n => n.id === id)
    const relevant = proofs.filter(p => p.runId === run.runId && p.nodeId === id && p.planRevision === run.planRevision &&
      p.candidateSha === run.candidateSha && sha.test(p.candidateSha) && p.attempt === node?.attempt && p.attempt > 0)
    const proof = relevant[0]
    if (!node || !proof || relevant.length !== 1 || evidenceIds.includes(proof.id) ||
      node.candidateSha !== run.candidateSha || !proof.sourceId ||
      !(node.kind === 'check' && proof.source === 'job' && proof.sourceId === node.jobId ||
        node.kind === 'review' && proof.source === 'review' && proof.sourceId === node.taskId &&
        proof.reviewerId && proof.reviewerId === node.threadId &&
        !run.nodes.some(n => n.kind === 'implement' && n.threadId === proof.reviewerId))) {
      reasons.push('MISSING_OR_AMBIGUOUS:' + id)
      continue
    }
    evidenceIds.push(proof.id)
    if (proof.result === 'passed' && node.state === 'passed') approved++
    else {
      failed = true
      reasons.push('NOT_PASSED:' + id)
    }
  }
  return { ...gate, required: requirements.size, candidateSha: run.candidateSha, approved, evidenceIds, reasons,
    state: failed ? 'failed' : approved && approved === requirements.size ? 'passed' : 'pending' }
}

interface Target { repo: string; base: string; head: string; sha: string; prId: string }
interface Observation extends Target {
  headRepo: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  mergeSha?: string
  checks: DeliveryStatus['checks']
  review: DeliveryStatus['review']
  queued: boolean
}
export function observeMerge(expected: Target, remote?: Observation): Pick<DeliveryStatus, 'merge' | 'mergeSha' | 'reasonCode'> {
  if (!remote || !sha.test(expected.sha) || remote.repo !== expected.repo || remote.headRepo !== expected.repo ||
    remote.base !== expected.base || remote.head !== expected.head || remote.sha !== expected.sha || remote.prId !== expected.prId) {
    return { merge: 'unknown', reasonCode: 'UNVERIFIED_TARGET' }
  }
  if (remote.state === 'MERGED') return remote.mergeSha && sha.test(remote.mergeSha)
    ? { merge: 'merged', mergeSha: remote.mergeSha } : { merge: 'unknown', reasonCode: 'MISSING_MERGE_COMMIT' }
  if (remote.state === 'CLOSED') return { merge: 'blocked', reasonCode: 'CLOSED_WITHOUT_MERGE' }
  if (!['passed', 'none_required'].includes(remote.checks) || remote.review !== 'approved') {
    return { merge: 'blocked', reasonCode: 'CHECKS_OR_REVIEW_REQUIRED' }
  }
  return { merge: 'pending', reasonCode: remote.queued ? 'QUEUED' : 'HUMAN_MERGE_REQUIRED' }
}
