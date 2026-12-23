import { useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useThreadStore } from '../../store/thread.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { useBackgroundStore } from '../../store/background.store'
import { Button, ConfirmDialog, ErrorState } from '../../ui'
import { cpu, memory, rate, refreshResources, resourceAlert, useResources } from './useResources'
import { providerTotals } from './providerTotals'
import styles from './Resources.module.css'

export function ResourcePanel(): ReactElement {
  const { t } = useTranslation('code')
  const state = useResources()
  const { sample, failed, history } = state
  const [minutes, setMinutes] = useState(5)
  const [job, setJob] = useState<string | null>(null)
  const [stopFailed, setStopFailed] = useState(false)
  const threads = useThreadStore(s => s.threads)
  const workspaces = useWorkspaceStore(s => s.workspaces)
  const jobs = useBackgroundStore(s => s.jobsByWorkspace)
  const threadById = useMemo(() => new Map(threads.map(thread => [thread.id, thread])), [threads])
  const providers = useMemo(() => providerTotals(sample?.groups ?? []), [sample])
  if (!sample) return <p role="status">{t(failed ? 'resources.failed' : 'resources.loading')}</p>
  const rows = sample.groups.map(group => {
    const thread = group.threadId ? threadById.get(group.threadId) : undefined
    const workspace = workspaces.find(item => item.id === (group.workspaceId ?? thread?.workspaceId)
      || (group.paneId && item.panes.some(pane => pane.id === group.paneId)))
    return { group, thread, workspace }
  })
  const projects = new Map<string, { name: string; memory: number; cpu: number }>()
  for (const { group, workspace } of rows) {
    if (!workspace) continue
    const entry = projects.get(workspace.id) ?? { name: workspace.name, memory: 0, cpu: 0 }
    entry.cpu += group.cpuPercent
    entry.memory += group.memoryBytes
    projects.set(workspace.id, entry)
  }
  const span = minutes * 60000
  const recent = history.filter(p => p.at >= sample.at - span && p.partial === sample.partial)
  const peaks = recent.reduce((max, p) => ({ cpu: Math.max(max.cpu, p.cpu), memory: Math.max(max.memory, p.memory) }), { cpu: 0, memory: 0 })
  const alert = resourceAlert(state)
  const ready = !sample.warming
  const unattached = rows.filter(row => row.group.detachedTerminal)
  const renderGroup = ({ group, thread, workspace }: typeof rows[number]): ReactElement => {
    const local = group.workspaceId && group.jobId ? jobs[group.workspaceId]?.find(item => item.id === group.jobId) : null
    const label = [group.provider || t(`resources.kinds.${group.kind}`), group.detachedTerminal && 'PID ' + group.rootPid, workspace?.name, thread?.title, local?.label].filter(Boolean).join(' · ')
    return <details key={group.rootPid} className={styles.row}>
      <summary>
        <strong>{label}</strong>
        <span>{group.processes} {group.detachedTerminal ? t(group.processes === 1 ? 'resources.process' : 'resources.processes') : 'PID'} · {ready ? cpu(group) : '…'} · {memory(group.memoryBytes)}</span>
      </summary>
      {group.detachedTerminal?.startedAt && <p>{t('resources.terminalStart')} · {new Date(group.detachedTerminal.startedAt).toLocaleString()}</p>}
      {group.idleReason && <p>{t('resources.idleSession')} · {t(`resources.idleReason.${group.idleReason}`)}</p>}
      <p>PID {group.pids.join(', ')}</p>
      {!sample.partial && !group.pids.includes(group.rootPid) && <p>{t('resources.missingRoot')}</p>}
      {group.pssProcesses !== undefined && <p>{t('resources.pss')} · {group.pssBytes === undefined ? '—' : memory(group.pssBytes)}
        {' · '}{group.pssProcesses}/{group.processes} PID
        {group.swapPssBytes !== undefined && <> · {t('resources.swapPss')} {memory(group.swapPssBytes)}</>}</p>}
      {group.privateResidentBytes !== undefined && <p>{t('resources.privateRam')} · {memory(group.privateResidentBytes)}</p>}
      {group.privateCommitBytes !== undefined && <p>{t('resources.privateCommit')} · {memory(group.privateCommitBytes)}</p>}
      {sample.ioAvailable && <p>↓ {rate(group.readBps)} · ↑ {rate(group.writeBps)}</p>}
      {local?.status === 'running' && <Button size="sm" variant="ghost" onClick={() => setJob(local.id)}>{t('resources.stop')}</Button>}
    </details>
  }
  return <section className={styles.panel} aria-label={t('resources.title')}>
    <header className={styles.line}>
      <strong>{sample.processes} {t('resources.processes')}</strong>
      <span>{new Date(sample.at).toLocaleTimeString()}</span>
    </header>
    {sample.partial && <p role="status">{t('resources.partial')}</p>}
    {alert && <p className={styles.warning} role="status">{t(alert === 'low' ? 'resources.low' : 'resources.high')}</p>}
    <div className={styles.metrics}>
      <span>{t('resources.cpu')} <b>{ready ? cpu(sample) : '…'}</b></span>
      <span>{t('resources.ram')} <b>{memory(sample.memoryBytes)}</b></span>
      {sample.pssProcesses !== undefined && <>
        <span>{t('resources.pss')} <b>{sample.pssBytes === undefined ? '—' : memory(sample.pssBytes)}</b></span>
        <span>{t('resources.pssCoverage')} <b>{sample.pssProcesses}/{sample.processes}
          {sample.pssSampledAt !== undefined && <> · {Math.ceil((sample.at - sample.pssSampledAt) / 1000)} s</>}</b></span>
        {sample.swapPssBytes !== undefined && <span>{t('resources.swapPss')} <b>{memory(sample.swapPssBytes)}</b></span>}
      </>}
      {sample.privateResidentBytes !== undefined &&
        <span>{t('resources.privateRam')} <b>{memory(sample.privateResidentBytes)}</b></span>}
      {sample.privateCommitBytes !== undefined &&
        <span>{t('resources.privateCommit')} <b>{memory(sample.privateCommitBytes)}</b></span>}
      <span>{t('resources.available')} <b>{memory(sample.availableMemory)}</b></span>
      <span>{t('resources.read')} <b>{sample.ioAvailable ? rate(sample.readBps) : '—'}</b></span>
      <span>{t('resources.write')} <b>{sample.ioAvailable ? rate(sample.writeBps) : '—'}</b></span>
    </div>
    <div className={styles.line}>
      <span>{t('resources.peak')} {recent.length ? peaks.cpu.toFixed(1) + '% · ' + memory(peaks.memory) : '—'}</span>
      <select aria-label={t('resources.history')} value={minutes} onChange={event => setMinutes(Number(event.target.value))}>
        {[5, 15, 60].map(n => <option key={n} value={n}>{n} min</option>)}
      </select>
    </div>
    <svg viewBox="0 0 360 54" preserveAspectRatio="none" className={styles.chart} role="img" aria-label={t('resources.history')}>
      {recent.map(p => <path key={p.at} stroke="currentColor" strokeWidth={Math.max(0.5, 1500 / (minutes * 60))}
        d={'M' + (359 - (sample.at - p.at) * 358 / span) + ' 54 v-' + Math.min(53, p.cpu * 0.52 + 1)} />)}
    </svg>
    {providers.length > 0 && <details className={styles.row}>
      <summary><strong>{t('resources.providers')}</strong></summary>
      {providers.map(provider => <div key={provider.name}>
        <p className={styles.line}><strong>{provider.name}</strong>
          <span>{provider.processes} PID · {ready ? provider.cpu.toFixed(1) + '%' : '…'} · {memory(provider.memory)}</span></p>
        {provider.privateRam !== undefined && <p>{t('resources.privateRam')} · {memory(provider.privateRam)}</p>}
      </div>)}
    </details>}
    {projects.size > 0 && <details className={styles.row}>
      <summary><strong>{t('resources.projects')}</strong></summary>
      {[...projects].map(([id, project]) => <p className={styles.line} key={id}><strong>{project.name}</strong>
        <span>{ready ? project.cpu.toFixed(1) + '%' : '…'} · {memory(project.memory)}</span></p>)}
    </details>}
    {unattached.length > 0 && <details className={styles.row} data-testid="detached-terminals">
      <summary>
        <strong>{t('resources.detachedTerminals')} ({unattached.length})</strong>
        <span>{t('resources.ram')} · {memory(unattached.reduce((sum, row) => sum + row.group.memoryBytes, 0))}</span>
      </summary>
      <p>{t('resources.detachedHint')}</p>
      <div className={styles.detached}>{unattached.map(renderGroup)}</div>
    </details>}
    {rows.filter(row => !row.group.detachedTerminal).map(renderGroup)}
    <p>{t('resources.note')}</p>
    {stopFailed && <ErrorState compact title={t('resources.stopFailed')} />}
    {job && <ConfirmDialog danger title={t('resources.stop')} description={t('resources.confirm')}
      confirmLabel={t('resources.stop')} cancelLabel={t('delegated.confirmCancel.keep')} onCancel={() => setJob(null)}
      onConfirm={() => {
        setJob(null)
        setStopFailed(false)
        void useBackgroundStore.getState().stopJob(job).then(refreshResources).catch(() => setStopFailed(true))
      }} />}
  </section>
}
