import { useEffect, useState } from 'react'
import { OctagonX, Play, Plus, Power, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { threadWorkingRoot } from './threadChanges'
import { useBackgroundStore } from '../../store/background.store'
import { useThreadWorkbenchStore } from '../../store/thread-workbench.store'
import { TextField, Button, ErrorState, IconButton, Spinner, cx } from '../../ui'
import { TerminalPane } from '../Panes/TerminalPane'
import { useTerminalStore } from '../../store/terminal.store'
import { getActiveThreadShellSlot, setActiveThreadShellSlot, THREAD_SHELL_SLOTS, threadShellPane } from '../../lib/threadShell'
import type { ConversationThread } from '../../../shared/types/thread'
import type { WorkspacePane } from '../../../shared/types/workspace'
import styles from './ThreadProjectTerminal.module.css'

const MAX_TERMINALS = THREAD_SHELL_SLOTS
/** Terminal slot numbers per Thread; the shells themselves outlive the panel. */
const slots = new Map<string, number[]>()
/** Panes explicitly stopped by the user; cleared when started again or opened as a new tab. */
const stoppedSlots = new Set<string>()

const paneId = threadShellPane

/** Test helper to reset module-level terminal slot state between tests. */
export function __resetThreadTerminalStateForTests(): void {
  slots.clear()
  stoppedSlots.clear()
}

function TerminalTab({ id, label, selected, closable, onSelect, onClose }: {
  id: string; label: string; selected: boolean; closable: boolean; onSelect(): void; onClose(): void
}) {
  const { t } = useTranslation('thread')
  const status = useTerminalStore(state => state.panes[id]?.status ?? 'idle')
  return <span className={`thread-shell-tab${selected ? ' is-selected' : ''}`}>
    <Button variant="ghost" size="sm" className="thread-shell-tab-main" aria-pressed={selected} onClick={onSelect}>
      <i className="thread-terminal-dot" data-status={status} aria-hidden="true" />{label}
    </Button>
    {closable && <IconButton size="sm" className="thread-shell-tab-close" label={t('terminal.closeTab', { label })} title={t('terminal.closeTab', { label })} icon={<X size={12} aria-hidden="true" />} onClick={onClose} />}
  </span>
}

function TerminalSlot({ pane, workspaceId, rootPath, selected, autoStart }: {
  pane: WorkspacePane; workspaceId: string; rootPath: string; selected: boolean; autoStart: boolean
}) {
  const { t: tc } = useTranslation('code')
  const status = useTerminalStore(state => state.panes[pane.id]?.status ?? 'idle')
  const booting = selected && autoStart && (status === 'idle' || status === 'starting')
  return <div className={cx('thread-terminal-slot', styles.slot)} style={{ display: selected ? 'flex' : 'none', flex: 1, minHeight: 0 }} aria-hidden={!selected}>
    <TerminalPane pane={pane} workspaceId={workspaceId} workspaceRootPath={rootPath} autoStart={autoStart} />
    {booting && (
      <div className={styles.bootOverlay} role="status" aria-live="polite" data-testid="thread-terminal-boot">
        <Spinner size="sm" decorative />
        <span>{tc('terminalPane.startingShell')}</span>
      </div>
    )}
  </div>
}

export function ThreadProjectTerminal({ thread }: { thread: ConversationThread }) {
  const { t } = useTranslation('thread')
  const [list, setList] = useState<number[]>(() => slots.get(thread.id) ?? [1])
  const [selected, setSelected] = useState(() => {
    const active = getActiveThreadShellSlot(thread.id)
    const available = slots.get(thread.id) ?? [1]
    return available.includes(active) ? active : (available[0] ?? 1)
  })
  const commandRoot = threadWorkingRoot(thread)
  const [command, setCommand] = useState<string | null>(null)
  const [startingJob, setStartingJob] = useState(false)
  const [error, setError] = useState('')
  const [stopped, setStopped] = useState<ReadonlySet<string>>(() => new Set(stoppedSlots))
  const setSlotStopped = (targetPaneId: string, isStopped: boolean): void => {
    if (isStopped) stoppedSlots.add(targetPaneId)
    else stoppedSlots.delete(targetPaneId)
    setStopped(new Set(stoppedSlots))
  }
  useEffect(() => { setActiveThreadShellSlot(thread.id, selected) }, [thread.id, selected])
  const update = (next: number[]): void => { slots.set(thread.id, next); setList(next) }
  const id = paneId(thread.id, selected)
  const act = (promise: Promise<unknown>): void => { void promise.catch(cause => setError(String(cause))) }
  return <section className="thread-project-terminal" aria-label={t('terminal.label')}>
    <header className="thread-terminal-bar">
      <nav aria-label={t('terminal.tabs')}>{list.map(slot => <TerminalTab key={slot} id={paneId(thread.id, slot)} label={t('terminal.tab', { number: slot })} selected={selected === slot} closable={list.length > 1}
        onSelect={() => setSelected(slot)}
        onClose={() => {
          const closingId = paneId(thread.id, slot)
          setSlotStopped(closingId, false)
          act(window.oxe.terminal.stop({ paneId: closingId }))
          const next = list.filter(value => value !== slot)
          update(next)
          if (selected === slot) setSelected(next[0] ?? 1)
        }} />)}
        <IconButton size="sm" className="thread-terminal-icon" label={t('terminal.new')} title={t('terminal.new')} disabled={list.length >= MAX_TERMINALS}
          icon={<Plus size={14} aria-hidden="true" />}
          onClick={() => {
            // Reuse a free slot after a tab closes. The PTY host only accepts 1…8.
            const slot = Array.from({ length: MAX_TERMINALS }, (_, i) => i + 1).find(i => !list.includes(i))
            if (slot === undefined) return
            setSlotStopped(paneId(thread.id, slot), false)
            update([...list, slot])
            setSelected(slot)
          }} />
      </nav>
      <div className="thread-terminal-actions" role="group" aria-label={t('terminal.controls')}>
        <Button size="sm" variant="ghost" title={t('terminal.job')} onClick={() => setCommand(command === null ? '' : null)}>{t('terminal.jobCommand')}</Button>
        <IconButton size="sm" className="thread-terminal-icon" label={t('terminal.start')} title={t('terminal.start')} icon={<Play size={14} aria-hidden="true" />} onClick={() => { setSlotStopped(id, false); window.dispatchEvent(new CustomEvent('oxe:start-pane', { detail: { paneId: id } })) }} />
        <IconButton size="sm" className="thread-terminal-icon" label={t('terminal.interrupt')} title={t('terminal.interruptTitle')} icon={<OctagonX size={14} aria-hidden="true" />} onClick={() => act(window.oxe.terminal.write({ paneId: id, data: '\u0003' }))} />
        <IconButton size="sm" className="thread-terminal-icon" label={t('terminal.stop')} title={t('terminal.stopTitle')} icon={<Power size={14} aria-hidden="true" />} onClick={() => { setSlotStopped(id, true)
          act(window.oxe.terminal.stop({ paneId: id }).then(() => {
            if (stoppedSlots.has(id)) useTerminalStore.getState().setStatus(id, 'exited')
          }).catch(cause => { setSlotStopped(id, false); throw cause })) }} />
      </div>
    </header>
    {command !== null && <form className={styles.job} onSubmit={event => {
      event.preventDefault()
      const text = command.trim().replace(/^\/bg\s+/, '')
      if (!text || text === '/bg' || startingJob) return
      setStartingJob(true)
      setError('')
      void useBackgroundStore.getState().startJob({
        workspaceId: thread.workspaceId, workspaceRootPath: thread.rootPath, paneRootPath: commandRoot,
        command: text, confirmed: true
      }).then(() => {
        setCommand(null)
        useThreadWorkbenchStore.getState().setView(thread.id, { panel: 'background' })
      }).catch(cause => setError(String(cause))).finally(() => setStartingJob(false))
    }}>
      <TextField label={t('terminal.job')} hint={commandRoot} value={command} onChange={e => setCommand(e.target.value)} />
      <Button type="submit" size="sm" disabled={startingJob || !command.trim()}>{t('terminal.runJob')}</Button>
    </form>}
    {error && <ErrorState compact title={error} />}
    <div className="thread-project-terminal-content">
      {list.map(slot => {
        const slotPaneId = paneId(thread.id, slot)
        const isSelected = selected === slot
        const slotPane: WorkspacePane = { id: slotPaneId, workspaceId: thread.workspaceId, type: 'terminal', rowIndex: 0, columnIndex: 0, shellProfileId: null, status: 'idle', agentProfileId: null, agentName: null, displayName: t('terminal.tab', { number: slot }), createdAt: null, rootPath: thread.rootPath }
        return <TerminalSlot key={slotPaneId} pane={slotPane} workspaceId={thread.workspaceId} rootPath={thread.rootPath} selected={isSelected} autoStart={isSelected && !stopped.has(slotPaneId)} />
      })}
    </div>
  </section>
}
