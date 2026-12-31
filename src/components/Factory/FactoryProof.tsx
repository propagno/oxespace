import type { FactoryNode, FactorySnapshot } from '../../../shared/types/factory'
import { Button, copyText } from '../../ui'
import { useCopy } from './labels'

export function proofFor(run: FactorySnapshot, node: FactoryNode) {
  const matches = run.evidence?.filter(e => e.runId === run.runId && e.nodeId === node.id &&
    e.planRevision === run.planRevision && e.attempt === node.attempt &&
    e.candidateSha === run.candidateSha && node.evidenceIds.includes(e.id))
  return matches?.length === 1 ? matches[0] : undefined
}

export function FactoryProof({ run, node }: { run:FactorySnapshot; node:FactoryNode }) {
  const { t, label, date } = useCopy()
  const proof = proofFor(run,node)
  if (!proof) return node.evidenceIds.length || node.state === 'failed' ? <div>
    <p>{t('factory.proofMissing')}</p>
    {node.evidenceIds.map(id => <Button key={id} size="sm" variant="ghost" aria-label={t('factory.copyProof') + ' ' + id}
      onClick={() => void copyText(id)}>{t('factory.evidence')} · {id}</Button>)}
  </div> : null
  const failure = proof.result === 'failed' && node.state === 'failed'
  const role = run.roles.find(r => r.id === node.roleId)
  const prompt = [
    t('factory.reviewThisFactoryFailureViaMCP'),
    JSON.stringify({ workspaceId:run.workspaceId,runId:run.runId,planRevision:run.planRevision,
      expectedRevision:run.revision,nodeId:node.id,evidenceId:proof.id,candidateSha:proof.candidateSha })
  ].join('\n')
  return <section>
    <b>{proof.source === 'review' ? t('factory.aiReview') : t('factory.executedJob')} · {label(proof.result)}</b>
    <p>{proof.summary === 'PASSED' || proof.summary === 'REJECTED' ? label(proof.summary) : proof.summary}</p>
    <small>{proof.reviewerId ?? proof.sourceId} · {date(proof.observedAt)} · v{proof.planRevision} · {t('factory.attempt')} {proof.attempt}</small>
    <p>{proof.id} · {proof.candidateSha.slice(0,12)}</p>
    {failure && !run.allowedActions.some(a => a.action === 'request_correction' && a.targetId === node.id) &&
      (role && proof.attempt >= role.maxAttempts ?
        <p>{t('factory.attemptLimitReachedAskForA')}</p> :
        <Button size="sm" onClick={() => void copyText(prompt)}>{t('factory.copyRequestForChat')}</Button>)}
  </section>
}

export function PreviousProofs({ run }: { run:FactorySnapshot }) {
  const { t, label, date } = useCopy()
  const previous = run.evidence?.filter(e => e.runId === run.runId && (e.planRevision !== run.planRevision ||
    e.candidateSha !== run.candidateSha || run.nodes.find(n => n.id === e.nodeId)?.attempt !== e.attempt)) ?? []
  const correction = run.correction
  if (!correction && !previous.length && !run.nodes.some(n => n.state === 'stale')) return null
  return <section>
    <h3>{t('factory.previousEvidence')}</h3>
    {correction && <p>{label('request_correction')} · {correction.nodeId} · {correction.evidenceId} · {correction.candidateSha.slice(0,12)}</p>}
    {previous.map(e => <p key={e.id}>{e.nodeId} · {label(e.result)} · {e.candidateSha.slice(0,12)} · {date(e.observedAt)} · {e.summary}</p>)}
    {!previous.length && <p>{t('factory.seeEarlierAttemptsInActivity')}</p>}
  </section>
}
