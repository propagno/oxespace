import { backgroundRunning } from '../../../shared/threadBackground'
import { ChevronRight, Users } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { threadProductName } from '../../../shared/threadProviders'
import type { ThreadSnapshot } from '../../../shared/types/thread'
import { Button, Dialog, StatusSignal } from '../../ui'
import { formatLiveDuration, useLiveNow } from './liveClock'
import { parallelAgents, type ParallelAgent } from './parallelAgentModel'
import styles from './ParallelAgents.module.css'

export function ParallelAgents({ snapshot }: { snapshot: ThreadSnapshot }) {
  const { t } = useTranslation('thread')
  const [open, setOpen] = useState(false)
  const { thread } = snapshot
  const at = useLiveNow(false)
  const now = useLiveNow(open || backgroundRunning(thread, at))
  const rows = parallelAgents(snapshot, now)
  if (!rows.length) return null
  const active: ParallelAgent[] = []
  const history: ParallelAgent[] = []
  for (const row of rows) {
    if (['running', 'waiting', 'pending'].includes(row.status)) active.push(row)
    else history.push(row)
  }
  history.reverse()
  const label = t('agentRoster.summary', { active: active.length, total: rows.length })
  const primary = thread.status === 'approval' ? t('agentRoster.waiting') : thread.status === 'idle' ? t('agentRoster.idle') : t(`subagent.status.${thread.status}`)
  const renderAgent = (row: ParallelAgent) => {
    const state = row.status === 'waiting' ? t('agentRoster.waiting') : t(`subagent.state.${row.status}`)
    const end = row.ended ?? (row.status === 'running' ? now : undefined)
    return <details key={row.id} className={styles.row}>
      <summary>
        <ChevronRight size={14} aria-hidden="true" />
        <span className={styles.name}>{t('agentRoster.child', { number: row.number })}</span>
        <span className={styles.state}>
          <StatusSignal state={row.status === 'running' ? 'working' : row.status === 'completed' ? 'done' : row.status === 'failed' ? 'failed' : row.status === 'waiting' ? 'needs-you' : row.status === 'interrupted' ? 'interrupted' : 'waiting'} label={state} size={12} />
          {state}
        </span>
        {end !== undefined && row.started !== undefined && end >= row.started && <time>{formatLiveDuration(end - row.started)}</time>}
        {row.task && <span className={styles.preview}>{row.task}</span>}
      </summary>
      <div className={styles.details}>
        {row.task && <p>{row.task}</p>}
        <code>{t('subagent.taskId', { id: row.id })}</code>
        {row.parent && <code>{t('agentRoster.parent', { id: row.parent })}</code>}
      </div>
    </details>
  }
  return <>
    <Button size="sm" variant="ghost" className={styles.trigger} title={label} aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <Users size={14} aria-hidden="true" />{active.length}/{rows.length}
    </Button>
    {open && <Dialog size="md" title={t('agentRoster.title')} onClose={() => setOpen(false)}>
      <div className={styles.primary}><strong>{t('agentRoster.primary')} · {threadProductName(thread.provider)}</strong><span>{primary}</span></div>
      {active.length > 0 && <h3 className={styles.section}>{t('agentRoster.active', { count: active.length })}</h3>}
      {active.map(renderAgent)}
      {history.length > 0 && <details className={styles.history} open={!active.length || undefined}>
        <summary>{t('agentRoster.history', { count: history.length })}</summary>
        {history.map(renderAgent)}
      </details>}
    </Dialog>}
  </>
}
