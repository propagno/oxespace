import { Users } from 'lucide-react'
import { useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { ThreadSnapshot } from '../../../shared/types/thread'
import { Button, Dialog } from '../../ui'
import { formatLiveDuration, useLiveNow } from './liveClock'
import { parallelAgents } from './parallelAgentModel'
import styles from './ParallelAgents.module.css'

export function ParallelAgents({ snapshot }: { snapshot: ThreadSnapshot }): ReactElement | null {
  const { t } = useTranslation('thread')
  const [open, setOpen] = useState(false)
  const thread = snapshot.thread
  const main = thread.status === 'running'
  const now = useLiveNow(Boolean(thread.background?.running || open))
  const rows = useMemo(() => parallelAgents(snapshot, now), [snapshot, now])
  const active = rows.filter(r => r.status === 'running')
  const waiting = rows.some(r => r.status === 'waiting' || r.status === 'pending')
  if (!open && !active.length && !waiting) return null
  const label = t('agentRoster.summary', { main: Number(main), children: active.length })
  return <>
    <Button size="sm" variant="ghost" className={styles.trigger} type="button" title={label} aria-label={label} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Users size={14} aria-hidden="true" />{Number(main)} + {active.length}{waiting && ' …'}
    </Button>
    {open && <Dialog size="md" title={t('agentRoster.title')} description={label} onClose={() => setOpen(false)}>
      <div className={styles.panel}>
        <strong>{t('agentRoster.primary')} · {thread.provider} · {main ? t('subagent.state.running') : thread.status === 'approval' ? t('agentRoster.waiting') : t('agentRoster.idle')}</strong>
        {rows.slice().reverse().sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running')).map(row =>
          <div key={row.id} className={styles.row}>
            <strong>{row.task || row.id}</strong>
            <span>{row.status === 'waiting' ? t('agentRoster.waiting') : t(`subagent.state.${row.status}`)}
              {row.started && (row.ended || row.status === 'running') ? ' · ' + formatLiveDuration((row.ended ?? now) - row.started) : ''}
            </span>
            <small>{row.task && row.id}{row.parent && ' · ' + t('agentRoster.parent', { id: row.parent })}</small>
          </div>)}
        <p>{t('agentRoster.scope')}</p>
      </div>
    </Dialog>}
  </>
}
