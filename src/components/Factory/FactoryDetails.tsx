import type { ReactNode } from 'react'
import type { FactoryNode, FactorySnapshot } from '../../../shared/types/factory'
import { Button, Card, TextField, copyText } from '../../ui'
import { ArrowLeft, Bot, CheckCircle2, CircleAlert, Clock3, GitPullRequest, ShieldCheck, Terminal } from 'lucide-react'
import { FactoryTask } from './FactoryTask'
import { FactoryProof } from './FactoryProof'
import type { Edit, EditableField } from './proposal'
import { useThreadStore } from '../../store/thread.store'
import { useUIStore } from '../../store/ui.store'
import { deliveryStage, useCopy } from './labels'
import s from './Factory.module.css'

export function FactoryProposal({ run, edits, edit }: {
  run: FactorySnapshot; edits: Edit[]; edit(id: string, field: EditableField, value: string): void
}) {
  const { t, label } = useCopy()
  const editable = run.allowedActions.some(a => a.action === 'revise' && a.available)
  return <div className={s.stack}>{run.roles.map(r => <Card key={r.id}>
    <div className={s.roleTitle}>{r.executor==='agent' ? <Bot size={18}/> : <Terminal size={18}/>}<b>{r.purpose}</b>
      <span className={s.badge}>{label(r.mode)}</span></div>
    {r.executor === 'agent' && <p>{r.persona ? 'OxeAgent · ' + r.persona : t('factory.ephemeralWorker')}</p>}
    <p>{r.responsibility} → {r.deliverable}</p>
    <p>{r.executor === 'deterministic' ? t('factory.jobWithoutLLM') :
      [r.agentProfileId || t('factory.ephemeral'),r.provider,r.model || t('factory.modelUnavailable')].join(' · ')}
      {!!r.permissions.length && ' · ' + r.permissions.join(', ')}</p>
    <p>{r.rationale}</p>
    {editable && r.executor === 'agent' && !!r.alternatives.length && <label>{t('factory.profile')} {r.agentProfileId} → <select value={edits.find(e => e.id === r.id && e.field === 'agentProfileId')?.value ?? r.agentProfileId ?? ''} onChange={e => edit(r.id,'agentProfileId',e.target.value)}>
      <option value={r.agentProfileId ?? ''}>{r.agentProfileId || '—'}</option>
      {r.alternatives.map(a => <option key={a}>{a}</option>)}
    </select></label>}
    {editable && <details><summary>{t('factory.editRole')}</summary>
      {(['responsibility','deliverable'] as const).map(field => {
        const value = edits.find(e => e.id === r.id && e.field === field)?.value ?? r[field]
        return <TextField key={field} label={label(field)} value={value} maxLength={320}
          error={!value.trim() ? t('factory.required') : undefined}
          onChange={e => edit(r.id,field,e.target.value)}/>
      })}
    </details>}
    <details><summary>{t('factory.criteriaAndLimits')}</summary>
      <p>{r.inputs.join(', ')} · {r.skills.join(', ')}</p>
      <p>{r.acceptance.join(' · ')}</p>{r.maxAttempts} × {r.timeoutSeconds}s
    </details>
  </Card>)}</div>
}

export function Delivery({ run }: { run: FactorySnapshot }) {
  const { t, label } = useCopy()
  const d = run.delivery
  if (!d) return null
  const confirmed = run.state==='merged' && d.merge==='merged' && !!d.mergeSha
  const sha = confirmed ? d.mergeSha : run.candidateSha
  return <div className={s.delivery}>
    <span><GitPullRequest size={15}/>{t('factory.push')} · {label(d.push)}</span>
    {d.pr && <span title={d.pr.url}>{t('factory.pr')} #{d.pr.number} · {label(d.pr.state === 'merged' && !confirmed ? 'unknown' : d.pr.state)}</span>}
    <span>{t('factory.ci')} · {label(d.checks)}</span><span>{label('review')} · {label(d.review)}</span>
    {d.queued && t('factory.inMergeQueue')}
    <b>{t('factory.merge')} · {label(d.merge === 'merged' && !confirmed ? 'unknown' : d.merge)}</b>
    {sha && <Button size="sm" title={sha} aria-label={t('factory.copySHA') + ' ' + sha.slice(0,9)} onClick={() => void copyText(sha)}>{sha.slice(0,9)}</Button>}
  </div>
}

export function FactoryInspector({ run, node, back, close, sheet, actions }: {
  run: FactorySnapshot; node?: FactoryNode; back(): void; close(): void; sheet?: boolean; actions?: ReactNode
}) {
  const { t, date, label } = useCopy()
  const role = run.roles.find(r => r.id === node?.roleId)
  const usage = run.usage
  const failure = run.nodes.find(n=>n.state==='failed')
  const active = failure ?? run.nodes.find(n=>n.state==='running' || n.state==='review')
  const owner = run.roles.find(r=>r.id===active?.roleId)
  const done = run.state==='merged' && run.delivery?.merge==='merged' && !!run.delivery.mergeSha
  const recent = run.evidence?.filter(e=>e.runId===run.runId && e.planRevision===run.planRevision && e.candidateSha===run.candidateSha)
    .sort((a,b)=>b.observedAt.localeCompare(a.observedAt)).slice(0,3)
  const Icon = done ? CheckCircle2 : failure ? CircleAlert : Clock3
  const stage = deliveryStage(run)
  const next = done ? t('factory.deliveryComplete') :
    failure ? t('factory.reviewTheEvidence') :
    run.state==='proposed' || run.state==='awaiting_approval' ? t('factory.checkTheTeamAndScope') :
    stage==='unknown' ? t('factory.confirmTheOutcomeBeforeRetrying') :
    stage==='CI_PENDING' ? t('factory.waitForRemoteChecks') :
    run.state==='queued' ? t('factory.waitForSlot') :
    run.queue.reasonCode === 'CANDIDATE_CHANGED' ? t('factory.verifyAgain') :
    run.state === 'paused' && run.queue.reasonCode === 'APPROVED' ? t('factory.requestStart') :
    run.state === 'interrupted' && run.queue.reasonCode === 'AUTHORITY_REQUIRED' ? label('AUTHORITY_REQUIRED') : label(stage)
  if (!node) return <>
    <div className={s.eyebrow}><Icon size={16}/> {done ? t('factory.outcome') : t('factory.nextStep')}</div>
    <h3>{next}</h3>
    {active && <p>{owner?.purpose !== active.label && (owner?.purpose ?? active.roleId) + ' · '}{active.label}</p>}
    {run.gates.map(g => <div className={s.meter} key={g.id}>
      <div>{t('factory.localGate')}<b>{g.approved} {t('factory.of')} {g.required}</b></div>
      <div aria-hidden="true">{Array.from({length:g.required},(_,i)=><i key={i} data-tone={i<g.approved?'passed':g.state}/>)}</div>
      {g.ownerId}
    </div>)}
    <div className={s.eyebrow}><ShieldCheck size={16}/> {t('factory.planScope')}</div>
    <dl className={s.facts}><dt>{t('factory.isolatedWrite')}</dt><dd>{run.roles.filter(r => r.mode === 'isolated-write').map(r => r.purpose).join(', ') || '—'}</dd>
      <dt>{t('factory.merge')}</dt><dd>{t('factory.human')}</dd>
      <dt>{t('factory.projectLimit')}</dt><dd>{run.queue.projectLimit}</dd>
      <dt>{t('factory.globalLimit')}</dt><dd>{run.queue.globalLimit}</dd>
    </dl>
    {!!recent?.length && <div>
      <div className={s.eyebrow}><Clock3 size={16}/>{t('factory.latestChecks')}</div>
      {recent.map(e=><p key={e.id}>{run.nodes.find(n=>n.id===e.nodeId)?.label} · {label(e.result)}<br/><small>{date(e.observedAt)}</small></p>)}
    </div>}
    {usage && <p>{usage.tokens} {t('factory.tokens')} · {usage.source} · {usage.scope} · {date(usage.measuredAt)}</p>}
  </>
  return <>
    {!sheet && <Button variant="ghost" size="sm" icon={<ArrowLeft size={14}/>} onClick={back}>{t('factory.backToOverview')}</Button>}
    <div className={s.roleTitle}>{!sheet && <h3>{node.label}</h3>}<span className={s.badge} data-tone={node.state}>{label(node.state)}</span></div>
    {node.reasonCode && <p>{label(node.reasonCode)}</p>}
    {node.check && <p>{node.check === 'git-diff' ? t('factory.diffCheckScope') : t('factory.npmCheckScope')}</p>}
    <p className={s.owner}>{role?.executor==='agent' ? <Bot size={17}/> : <Terminal size={17}/>} {role?.purpose ?? node.roleId}</p>
    {(!!node.evidenceIds.length || node.state === 'failed') && <div className={s.proof} data-tone={node.state}><FactoryProof run={run} node={node}/></div>}
    {actions}
    <dl className={s.facts}>
      {role?.provider && <><dt>{t('factory.provider')}</dt><dd>{role.provider}</dd></>}
      {role?.model && <><dt>{t('factory.model')}</dt><dd>{role.model}</dd></>}
      {role && <><dt>{t('factory.access')}</dt><dd>{label(role.mode)}</dd></>}
      <dt>{t('factory.attempt')}</dt><dd>{node.attempt} / {role?.maxAttempts ?? '—'}</dd>
      <dt>{t('factory.base')}</dt><dd>{run.baseRef} · {run.baseSha.slice(0,8)}</dd>
      <dt>{t('factory.sha')}</dt><dd title={node.candidateSha ?? run.candidateSha}>{(node.candidateSha ?? run.candidateSha)?.slice(0,9) ?? '—'}</dd>
    </dl>
    <details className={s.technical}><summary>{t('factory.dependenciesAndDetails')}</summary>
      {node.dependsOn.map(id => <p key={id}>{node.codeDependencies?.includes(id) ? t('factory.code') : t('factory.control')} · {run.nodes.find(n=>n.id===id)?.label ?? id}</p>)}
      {node.startedAt && <p>{t('factory.started')} · {date(node.startedAt)}</p>}
      <p>{t('factory.id')} · {node.id} {node.jobId} {node.taskId}</p>
      {role && <p>{t('factory.timeout')} · {role.timeoutSeconds}s</p>}
    </details>
    {node.taskId && <FactoryTask key={node.taskId} workspaceId={run.workspaceId} taskId={node.taskId} revision={run.revision} close={close}/>}
    {node.threadId && <Button size="sm" onClick={() => {
      close()
      useUIStore.getState().setThreadSidebarTab('conversations')
      void useThreadStore.getState().openInActiveCell(node.threadId!)
    }}>{t('factory.openConversation')}</Button>}
  </>
}
