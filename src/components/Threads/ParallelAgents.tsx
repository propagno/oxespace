import { backgroundRunning } from '../../../shared/threadBackground'
import { ChevronRight, Users } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { threadProductName } from '../../../shared/threadProviders'
import type { ThreadSnapshot } from '../../../shared/types/thread'
import { Button, Dialog, StatusSignal, type SignalState } from '../../ui'
import { formatLiveDuration, useLiveNow } from './liveClock'
import { indexAgents, parallelAgents, type ParallelAgent } from './parallelAgentModel'
import styles from './ParallelAgents.module.css'

const signals: Record<ParallelAgent['status'], SignalState> = {
  running: 'working', pending: 'waiting', waiting: 'needs-you', completed: 'done',
  failed: 'failed', interrupted: 'interrupted', closed: 'done', unknown: 'unconfirmed', 'not-found': 'unconfirmed'
}

export function ParallelAgents({ snapshot }: { snapshot: ThreadSnapshot }) {
  const { t } = useTranslation('thread')
  const [open, setOpen] = useState(false)
  const { thread } = snapshot
  const hasChildren = indexAgents(snapshot.events).size > 0
  const at = useLiveNow(false)
  const now = useLiveNow(hasChildren && (open || thread.status === 'running' || thread.status === 'approval' || backgroundRunning(thread, at)))
  const rows = parallelAgents(snapshot, now)
  if (!rows.length) return null
  const waiting: ParallelAgent[] = []
  const active: ParallelAgent[] = []
  const history: ParallelAgent[] = []
  for (const row of rows) {
    if (row.status === 'waiting') waiting.push(row)
    else if (row.status === 'running' || row.status === 'pending') active.push(row)
    else history.push(row)
  }
  history.reverse()
  const count = waiting.length + active.length
  const summary = t('agentRoster.summary', { active: count, total: rows.length })
  const label = waiting.length ? `${summary} · ${t('agentRoster.waiting')} (${waiting.length})` : summary
  const primary = thread.status === 'approval' ? t('agentRoster.waiting') : thread.status === 'idle' ? t('agentRoster.idle') : t(`subagent.status.${thread.status}`)
  const renderAgent = (row: ParallelAgent) => {
    const state = row.status === 'waiting' ? t('agentRoster.waiting') : t(`subagent.state.${row.status}`)
    const end = row.ended ?? (row.status === 'running' ? now : undefined)
    return <details key={row.id} className={styles.row}>
      <summary>
        <ChevronRight size={14} aria-hidden="true" />
        <span className={styles.name}>{t('agentRoster.child', { number: row.number })}</span>
        <span className={styles.state}>
          <span aria-hidden="true"><StatusSignal state={signals[row.status]} label={state} size={12} /></span>
          {state}
        </span>
        {end !== undefined && row.started !== undefined && end >= row.started && <time>{formatLiveDuration(end - row.started)}</time>}
        {row.task && <span className={styles.preview} aria-hidden="true">{row.task}</span>}
      </summary>
      <div className={styles.details}>
        {row.task && <p>{row.task}</p>}
        <code>{t('subagent.taskId', { id: row.id })}</code>
        {row.parent && <code>{t('agentRoster.parent', { id: row.parent })}</code>}
      </div>
    </details>
  }
  return <>
    <Button size="sm" variant="secondary" className={styles.trigger} title={label} aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <Users size={14} aria-hidden="true" />{count}/{rows.length}
      {waiting.length > 0 && <StatusSignal state="needs-you" label={t('agentRoster.waiting')} size={12} />}
    </Button>
    {open && <Dialog size="md" title={t('agentRoster.title')} onClose={() => setOpen(false)}>
      <div className={styles.primary}><strong>{t('agentRoster.primary')} · {threadProductName(thread.provider)}</strong><span>{primary}</span></div>
      {waiting.length > 0 && <h3 className={styles.section}>{t('agentRoster.waiting')} ({waiting.length})</h3>}
      {waiting.map(renderAgent)}
      {active.length > 0 && <h3 className={styles.section}>{t('agentRoster.active', { count: active.length })}</h3>}
      {active.map(renderAgent)}
      {history.length > 0 && <details className={styles.history} open={!count || undefined}>
        <summary>{t('agentRoster.history', { count: history.length })}</summary>
        {history.map(renderAgent)}
      </details>}
    </Dialog>}
  </>
}
