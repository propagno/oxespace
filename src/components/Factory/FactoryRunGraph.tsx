import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import type { FactoryNode, FactorySnapshot } from '../../../shared/types/factory'
import { Button, Card, StatusSignal } from '../../ui'
import { Boxes, Braces, ClipboardCheck, GitBranch, GitMerge, GitPullRequest, ListChecks, UploadCloud, Workflow } from 'lucide-react'
import { levels } from './levels'
import { useCopy } from './labels'
import s from './Factory.module.css'

function connections(root: HTMLDivElement) {
  const cards = [...root.querySelectorAll<HTMLElement>('[data-node]')]
  const svg = root.querySelector('svg[data-links]')!
  const draw = () => {
    const { left, top } = root.getBoundingClientRect()
    const ports = new Map(cards.map(card => [card.dataset.node, card.getBoundingClientRect()]))
    const paths = [...svg.querySelectorAll('path')].map(path => {
      const a = ports.get(path.dataset.from)
      const b = ports.get(path.dataset.to)
      if (!a || !b || !a.width || !b.width) return ''
      if (a.left === b.left) {
        const x = a.left - left + a.width / 2
        return 'M' + x + ' ' + (a.bottom - top) + ' V' + (b.top - top)
      }
      const x = (a.right + b.left) / 2 - left
      const y = a.top + a.height / 2 - top
      const end = b.top + b.height / 2 - top
      const bend = Math.min(Math.abs(end-y)/2, Math.max(0,(b.left-a.right)/3), 9)
      const dy = Math.sign(end-y)*bend
      return ['M',a.right-left,y,'H',x-bend,'Q',x,y,x,y+dy,'V',end-dy,'Q',x,end,x+bend,end,'H',b.left-left].join(' ')
    })
    svg.querySelectorAll('path').forEach((p,i) => p.setAttribute('d', paths[i]))
  }
  let frame = 0
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(draw)
  })
  for (const el of [root,...cards]) observer.observe(el)
  draw()
  return () => { observer.disconnect(); cancelAnimationFrame(frame) }
}

const phase = { isolate: 0, implement: 1, integrate: 1, check: 2, review: 2, gate: 3, push: 4, pr: 4, ci: 4, merge: 4 }
const icons = { isolate:GitBranch, implement:Braces, integrate:Boxes, check:ListChecks, review:ClipboardCheck,
  gate:Workflow, push:UploadCloud, pr:GitPullRequest, ci:Workflow, merge:GitMerge }

// Bridge snapshots are cloned. Keep unchanged card content stable across revisions.
const StepContent = memo(function StepContent({kind,title,state,status,owner,score,dependencies,gateLabel,inspectLabel}: {
  kind: FactoryNode['kind']; title:string; state:string; status:string; owner?:string
  score?:string; dependencies:string; gateLabel:string; inspectLabel?:string
}) {
  const Icon = icons[kind]
  const signal = state==='passed' ? 'done' : state==='blocked' ? 'needs-you' : state==='failed' ? 'failed'
    : state==='running' ? 'working' : 'waiting'
  return <>
    {score && <span className={s.hidden}>{gateLabel} ·</span>}{' '}
    {score ? <strong className={s.gate}>{score}</strong> : <b><Icon size={15} aria-hidden="true"/>{title}</b>}{' '}
    <span className={s.state}><span aria-hidden="true" className={s.signal}>
      <StatusSignal state={signal} label={title} size={13}/>
    </span> {status}</span>{' '}
    {!score && owner !== title && <small>{owner}</small>}{' '}
    {dependencies && <span className={s.sr}>{dependencies}</span>}{' '}
    {inspectLabel && <span className={s.hidden}>{inspectLabel}</span>}
  </>
})

export const FactoryRunGraph = memo(function FactoryRunGraph({ run, selected, choose, failures }: {
  run: FactorySnapshot; selected?: string; choose: (id: string) => void
  failures?(ids:string[]):void
}) {
  const { t, label } = useCopy()
  const ref = useRef<HTMLDivElement>(null)
  const topology = JSON.stringify(run.nodes.map(({ id, kind, dependsOn, codeDependencies }) => ({ id, kind, dependsOn, codeDependencies })))
  const columns = useMemo(() => {
    const ranks = levels(JSON.parse(topology) as Pick<FactoryNode,'kind'|'id'|'dependsOn'>[])
    const groups: string[][] = []
    let previous = -1
    for (const rank of ranks) {
      const group = phase[rank[0].kind]
      if (group !== previous || rank.length > 1 || groups.at(-1)?.length !== 1 && group !== 4) groups.push([])
      groups.at(-1)!.push(...rank.map(n => n.id))
      previous = group
    }
    return groups
  }, [topology])
  useLayoutEffect(() => {
    if (ref.current && typeof ResizeObserver !== 'undefined') return connections(ref.current)
  }, [columns])
  const byId = new Map(run.nodes.map(n => [n.id,n]))
  const headings = [t('factory.isolate'),t('factory.build'),t('factory.phaseCheck'),t('factory.localGate'),t('factory.deliver')]
  const cursor = useRef<string | undefined>(undefined)
  const issues = run.nodes.filter(node => {
    const state = run.gates.find(gate => gate.id === node.id)?.state ?? node.state
    return state === 'failed' || state === 'blocked'
  })
  const locateNext = () => {
    const index = issues.findIndex(node => node.id === (selected ?? cursor.current))
    const next = issues[(index + 1) % issues.length]
    cursor.current = next.id
    choose(next.id)
    const target = [...(ref.current?.querySelectorAll<HTMLElement>('[data-node]') ?? [])].find(el => el.dataset.node === next.id)
    const group = target?.closest('details')
    if (group) group.open = true
    target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }
  if (!columns.length) return <p>{t('factory.flowUnavailable')}</p>
  return <>
    {issues.length > 0 && <Button size="sm" variant="ghost" onClick={locateNext}>
      {t('factory.nextIssue', { total: issues.length })}
    </Button>}
    <div className={s.scroll}><div className={s.graph} ref={ref}>
      <svg data-links="" aria-hidden="true">{run.nodes.flatMap(n => n.dependsOn.map(id =>
        <path key={JSON.stringify([id,n.id])} data-from={id} data-to={n.id} data-state={byId.get(id)?.state} strokeDasharray={n.codeDependencies?.includes(id) ? undefined : '4 3'} />))}</svg>
      {columns.map(ids => {
        const stage = phase[byId.get(ids[0])!.kind]
        return <details key={ids[0]} open className={s.column} data-stage={stage}>
        <summary>{stage !== 3 && <span>0{stage === 4 ? 4 : stage+1}</span>}{headings[stage]}</summary>
        <div>{ids.map(id => {
          const node = byId.get(id)!
          const gate = run.gates.find(g => g.id === id)
          const state = gate?.state ?? node.state
          const role = run.roles.find(r=>r.id===node.roleId)
          const owner = node.kind==='isolate' ? run.baseRef + ' · ' + run.baseSha.slice(0,7) : role?.purpose ?? node.roleId
          const failed = gate?.requirementIds.filter(k => byId.get(k)?.state === 'failed') ?? []
          const dependencies = node.dependsOn.map(k => (node.codeDependencies?.includes(k) ? t('factory.code') : t('factory.control')) + ' · ' + (byId.get(k)?.label ?? k))
          return <Card interactive padding="sm" key={id} data-node={id} data-state={state} aria-pressed={id === selected}
            onClick={() => failed.length > 1 && failures ? failures(failed) : choose(failed[0] ?? id)}>
            <StepContent kind={node.kind} title={node.label} state={state} status={label(state)} owner={owner}
              gateLabel={headings[3]} score={gate && gate.approved + '/' + gate.required}
              dependencies={dependencies.length ? t('factory.dependencies') + ' · ' + dependencies.join(', ') : ''} inspectLabel={failed.length ? t('factory.viewEvidence') : undefined}/>
          </Card>
        })}</div>
      </details>})}
    </div></div>
    <div className={s.legend}><span>{t('factory.code')}</span><span>{t('factory.control')}</span></div>
  </>
})
