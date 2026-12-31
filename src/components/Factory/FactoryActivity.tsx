import { useEffect, useState } from 'react'
import type { FactoryApi, FactoryEvent, FactorySnapshot } from '../../../shared/types/factory'
import { Button, copyText } from '../../ui'
import { useCopy } from './labels'
import s from './Factory.module.css'

function Operation({ id }: { id: string }) {
  const { t } = useCopy()
  const [open, setOpen] = useState(false)
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('factory.operation')}</summary>
    {open && <Button size="sm" variant="ghost" aria-label={t('factory.operationId') + ' ' + id}
      onClick={() => void copyText(id)}>{id}</Button>}
  </details>
}

export function FactoryActivity({ api, run }: { api: FactoryApi; run: FactorySnapshot }) {
  const { t, date, label } = useCopy()
  const { workspaceId, runId } = run
  const [rows, setRows] = useState<FactoryEvent[]>([])
  const [kind, filter] = useState('')
  const [origin, by] = useState('')
  const [page, changePage] = useState<{cursor?: string; revision: number}>({ revision: run.revision })
  const [next, more] = useState<string>()
  const [state, set] = useState('loading')
  const read = (target: typeof page) => {
    set('loading')
    changePage(target)
  }
  useEffect(() => {
    let closed = false
    api.events({ workspaceId, runId, cursor: page.cursor, limit: 50 }).then(result => {
      if (closed) return
      if (result.resyncRequired) { set('expired'); return }
      const valid = result.items.filter(e => e.workspaceId === workspaceId && e.runId === runId)
      setRows(prev => [...new Map([...(page.cursor ? prev : []), ...valid].map(e => [e.cursor,e])).values()])
      more(result.nextCursor)
      set('ready')
    }).catch(() => { if (!closed) set('error') })
    return () => { closed = true }
  }, [api, workspaceId, runId, page])
  const visible = rows.filter(e => (!kind || kind === e.kind) && (!origin || origin === e.origin))
  return <>
    <div className={s.row}>
      <select aria-label={t('factory.type')} value={kind} onChange={e => filter(e.target.value)}>
        <option value="">{t('factory.allTypes')}</option>
        {[...new Set(rows.map(e => e.kind))].map(k => <option key={k}>{k}</option>)}
      </select>
      <select aria-label={t('factory.origin')} value={origin} onChange={e => by(e.target.value)}>
        <option value="">{t('factory.allOrigins')}</option>
        {['main','session','user'].map(k => <option value={k} key={k}>{label(k)}</option>)}
      </select>
      {(run.revision > page.revision || state === 'expired') && <Button size="sm" onClick={() => read({ revision: run.revision })}>{t('factory.refreshHistory')}</Button>}
    </div>
    {state === 'ready' && !visible.length && <p>{t('factory.noEventsInThisSelection')}</p>}
    {visible.map(e =>
      <div key={e.cursor}>
        <p className={s.event}><small>{date(e.at)} · v{e.planRevision} · {label(e.origin)} · {e.kind}</small><br/>{e.summary}</p>
        {e.operationId && <Operation id={e.operationId}/>}
      </div>)}
    {state === 'loading' && '…'}
    {state === 'error' && <Button size="sm" onClick={() => read({ ...page })}>{label('retry')}</Button>}
    {state === 'ready' && next && <Button size="sm" onClick={() => read({ ...page, cursor: next })}>{t('factory.moreEvents')}</Button>}
  </>
}
