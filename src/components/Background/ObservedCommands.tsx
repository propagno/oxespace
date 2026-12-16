import type { ResourceSnapshot } from '../../../shared/types/resources'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { redactSecrets } from '../../../shared/secrets'
import { formatDateTime } from '../../utils/formatTime'
import { useResources } from './useResources'
import type { ObservedCommand } from './commandObservations'

function CommandRow({ row, threadId, sample }: { row: ObservedCommand; threadId: string; sample?: ResourceSnapshot }) {
  const { t } = useTranslation('code')
  const [open, setOpen] = useState(false)
  const { launch, report, latest, external } = row
  const start = report?.start ?? launch.startedAt
  const at = latest.completedAt ?? latest.startedAt
  const matched = report?.state === 'running' && sample && sample.at >= report.start &&
    sample.groups.some(group => group.kind === 'agent' && group.threadId === threadId && group.pids.includes(report.pid))
  const label = !external ? 'activeCommand' : report ? report.state : launch.state === 'failed' ? 'launchFailed' : 'unknown'
  return <details className="bg-observed-command" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <strong>{external ? t('background.observed.external') : launch.name}{report && ' · PID ' + report.pid}</strong>
      <span data-failed={label === 'failed' || label === 'launchFailed' || undefined}>{t(`background.observed.${label}`)}</span>
      {at && <small>{t('background.observed.last', { time: formatDateTime(at) })}</small>}
    </summary>
    {open && <>
      {start && <small>{t('background.observed.start', { time: formatDateTime(start) })}</small>}
      {report?.finished && <small>{t('background.observed.end', { time: formatDateTime(report.finished) })}</small>}
      {matched && <small>{t('background.observed.sample', { time: formatDateTime(sample.at) })}</small>}
      <pre>{redactSecrets(launch.detail).slice(0, 2000)}{launch.detail.length > 2000 && '…'}</pre>
      {latest.output && <pre>{(latest.outputTruncated || latest.output.length > 2000) && '…'}{redactSecrets(latest.output).slice(-2000)}</pre>}
    </>}
  </details>
}

export function ObservedCommands({ rows, threadId }: { rows: ObservedCommand[]; threadId: string }) {
  const { t } = useTranslation('code')
  const { sample } = useResources()
  return <section className="bg-observed">
    <strong>{t('background.observed.title')}</strong>
    {rows.some(row => row.external) && <small>{t('background.observed.hint')}</small>}
    {rows.map(row => <CommandRow key={[threadId, row.launch.turnId, row.launch.id, row.launch.attempt, row.launch.startedAt, row.report?.pid].join(':')} row={row} sample={sample} threadId={threadId} />)}
  </section>
}
