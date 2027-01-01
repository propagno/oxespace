import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FactoryApi, FactoryProject, FactorySnapshot } from '../../../shared/types/factory'
import { revisionPlan, updateDraft, type Draft } from './proposal'
import { BrandMark, Button, Card, Dialog, ErrorState, Splitter } from '../../ui'
import { Activity, Blocks, Clock3, FileCheck2, GitBranch, ListOrdered, Users, Workflow } from 'lucide-react'
import { useWorkspaceStore } from '../../store/workspace.store'
import { useRuns } from './client'
import { deliveryStage, useCopy } from './labels'
import { FactoryRunGraph } from './FactoryRunGraph'
import { useFactoryActions } from './FactoryActions'
import { FactoryActivity } from './FactoryActivity'
import { FactoryProof, PreviousProofs } from './FactoryProof'
import { FactoryTemplate } from './FactoryTemplate'
import { Delivery, FactoryInspector, FactoryProposal } from './FactoryDetails'
import s from './Factory.module.css'

type Props = { api?: FactoryApi; initial: string; initialRoot?: string; initialRun?: string; close(): void; returnFocusTo?: () => HTMLElement | null }
export default function FactorySurface(props: Props) {
  const { api, initial, initialRoot } = props
  const [catalog, setCatalog] = useState<FactoryProject[]>()
  const [failed, fail] = useState(false)
  useEffect(() => {
    if (!api?.projects) return
    let stopped = false
    api.projects().then(items => { if (!stopped) setCatalog(items) }, () => { if (!stopped) fail(true) })
    return () => { stopped = true }
  }, [api])
  // A trusted notification already identifies the exact run. Never remap it to another scope.
  if (props.initialRun || !api?.projects) return <ProjectSurface {...props} catalog={catalog} />
  if (failed) return <ProjectSurface {...props} api={undefined} initial="" catalog={[]} />
  if (!catalog) return <span role="status">…</span>
  const match = catalog.find(item => (!initialRoot || item.rootPath === initialRoot) &&
    (item.workspaceId === initial || item.chatWorkspaceId === initial || item.codeId === initial))
  return <ProjectSurface {...props} catalog={catalog} initial={match?.workspaceId ?? ''} />
}

function ProjectSurface({ api, initial, initialRun, close, returnFocusTo, catalog }: Props & { catalog?: FactoryProject[] }) {
  const { t } = useCopy()
  const [workspace, select] = useState(initial)
  const [id, open] = useState<string | undefined>(initialRun)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const draftKey = JSON.stringify([workspace, id])
  const setDraft = (draft?: Draft) => setDrafts(previous => {
    const next = { ...previous }
    if (draft) next[draftKey] = draft
    else delete next[draftKey]
    return next
  })
  const [selected, choose] = useState<string>()
  const [queueOpen, setQueueOpen] = useState(false)
  const workspaces = useWorkspaceStore(state => state.workspaces)
  const options = catalog ? new Map(catalog.map(p => [p.workspaceId, p.name])) : new Map(workspaces.map(w => [w.id,w.name]))
  if (initial && !options.has(initial)) options.set(initial,initial)
  const previous = useRef<HTMLElement | null>(null)
  const surface = useRef<HTMLDivElement>(null)
  const restoring = useRef(false)
  const back = () => { restoring.current = true; choose(undefined) }
  useLayoutEffect(() => {
    if (selected && previous.current && !previous.current.isConnected) {
      surface.current?.querySelector<HTMLElement>('aside button')?.focus()
    } else if (!selected && restoring.current) {
      restoring.current = false
      const target = previous.current
      if (target?.isConnected) target.focus()
      else surface.current?.querySelector<HTMLElement>('[data-inspect]')?.focus()
    }
  }, [selected])
  return <Dialog size="xl" expandable title={<span className={s.brand}><BrandMark size={21}/>{t('factory.name')}</span>} onClose={close} returnFocusTo={returnFocusTo}
    onEscapeKeyDown={e => { if (selected) { e.preventDefault(); back() } }}>
    <div ref={surface} className={s.surface}>
      <div className={s.trail}>
        <Blocks size={15} aria-hidden="true"/>
        <select aria-label={t('factory.project')} value={workspace} onChange={e => { select(e.target.value); open(undefined); choose(undefined) }}>
          <option value="">{t('factory.chooseProject')}</option>
          {[...options].map(([key,name]) => key && <option key={key} value={key}>{name}</option>)}
        </select>
        {id && <Button size="sm" variant="ghost" icon={<ListOrdered size={16}/>} onClick={() => setQueueOpen(true)}>{t('factory.runQueue')}</Button>}
      </div>
      {queueOpen && api && <Dialog size="md" title={t('factory.runQueue')} onClose={() => setQueueOpen(false)}>
        <div className={s.sheet}><Runs api={api} workspace={workspace} activeId={id}
          open={value => { if (value!==id) {open(value); choose(undefined)}; setQueueOpen(false) }}
          close={close} choose={choose} back={back} setDraft={setDraft}/></div>
      </Dialog>}
      {!api ? <p>{t('factory.factoryUnavailableReconnectTheOriginalSession')}</p> :
        workspace && <Runs key={JSON.stringify([workspace,id])} api={api} workspace={workspace} id={id} open={open} close={close}
          draft={drafts[draftKey]} setDraft={setDraft} selected={selected} choose={value => { previous.current = document.activeElement as HTMLElement; choose(value) }} back={back} />}
    </div>
  </Dialog>
}

type Detail = { draft?: Draft; setDraft(draft?: Draft): void; api: FactoryApi; close(): void; selected?: string; choose(id:string): void; back(): void }

function status(run: FactorySnapshot) {
  return run.state === 'merged' && (run.delivery?.merge !== 'merged' || !run.delivery.mergeSha) ? 'unknown' : run.state
}

function Runs({ workspace, id, open, activeId, ...props }: Detail & { workspace:string; id?:string; activeId?:string; open(id:string):void }) {
  const { items, reload } = useRuns(props.api,workspace,id)
  const { label, t } = useCopy()
  if (items === undefined) return <p role="status">{t('factory.loading')}</p>
  if (!items) return <ErrorState compact title={label('unknown')} onRetry={reload} retryLabel={label('retry')}/>
  if (!items.length) return <p>{t('factory.noRunsInThisProjectAsk')}</p>
  if (id) return <Run {...props} run={items[0]} reload={reload} />
  const actionName = (run: FactorySnapshot) => {
    const verb = run.state === 'proposed' ? t('factory.reviewPlan') : t('factory.track')
    const peers = items.filter(item => (item.state === 'proposed') === (run.state === 'proposed'))
    if (peers.length === 1) return verb
    const duplicates = peers.filter(item => item.title === run.title)
    if (duplicates.length === 1) return verb + ' · ' + run.title
    const suffix = run.runId.slice(-8)
    const duplicateSuffix = duplicates.some(item => item !== run && item.runId.endsWith(suffix))
    return verb + ' · ' + run.title + ' · ' + (duplicateSuffix ? run.runId : suffix)
  }
  return <div className={s.stack}>
    <header className={s.runSummary}><b>{t('factory.runs')}</b>{['running','queued','blocked','merged'].map(k =>
      <span className={s.badge} key={k}>{label(k)} · {items.filter(r => status(r) === k).length}</span>)}</header>
    {items.map(r => <Card key={r.runId} aria-current={r.runId === activeId} className={s.runCard}>
      <div className={s.row}><b>{r.title}</b><span className={s.badge} data-tone={deliveryStage(r)}>{label(deliveryStage(r))}</span> {r.baseRef} · v{r.planRevision}
        <Button size="sm" aria-label={actionName(r)} onClick={() => open(r.runId)}>{r.state === 'proposed' ? t('factory.reviewPlan') : t('factory.track')}</Button>
      </div>
      <p>{r.roles.map(role => role.purpose).join(' · ')} · {r.nodes.filter(n => ['check','review'].includes(n.kind)).length} {t('factory.checks')}</p>
      {r.queue.reasonCode && label(r.queue.reasonCode) !== label(deliveryStage(r)) && label(r.queue.reasonCode)}
    </Card>)}
  </div>
}

function Run({ run, api, reload, selected, choose, back, close, draft, setDraft }: Detail & { run:FactorySnapshot; reload():void }) {
  const { t, label, date } = useCopy()
  const [tab, show] = useState(run.state === 'proposed' ? 1 : 0)
  const [width, resize] = useState(282)
  const [compact, setCompact] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const [filter, setFilter] = useState<string[]>()
  useEffect(() => {
    const root = container.current
    if (!root || !globalThis.ResizeObserver) return
    const observer = new ResizeObserver(entries => {
      const available = entries[0]?.contentRect.width
      if (available) setCompact(available < 950)
    })
    observer.observe(root)
    return () => observer.disconnect()
  }, [])
  const edits = draft?.edits ?? []
  const conflict = draft && run.revision !== draft.revision
  const node = run.nodes.find(n => n.id === selected)
  const { title, baseRef, baseSha, queue } = run
  const plan = revisionPlan(run,draft)
  const failures = run.nodes.filter(n => n.state==='failed')
  const failed = failures[0]
  const failedRole = failed && run.roles.find(r=>r.id===failed.roleId)
  const showFailures = (ids:string[]) => { setFilter(ids); show(2) }
  const blocked = failed && node?.state !== 'failed' && tab !== 2 && !draft
  const inspect = blocked ? () => failures.length>1 ? showFailures(failures.map(n=>n.id)) : choose(failed.id) : undefined
  const tabs = [t('factory.flow'),t('factory.team'),t('factory.evidence'),t('factory.activity')]
  const reason = queue.reasonCode ?? run.delivery?.reasonCode
  const stage = deliveryStage(run)
  const remote = run.state === 'awaiting_merge' || run.state === 'merged'
  const guidance = stage === 'unknown' ? t('factory.checkRemote')
    : stage === 'CI_PENDING' ? t('factory.waitChecks') : undefined
  const context = <div className={s.context}>
      <span title={baseSha}><GitBranch size={14}/>{baseRef} · {baseSha.slice(0,8)}</span>
      <span>{t('factory.plan')} v{run.planRevision}</span>
      <span><Clock3 size={14}/>{date(run.lastEventAt)}</span>
      <span>{t('factory.tasks')} · {queue.active} {label('running').toLocaleLowerCase()} · {queue.waiting} {label('waiting').toLocaleLowerCase()}</span>
    </div>
  const actions = useFactoryActions({run,api,reload,plan,dirty:!!draft,selected,inspect,saved:() => setDraft(undefined)})
  return <>
    <div className={s.hero}>
      <h2>{title}</h2>
      {!(compact && node) && actions}
    </div>
    <div className={s.meta} data-remote={remote} aria-live="polite" aria-atomic="true">
      <span className={s.badge} data-tone={stage}>{label(stage)}</span>
      {stage === 'merged' && <b>{baseRef} · {run.delivery?.mergeSha?.slice(0,9)}</b>}
      {guidance && <span>{guidance}</span>}
      {failed && <b>{failed.label}{failedRole && failedRole.purpose !== failed.label && ' · ' + failedRole.purpose}</b>}
      {reason && label(reason) !== label(stage) && <span>
        {reason === 'APPROVED' && !compact && stage === 'paused' ? t('factory.planApproved') : label(reason)}
      </span>}
      {failures.length>1 && <span>{failures.length} {t('factory.failures')}</span>}
    </div>
    {draft && <div className={s.changes}>
      {conflict && <p>{t('factory.revisionChangedDraftPreserved')}</p>}
      {edits.map(e => <p key={JSON.stringify([e.id,e.field])}>{e.id} · {label(e.field)} · {e.before} → {e.value}</p>)}
      {conflict && <Button size="sm" onClick={() => setDraft(edits.reduce<Draft | undefined>(
        (previous,e) => updateDraft(run,previous,e.id,e.field,e.value),undefined))}>{t('factory.reapplyToCurrentVersion')}</Button>}
      <Button size="sm" onClick={() => setDraft(undefined)}>{t('factory.discard')}</Button>
    </div>}
    {compact && (run.state==='proposed' || run.state==='awaiting_approval') &&
      <div className={s.context}>{t('factory.isolatedWrite')} · {run.roles.filter(r=>r.mode==='isolated-write').map(r=>r.purpose).join(', ') || '—'} · {t('factory.humanMerge')}</div>}
    {compact ? <details className={s.disclosure}>
      <summary>{t('factory.runContext')} · v{run.planRevision} · {baseRef}</summary>
      {context}
    </details> : context}
    <nav className={s.tabs} aria-label={t('factory.name')}>{tabs.map((name,i) => {
      const Icon = [Workflow,Users,FileCheck2,Activity][i]
      return <Button key={name} size="sm" aria-pressed={tab === i} variant="ghost" icon={<Icon size={16}/>}
        onClick={() => {setFilter(undefined); show(i)}}>{name}</Button>
    })}</nav>
    <div className={s.body} ref={container}>
      <div className={s.main}>
        {tab === 0 && <>
          <FactoryRunGraph run={run} selected={selected} choose={choose} failures={showFailures}/>
          <Delivery run={run}/>
        </>}
        {tab === 1 && <>
          <FactoryProposal run={run} edits={edits}
            edit={(id,field,value) => setDraft(updateDraft(run,draft,id,field,value))}/>
          <FactoryTemplate key={run.revision} run={run} api={api} dirty={!!draft}/>
        </>}
        {tab === 2 && <>
          {filter && <Button size="sm" onClick={() => setFilter(undefined)}>{t('factory.showAllRequirements')}</Button>}
          {run.gates.map(g => <Card key={g.id}>
            <b>{g.id} · {g.approved}/{g.required} · {label(g.state)} · {g.candidateSha?.slice(0,9)}</b>
            <p>{g.reasons.map(label).join(', ')} {g.ownerId}</p>
            {run.nodes.filter(n => g.requirementIds.includes(n.id) && (!filter || filter.includes(n.id))).map(n => <div key={n.id} className={s.proofRow}>
              <Button size="sm" onClick={() => choose(n.id)}>{n.label} · {label(n.state)}</Button>
              <FactoryProof run={run} node={n}/>
            </div>)}
          </Card>)}
          <PreviousProofs run={run}/>
        </>}
        {tab === 3 && <FactoryActivity api={api} run={run}/>}
      </div>
      {!compact && <Splitter orientation="vertical" className={s.split} label={t('factory.details')} value={width} min={260} max={420} defaultValue={282} after onChange={resize}/>}
      {compact && node ? <Dialog size="md" title={node.label} onClose={back}>
        <div className={s.sheet}><FactoryInspector run={run} node={node} back={back} close={close} sheet actions={actions}/></div>
      </Dialog> : <aside className={s.side} style={{ width }} data-selected={!!node}>
        <FactoryInspector run={run} node={node} back={back} close={close}/>
      </aside>}
    </div>
  </>
}
