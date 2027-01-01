import { useEffect, useRef, useState } from 'react'
import type { AllowedAction, FactoryApi, FactoryCommand, FactoryPlan, FactoryReceipt, FactorySnapshot } from '../../../shared/types/factory'
import { Button, ConfirmDialog, IconButton, Menu, type MenuEntry } from '../../ui'
import { Ellipsis, FileSearch } from 'lucide-react'
import { useCopy } from './labels'
import { proofFor } from './FactoryProof'
import s from './Factory.module.css'

export function prepare(run: FactorySnapshot, item: AllowedAction, plan?: FactoryPlan): FactoryCommand | undefined {
  const { workspaceId, runId, revision: expectedRevision, planRevision, candidateSha } = run
  const base = { workspaceId, runId, expectedRevision, planRevision, requestId: '' }
  const { action, targetId } = item
  if (!item.available) return
  if (action === 'retry' || action === 'request_correction') {
    const node = run.nodes.find(n => n.id === targetId)
    if (!node) return
    const nodeId = node.id
    if (action === 'retry') return { ...base, action, nodeId }
    const proof = proofFor(run,node)
    const evidenceId = run.evidence ? (proof?.result === 'failed' ? proof.id : undefined)
      : node.evidenceIds.length === 1 ? node.evidenceIds[0] : undefined
    if (node.state === 'failed' && candidateSha && evidenceId && (!node.candidateSha || node.candidateSha === candidateSha)
      && run.gates.some(g => g.candidateSha === candidateSha && g.evidenceIds.includes(evidenceId) && g.requirementIds.includes(nodeId))) {
      return { ...base, action, nodeId, candidateSha, evidenceId }
    }
    return
  }
  if (targetId !== runId) return
  if (action === 'revise') return plan && { ...base, action, plan }
  return { ...base, action }
}

export function FactoryActions(props: Parameters<typeof useFactoryActions>[0]) {
  return useFactoryActions(props)
}

export function useFactoryActions({ run, api, reload, plan, dirty, saved, inspect, selected }: {
  run: FactorySnapshot; api: FactoryApi; reload(): void; plan?: FactoryPlan; dirty: boolean; saved(): void
  inspect?(): void; selected?: string
}) {
  const { label, t } = useCopy()
  const [decision, setDecision] = useState<FactoryCommand>()
  const [uncertain, setUncertain] = useState<FactoryCommand>()
  const [receipt, setReceipt] = useState<FactoryReceipt>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const current = (cmd: FactoryCommand) => cmd.action !== 'propose' && cmd.expectedRevision === run.revision && cmd.planRevision === run.planRevision &&
    run.allowedActions.some(a => a.available && a.action === cmd.action && a.targetId === ('nodeId' in cmd ? cmd.nodeId : cmd.runId))
  const send = async (cmd: FactoryCommand) => {
    if (lock.current || !current(cmd)) return
    lock.current = true
    setDecision(undefined)
    setBusy(true)
    setReceipt(undefined)
    setError(undefined)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const result = await Promise.race([api.command(cmd), new Promise<never>((_, reject) => { timer = setTimeout(reject, 30000) })])
      if (!mounted.current) return
      if (result.workspaceId !== run.workspaceId || result.runId !== run.runId) throw Error()
      setReceipt(result)
      setUncertain(result.status === 'unknown' ? cmd : undefined)
      if (cmd.action === 'revise' && result.status === 'completed') saved()
    } catch (reason) {
      if (!mounted.current) return
      const code = reason instanceof Error && reason.message.match(/\b(STALE_REVISION|ACTION_DENIED|PROFILE_UNAVAILABLE|INVALID_PLAN|INDEPENDENT_REVIEW_REQUIRED|PERSONA_UNAVAILABLE|PROFILE_CHANGED|BRIEF_CHANGED|INVALID_EVIDENCE|STALE_OR_DENIED)\b/)?.[1]
      setError(code || undefined)
      setUncertain(code ? undefined : cmd)
    }
    finally {
      clearTimeout(timer)
      if (mounted.current) { lock.current = false; setBusy(false); reload() }
    }
  }
  const conflict = decision && !current(decision)
  const begin = (item: AllowedAction, command: FactoryCommand) => {
    const cmd = { ...command, requestId: crypto.randomUUID() }
    if (item.confirmationRequired || ['approve','start','push','create_pr','request_merge','cancel','request_correction','revise'].includes(item.action)) setDecision(cmd)
    else void send(cmd)
  }
  const blocked = receipt && receipt.revision > run.revision && receipt.status !== 'unknown'
  const priority = ['revise','approve','request_approval','request_correction','retry','resume','start','reconcile','push','create_pr','request_merge','pause']
  const choices = run.allowedActions.map(item => {
    const cmd = prepare(run,item,plan)
    const restricted = dirty && item.action !== 'revise' || (blocked || uncertain && current(uncertain)) && item.action !== 'reconcile'
    const target = item.targetId === run.runId ? undefined : run.nodes.find(n => n.id === item.targetId)
    return { item, disabled: busy || !cmd || Boolean(restricted), onSelect: () => { if (cmd) begin(item,cmd) },
      name: label(item.action) + (target && target.id !== selected ? ' · ' + target.label : '') }
  })
  const primary = !inspect && !(uncertain && current(uncertain)) ? priority.map(action => choices.find(c => c.item.action === action &&
    c.item.available && (action !== 'revise' || dirty) && (!selected || c.item.targetId === run.runId || c.item.targetId === selected)))
    .find(Boolean) : undefined
  const secondary: MenuEntry[] = choices.filter(c => c !== primary && (c.item.action !== 'revise' || dirty)).map(c => ({
    label:c.name, disabled:c.disabled, danger:c.item.action === 'cancel', onSelect:c.onSelect,
    hint:c.item.reasonCode ? label(c.item.reasonCode) : undefined
  }))
  return <div className={s.actions}>
    {inspect && <Button data-inspect="" variant="primary" size="md" icon={<FileSearch size={16}/>} onClick={inspect}>{t('factory.viewEvidence')}</Button>}
    {primary && <Button size="md" variant={primary.item.action==='pause' ? 'secondary' : 'primary'}
      disabled={primary.disabled} onClick={primary.onSelect}>{primary.name}</Button>}
    {!!secondary.length && <Menu align="end" items={secondary} trigger={<IconButton size="md"
      label={t('factory.moreRunActions')} icon={<Ellipsis size={18}/>}/>}/>}
    {!inspect && !primary && !busy && !uncertain && !dirty && !run.allowedActions.some(a=>a.available) &&
      ['blocked','interrupted','awaiting_approval'].includes(run.state) && !run.queue.reasonCode &&
      <small>{t('factory.checkTheCoordinatingSessionToContinue')}</small>}
    {primary?.item.reasonCode && <small>{label(primary.item.reasonCode)}</small>}
    <span role="status">{busy ? label('pending_confirmation') :
      receipt && receipt.revision >= run.revision && !(receipt.status === 'completed' && receipt.summary === 'approve' && run.queue.reasonCode === 'APPROVED') &&
        (receipt.status === 'completed' && receipt.summary === 'approve' ? t('factory.planApproved') :
          t('factory.actionReceipt') + ' · ' + label(receipt.summary) + ' · ' + label(receipt.status))}</span>
    {error && <span role="status">{label(error)}</span>}
    {uncertain && current(uncertain) && <span>{label('unknown')} {current(uncertain) && <Button size="sm" disabled={busy} onClick={() => void send(uncertain)}>{label('retry')}</Button>}</span>}
    {decision && <ConfirmDialog title={label(decision.action)} description={run.title + ' · ' + run.baseRef + ' · v' + run.planRevision + ' · ' + (run.candidateSha ?? run.baseSha)}
      confirmLabel={label(decision.action)} confirmDisabled={Boolean(conflict)} onConfirm={() => void send(decision)} onCancel={() => setDecision(undefined)}>
      {conflict ? t('factory.planChangedReviewAgain') :
        decision.action === 'request_correction' ? [decision.nodeId,decision.evidenceId,decision.candidateSha].join(' · ') :
        decision.action === 'approve' ? t('factory.planApprovalGrantsNoPushPR') :
        decision.action === 'revise' ? decision.plan.roles.map(r => {
          const before = run.roles.find(role => role.id === r.id)
          return (['agentProfileId','responsibility','deliverable'] as const).map(field =>
            before?.[field] !== r[field] && <p key={JSON.stringify([r.id,field])}>{r.id} · {label(field)} · {before?.[field]} → {r[field]}</p>)
        }) :
        decision.action === 'start' ? run.nodes.map(n => n.label).join(' → ') : label(decision.action)}
    </ConfirmDialog>}
  </div>
}
