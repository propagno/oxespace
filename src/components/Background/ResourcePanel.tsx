import { useMemo, useState, type ReactElement } from 'react'
import { Activity, ArrowDown, ArrowUp, Cpu, HardDrive, MemoryStick } from 'lucide-react'
import { SearchInput } from '../../ui/SearchInput'
import { useTranslation } from 'react-i18next'
import { useThreadStore } from '../../store/thread.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { useBackgroundStore } from '../../store/background.store'
import { Button, ConfirmDialog, Dialog, ErrorState } from '../../ui'
import { cpu, memory, rate, refreshResources, resourceAlert, useResources } from './useResources'
import { providerTotals } from './providerTotals'
import { HISTORY_MS, memoryPeak, primaryMemory } from './resourceHistory'
import styles from './Resources.module.css'

export function ResourcePanel({ onClose }: { onClose?: () => void } = {}): ReactElement {
  const { t } = useTranslation('code')
  const [query, setQuery] = useState('')
  const content = <ResourceContent query={query} setQuery={setQuery} />
  if (!onClose) return content
  return <Dialog title={t('resources.title')} size="xl" expandable onClose={onClose} testId="resource-monitor"
    onEscapeKeyDown={event => {
      // Radix handles Escape in capture, before the search input sees it.
      if (query && event.target instanceof HTMLInputElement && event.target.type === 'search') {
        event.preventDefault()
        setQuery('')
      }
    }}>
    <div className={styles.monitor}>{content}</div>
  </Dialog>
}

function ResourceContent({ query, setQuery }: { query: string; setQuery: (value: string) => void }): ReactElement {
  const { t } = useTranslation('code')
  const state = useResources()
  const { sample, failed, history } = state
  const [order, setOrder] = useState('memory')
  const [ascending, setAscending] = useState(false)
  const sortBy = (column: string): void => {
    setAscending(column === order && !ascending)
    setOrder(column)
  }
  const Direction = ascending ? ArrowUp : ArrowDown
  const columns = [
    { id: 'processes', label: t('resources.count') },
    { id: 'cpu', label: t('resources.cpu') },
    { id: 'memory', label: t('resources.memory') }
  ]
  const directionLabel = t(ascending ? 'resources.ascending' : 'resources.descending')
  const toggleLabel = t(ascending ? 'resources.sortDescending' : 'resources.sortAscending')
  const [minutes, setMinutes] = useState(5)
  const [job, setJob] = useState<string | null>(null)
  const [stopFailed, setStopFailed] = useState(false)
  const threads = useThreadStore(s => s.threads)
  const workspaces = useWorkspaceStore(s => s.workspaces)
  const jobs = useBackgroundStore(s => s.jobsByWorkspace)
  const threadById = useMemo(() => new Map(threads.map(thread => [thread.id, thread])), [threads])
  const providers = useMemo(() => providerTotals(sample?.groups ?? []), [sample])
  // The first matching workspace wins, including when a pane moves during a sample.
  const lookup = useMemo(() => {
    const byId = new Map<string, number>()
    const panes = new Map<string, number>()
    workspaces.forEach((workspace, index) => {
      if (!byId.has(workspace.id)) byId.set(workspace.id, index)
      for (const pane of workspace.panes ?? []) if (!panes.has(pane.id)) panes.set(pane.id, index)
    })
    return { workspaces: byId, panes }
  }, [workspaces])
  const model = useMemo(() => {
    if (!sample) return null
    const primary = primaryMemory(sample, window.oxe.app?.platform)
    // Compare like with like, even with older daemons that omit counters on individual groups.
    const metric = primary.metric === 'privateRam' && sample.groups.every(g => g.privateResidentBytes !== undefined)
      ? 'privateRam' : primary.metric === 'pss' && sample.groups.every(g => g.pssBytes !== undefined) ? 'pss' : 'ram'
    const total = metric === 'ram' ? sample.memoryBytes : primary.bytes
    const rows = sample.groups.map(group => {
      const thread = group.threadId ? threadById.get(group.threadId) : undefined
      const id = group.workspaceId ?? thread?.workspaceId
      const byId = id ? lookup.workspaces.get(id) : undefined
      const byPane = group.paneId ? lookup.panes.get(group.paneId) : undefined
      const index = byId === undefined ? byPane : byPane === undefined ? byId : Math.min(byId, byPane)
      const workspace = index === undefined ? undefined : workspaces[index]
      const local = group.workspaceId && group.jobId ? jobs[group.workspaceId]?.find(item => item.id === group.jobId) : undefined
      const kind = t(`resources.kinds.${group.kind}`)
      const label = [group.provider || kind, group.detachedTerminal && 'PID ' + group.rootPid, workspace?.name, thread?.title, local?.label].filter(Boolean).join(' · ')
      const bytes = metric === 'privateRam' ? group.privateResidentBytes! : metric === 'pss' ? group.pssBytes! : group.memoryBytes
      return { group, workspace, label, search: (label + '\n' + kind).toLowerCase(), local, bytes }
    })
    const projects = new Map<string, { name: string; memory: number; cpu: number }>()
    for (const { group, workspace } of rows) {
      if (!workspace) continue
      const entry = projects.get(workspace.id) ?? { name: workspace.name, memory: 0, cpu: 0 }
      entry.cpu += group.cpuPercent
      entry.memory += group.memoryBytes
      projects.set(workspace.id, entry)
    }
    return { primary, metric, total, rows, projects } as const
  }, [sample, threadById, lookup, workspaces, jobs, t])
  if (!sample || !model) return <p role="status">{t(failed ? 'resources.failed' : 'resources.loading')}</p>
  const { primary, metric, total, rows, projects } = model
  const span = minutes * 60000
  const recent = history.filter(p => p.at >= sample.at - span && p.partial === sample.partial)
  const peaks = recent.reduce((max, p) => ({
    cpu: Math.max(max.cpu, p.cpu), rss: Math.max(max.rss, p.memory)
  }), { cpu: 0, rss: 0 })
  const { peak, gap } = memoryPeak(state.memoryHistory, sample.at)
  const alert = resourceAlert(state)
  const ready = !sample.warming
  const filter = query.trim().toLowerCase()
  const visible = rows.filter(({ search, group }) => !filter || search.includes(filter) || group.pids.some(pid => String(pid) === filter))
  const value = (row: typeof rows[number]) => order === 'cpu' ? row.group.cpuPercent
    : order === 'processes' ? row.group.processes : row.bytes
  visible.sort((a, b) => (ascending ? value(a) - value(b) : value(b) - value(a)) || a.group.rootPid - b.group.rootPid)
  const unattached = visible.filter(row => row.group.detachedTerminal)
  const renderGroup = ({ group, label, local, bytes }: typeof rows[number]): ReactElement => {
    return <details key={group.rootPid} className={styles.row}>
      <summary className={styles.group}>
        <strong>{label}</strong>
        <span className={styles.usage}>{group.processes} {group.detachedTerminal ? t(group.processes === 1 ? 'resources.process' : 'resources.processes') : 'PID'}</span>
        <span className={styles.percentage}>{ready ? <>{group.cpuPercent.toFixed(1)}<span>%</span></> : '…'}</span>
        <span className={styles.amount}>
          {memory(bytes)} {t(`resources.short.${metric}`)}
          <svg width="100%" height="3" aria-hidden="true">
            <rect width={Math.min(100, total > 0 ? bytes / total * 100 : 0) + '%'} height="3" fill="currentColor" />
          </svg>
        </span>
      </summary>
      {metric !== 'ram' && <p>{t('resources.ram')} · {memory(group.memoryBytes)}</p>}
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
      {alert && <p className={styles.warning} role="status">{t(alert === 'low' ? 'resources.low' : 'resources.high')}</p>}
      <span>{new Date(sample.at).toLocaleTimeString()}</span>
    </header>
    {sample.partial && <p role="status">{t('resources.partial')}</p>}
    <div className={styles.metrics}>
      <span className={styles.primary}><MemoryStick size={15} aria-hidden="true" />{t(`resources.${primary.metric}`)} <b>{memory(primary.bytes)}</b></span>
      <span><Cpu size={15} aria-hidden="true" />{t('resources.cpu')} <b>{ready ? cpu(sample) : '…'}</b></span>
      <span><HardDrive size={15} aria-hidden="true" />{t('resources.available')} <b>{memory(sample.availableMemory)}</b></span>
    </div>
    <details className={styles.diagnostics}>
      <summary>{t('resources.resourceDetails')}</summary>
      <div className={styles.secondary}>
      {primary.metric !== 'ram' && <span>{t('resources.ram')} <b>{memory(sample.memoryBytes)}</b></span>}
      {sample.pssProcesses !== undefined && <>
        {primary.metric !== 'pss' && <span>{t('resources.pss')} <b>{sample.pssBytes === undefined ? '—' : memory(sample.pssBytes)}</b></span>}
        <span>{t('resources.pssCoverage')} <b>{sample.pssProcesses}/{sample.processes}
          {sample.pssSampledAt !== undefined && <> · {Math.ceil((sample.at - sample.pssSampledAt) / 1000)} s</>}</b></span>
        {sample.swapPssBytes !== undefined && <span>{t('resources.swapPss')} <b>{memory(sample.swapPssBytes)}</b></span>}
      </>}
      {primary.metric !== 'privateRam' && sample.privateResidentBytes !== undefined &&
        <span>{t('resources.privateRam')} <b>{memory(sample.privateResidentBytes)}</b></span>}
      {sample.privateCommitBytes !== undefined &&
        <span>{t('resources.privateCommit')} <b>{memory(sample.privateCommitBytes)}</b></span>}
      <span>{t('resources.read')} <b>{sample.ioAvailable ? rate(sample.readBps) : '—'}</b></span>
      <span>{t('resources.write')} <b>{sample.ioAvailable ? rate(sample.writeBps) : '—'}</b></span>
      </div>
    </details>
    <div className={styles.trend}>
      <strong><Activity size={14} aria-hidden="true" />{t('resources.history')}</strong>
      <span>{t('resources.peak')} {recent.length ? `${peaks.cpu.toFixed(1)}% · ${memory(peaks.rss)} RSS` : '—'}</span>
      <select aria-label={t('resources.history')} value={minutes} onChange={event => setMinutes(Number(event.target.value))}>
        {[5, 15, 60].map(n => <option key={n} value={n}>{n} min</option>)}
      </select>
    </div>
    <div className={styles.plot}>
      <svg viewBox="0 0 360 54" preserveAspectRatio="none" className={styles.chart} role="img" aria-label={t('resources.history')}>
        <path className={styles.gridLines} d="M0 13.5H360 M0 27H360 M0 40.5H360" vectorEffect="non-scaling-stroke" />
        <path stroke="currentColor" strokeWidth={Math.max(0.5, 1500 / (minutes * 60))}
          d={recent.map(p => 'M' + (359 - (sample.at - p.at) * 358 / span) + ' 54 v-' + Math.min(53, p.cpu * 0.52 + 1)).join(' ')} />
      </svg>
      <div className={styles.axis} aria-hidden="true"><span>{t('resources.rangeStart', { minutes })}</span><span>{t('resources.now')}</span></div>
    </div>
    <div className={styles.breakdowns}>
      {peak && <details className={styles.row} data-testid="resource-memory-peak">
        <summary>
          <strong>{t('resources.rssPeak')} · {HISTORY_MS / 60_000} min</strong>
          <span>{new Date(peak.at).toLocaleTimeString()} · {peak.partial && '≈ '}{memory(peak.bytes)} RSS</span>
        </summary>
        <p>{t('resources.available')} · {memory(peak.available)}</p>
        {peak.partial && <p>{t('resources.partialPeak')}</p>}
        {peak.top.map((row, i) => <p className={styles.line} key={i}>
          <strong>{[t(`resources.kinds.${row.kind}`), row.provider, row.job && t(`resources.jobType.${row.job}`)].filter(Boolean).join(' · ')}</strong>
          <span>{row.processes} PID · {memory(row.bytes)} RSS</span>
        </p>)}
        {peak.remaining > 0 && <p className={styles.line}><strong>{t('resources.remaining')}</strong><span>{memory(peak.remaining)} RSS</span></p>}
        {gap && <p>{t('resources.gap')}</p>}
        <p>{t('resources.sampledPeak')}</p>
      </details>}
      {providers.length > 0 && <details className={styles.row}>
        <summary><strong>{t('resources.providers')}</strong></summary>
        {providers.map(provider => <div key={provider.name}>
          <p className={styles.line}><strong>{provider.name}</strong>
            <span>{provider.processes} PID · {ready ? provider.cpu.toFixed(1) + '%' : '…'} · {memory(provider.memory)} RSS</span></p>
          {provider.privateRam !== undefined && <p>{t('resources.privateRam')} · {memory(provider.privateRam)}</p>}
        </div>)}
      </details>}
      {projects.size > 0 && <details className={styles.row}>
        <summary><strong>{t('resources.projects')}</strong></summary>
        {[...projects].map(([id, project]) => <p className={styles.line} key={id}><strong>{project.name}</strong>
          <span>{ready ? project.cpu.toFixed(1) + '%' : '…'} · {memory(project.memory)} RSS</span></p>)}
      </details>}
    </div>
    <div className={styles.tools}>
      <SearchInput size="sm" aria-label={t('resources.filter')} placeholder={t('resources.filter')} value={query} onChange={setQuery} />
      <label>{t('resources.sort')}
        <select value={order} onChange={event => sortBy(event.target.value)}>
          {columns.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      <Button className={styles.narrowOrder} size="sm" variant="ghost" title={toggleLabel}
        aria-label={directionLabel + '. ' + toggleLabel} onClick={() => setAscending(value => !value)}>
        <Direction size={14} aria-hidden="true" />
      </Button>
    </div>
    {filter && !visible.length && <p role="status">{t('resources.noMatches')}</p>}
    {unattached.length > 0 && <details className={styles.row} data-testid="detached-terminals">
      <summary>
        <strong>{t('resources.detachedTerminals')} ({unattached.length})</strong>
        <span>{t('resources.ram')} · {memory(unattached.reduce((sum, row) => sum + row.group.memoryBytes, 0))}</span>
      </summary>
      <p>{t('resources.detachedHint')}</p>
      <div className={styles.detached}>{unattached.map(renderGroup)}</div>
    </details>}
    {visible.some(row => !row.group.detachedTerminal) && <div className={styles.columns} role="group" aria-label={t('resources.sortColumns')}>
      <span>{t('resources.groupName')}</span>
      {columns.map(({ id: column, label }) => (
        <Button key={column} variant="ghost" size="sm" aria-pressed={order === column}
          title={order === column ? toggleLabel : t('resources.sortDescending')}
          aria-label={order === column ? [label, directionLabel].join(', ') : label}
          onClick={() => sortBy(column)}>
          {order === column && <Direction size={13} aria-hidden="true" />}
          {label}
        </Button>
      ))}
    </div>}
    {visible.filter(row => !row.group.detachedTerminal).map(renderGroup)}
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
