import { Download, Plus, RefreshCw, ShieldAlert, Terminal, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { RemoteHostActivePane, RemoteSshHost } from '../../../shared/types/remote-hosts'
import { useTerminalStore } from '../../store/terminal.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { deriveStatusTone } from '../../utils/paneDisplay'
import { Badge, Dialog, IconButton, Notice, SidebarRow, SidebarSection, StatusSignal, type SignalState } from '../../ui'
import { RemoteHostDialog } from './RemoteHostDialog'
import styles from './RemoteHosts.module.css'
import { scheduleIdle } from '../../lib/preloadSchedule'

export interface RemoteHostsSectionProps {
  activeWorkspaceId: string | null
  onActivatePane: (workspaceId: string, paneId: string) => Promise<void>
}

interface PendingHostPin {
  workspaceId: string
  version: number
  host: RemoteSshHost
  fingerprint: string
  changedFrom?: string
}

function signalForHost(
  pane: RemoteHostActivePane | undefined,
  terminalPanes: ReturnType<typeof useTerminalStore.getState>['panes']
): SignalState {
  if (!pane) return 'waiting'
  if (pane.status === 'disconnected' || pane.status === 'error') return 'failed'
  if (pane.status === 'connecting') return 'unconfirmed'
  const termState = terminalPanes[pane.paneId]
  if (termState) {
    const tone = deriveStatusTone(termState)
    if (tone === 'needs-decision') return 'needs-you'
    if (tone === 'thinking') return 'working'
    if (tone === 'awaiting') return 'done'
  }
  return 'done'
}

export function RemoteHostsSection({ activeWorkspaceId, onActivatePane }: RemoteHostsSectionProps): ReactElement | null {
  const { t } = useTranslation('code')
  const api = window.oxe?.remoteHosts
  const terminalPanes = useTerminalStore(s => s.panes)
  const [hosts, setHosts] = useState<RemoteSshHost[]>([])
  const [activePanes, setActivePanes] = useState<RemoteHostActivePane[]>([])
  const [dialogOpen, setDialogOpen] = useState(false)
  const [pendingPin, setPendingPin] = useState<PendingHostPin | null>(null)
  const [workspace, setWorkspace] = useState(activeWorkspaceId)
  if (workspace !== activeWorkspaceId) {
    setWorkspace(activeWorkspaceId)
    setPendingPin(null)
  }
  const [busyHostId, setBusyHostId] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<string>('')

  // Keep asynchronous connection prompts tied to the workspace and SSH endpoint that requested them.
  const connection = useRef(0)
  const opening = useRef(false)
  useLayoutEffect(() => () => { connection.current++ }, [activeWorkspaceId])
  const refreshVersion = useRef(0)
  const nextRefresh = useCallback(() => ++refreshVersion.current, [])
  const reconnecting = useRef(new Set<string>())
  const [pendingPanes, setPendingPanes] = useState<ReadonlySet<string>>(() => new Set())

  const refresh = useCallback(async () => {
    if (!api) return
    const version = nextRefresh()
    const [listRes, panesRes] = await Promise.all([
      api.call<RemoteSshHost[]>('hosts.list'),
      api.call<RemoteHostActivePane[]>('hosts.panes')
    ])
    if (version !== refreshVersion.current) return
    if (listRes.ok) {
      setHosts(listRes.data)
      setPendingPin(pin => pin && listRes.data.some(host =>
        host.id === pin.host.id && host.updatedAt === pin.host.updatedAt && host.host === pin.host.host &&
        host.port === pin.host.port && host.username === pin.host.username) ? pin : null)
    }
    if (panesRes.ok) setActivePanes(panesRes.data)
  }, [api, nextRefresh])

  useEffect(() => {
    if (!api) return
    // OXE-505: the first list waits for the window to be idle. Asked during the first render, it made main load the
    // remote-hosts controller and its keychain cipher while the window was still starting.
    const cancel = scheduleIdle(() => { void refresh() }, 1_500)
    const off = api.onChanged(() => { void refresh() })
    return () => { nextRefresh(); cancel(); off() }
  }, [api, refresh, nextRefresh])

  if (!api) return null

  const openHostPane = async (host: RemoteSshHost): Promise<void> => {
    if (!activeWorkspaceId) {
      setFeedback(t('remoteHosts.selectWorkspaceFirst'))
      return
    }
    if (opening.current) return
    opening.current = true
    const version = connection.current
    setFeedback('')
    setBusyHostId(host.id)
    try {
      const res = await api.call<RemoteHostActivePane>('hosts.openPane', {
        hostId: host.id,
        workspaceId: activeWorkspaceId
      })
      if (connection.current !== version) return
      if (!res.ok) {
        if (res.error.code === 'host-key-unknown' && res.error.reasons?.[0]) {
          setPendingPin({ host, version, workspaceId: activeWorkspaceId, fingerprint: res.error.reasons[0] })
        } else if (res.error.code === 'host-key-changed' && res.error.reasons?.[1]) {
          setPendingPin({ host, version, workspaceId: activeWorkspaceId, changedFrom: res.error.reasons[0], fingerprint: res.error.reasons[1] })
        } else {
          setFeedback(res.error.message)
        }
        return
      }
      if (res.data.hostId !== host.id || res.data.workspaceId !== activeWorkspaceId || !res.data.paneId) {
        setFeedback(t('remoteHosts.destinationChanged'))
        return
      }
      await useWorkspaceStore.getState().bootstrap()
      if (connection.current !== version) return
      await onActivatePane(res.data.workspaceId, res.data.paneId)
      await refresh()
    } catch {
      if (version === connection.current) setFeedback(t('remoteHosts.reconnectFailed'))
    } finally {
      opening.current = false
      setBusyHostId(null)
    }
  }

  const trustAndConnect = async (): Promise<void> => {
    if (!pendingPin || pendingPin.workspaceId !== activeWorkspaceId || pendingPin.version !== connection.current || opening.current) return
    const version = connection.current
    const target = pendingPin
    setPendingPin(null)
    opening.current = true
    let pinned: RemoteSshHost
    try {
      const pinRes = await api.call<RemoteSshHost>('hosts.pinFingerprint', {
        id: target.host.id,
        fingerprint: target.fingerprint
      })
      if (connection.current !== version) return
      if (!pinRes.ok) {
        setFeedback(pinRes.error.message)
        return
      }
      pinned = pinRes.data
      if (pinned.id !== target.host.id || pinned.host !== target.host.host ||
          pinned.port !== target.host.port || pinned.username !== target.host.username ||
          pinned.pinnedFingerprint !== target.fingerprint) {
        setFeedback(t('remoteHosts.destinationChanged'))
        return
      }
    } catch {
      if (version === connection.current) setFeedback(t('remoteHosts.reconnectFailed'))
      return
    } finally {
      opening.current = false
    }
    await openHostPane(pinned)
  }

  const reconnectPane = async (paneId: string): Promise<void> => {
    if (reconnecting.current.has(paneId)) return
    reconnecting.current.add(paneId)
    setPendingPanes(new Set(reconnecting.current))
    setFeedback('')
    try {
      const res = await api.call('hosts.reconnectPane', { paneId })
      if (!res.ok) setFeedback(res.error.message)
      await refresh()
    } catch {
      setFeedback(t('remoteHosts.reconnectFailed'))
    } finally {
      reconnecting.current.delete(paneId)
      setPendingPanes(new Set(reconnecting.current))
    }
  }

  const importFromSshConfig = async (): Promise<void> => {
    setFeedback('')
    const res = await api.call<{ imported: RemoteSshHost[]; skipped: number }>('hosts.importConfig')
    if (!res.ok) {
      setFeedback(res.error.message)
      return
    }
    if (res.data.imported.length === 0) {
      setFeedback(t('remoteHosts.importNone'))
    } else {
      setFeedback(t('remoteHosts.importedCount', { count: res.data.imported.length }))
      await refresh()
    }
  }

  const removeHost = async (hostId: string): Promise<void> => {
    setFeedback('')
    await api.call('hosts.remove', { id: hostId })
    await refresh()
  }

  return (
    <section className={styles.section} aria-label={t('remoteHosts.title')} data-testid="remote-hosts-section">
      <SidebarSection
        label={t('remoteHosts.title')}
        alwaysShowAction
        action={
          <span className={styles.sectionActions}>
            <IconButton
              size="sm"
              variant="ghost"
              label={t('remoteHosts.importConfig')}
              icon={<Download size={12} aria-hidden="true" />}
              onClick={() => { void importFromSshConfig() }}
            />
            <IconButton
              size="sm"
              variant="ghost"
              label={t('remoteHosts.addHost')}
              icon={<Plus size={12} aria-hidden="true" />}
              onClick={() => setDialogOpen(true)}
            />
          </span>
        }
      />

      {feedback ? <div className={styles.hintRow} role="status">{feedback}</div> : null}

      {hosts.length > 0 ? (
        hosts.map(host => {
          const pane = activePanes.find(entry => entry.hostId === host.id && entry.workspaceId === activeWorkspaceId)
            ?? (!activeWorkspaceId ? activePanes.find(entry => entry.hostId === host.id) : undefined)
          const destination = host.username + '@' + host.host + ':' + host.port
          const signal = signalForHost(pane, terminalPanes)
          const statusLabel = pane && pendingPanes.has(pane.paneId) ? t('remoteHosts.status.connecting') : pane
            ? t(`remoteHosts.status.${pane.status}`)
            : host.pinnedFingerprint
              ? t('remoteHosts.status.idle')
              : t('remoteHosts.status.unpinned')

          return (
            <SidebarRow
              key={host.id}
              data-testid="remote-host-row"
              lead={<StatusSignal state={signal} label={statusLabel} size={12} />}
              title={
                <span className={styles.rowTitle}>
                  <span className={styles.hostName} title={destination}>{host.name}</span>
                  {pane && <span className={styles.endpoint} title={destination}>{destination}</span>}
                  {!host.pinnedFingerprint ? <ShieldAlert size={12} aria-hidden="true" /> : null}
                </span>
              }
              meta={
                pane ? (
                  <Badge intent={pane.status === 'connected' ? 'success' : pane.status === 'disconnected' || pane.status === 'error' ? 'danger' : 'neutral'}>
                    {statusLabel}
                  </Badge>
                ) : (
                  <span className={styles.hostMeta}>{host.host}</span>
                )
              }
              onSelect={() => {
                if (pane) void onActivatePane(pane.workspaceId, pane.paneId)
                else void openHostPane(host)
              }}
              actions={
                <span className={styles.rowActions}>
                  {pane && (pane.status === 'disconnected' || pane.status === 'error') ? (
                    <IconButton
                      size="sm"
                      variant="ghost"
                      disabled={pendingPanes.has(pane.paneId)}
                      label={t('remoteHosts.reconnect') + ' · ' + host.name}
                      icon={<RefreshCw size={12} aria-hidden="true" />}
                      onClick={() => { void reconnectPane(pane.paneId) }}
                    />
                  ) : (
                    <IconButton
                      size="sm"
                      variant="ghost"
                      disabled={busyHostId === host.id}
                      label={t('remoteHosts.openTerminal', { name: host.name })}
                      icon={<Terminal size={12} aria-hidden="true" />}
                      onClick={() => { void openHostPane(host) }}
                    />
                  )}
                  <IconButton
                    size="sm"
                    variant="ghost"
                    label={t('remoteHosts.removeHost', { name: host.name })}
                    icon={<Trash2 size={12} aria-hidden="true" />}
                    onClick={() => { void removeHost(host.id) }}
                  />
                </span>
              }
            />
          )
        })
      ) : null}

      {dialogOpen ? (
        <RemoteHostDialog
          onClose={() => setDialogOpen(false)}
          onSaved={() => { void refresh() }}
        />
      ) : null}

      {pendingPin && pendingPin.workspaceId === activeWorkspaceId ? (
        <Dialog
          size="sm"
          title={pendingPin.changedFrom ? t('remoteHosts.pin.changedTitle') : t('remoteHosts.pin.unknownTitle')}
          description={t('remoteHosts.pin.description', { host: `${pendingPin.host.host}:${pendingPin.host.port}` })}
          onClose={() => setPendingPin(null)}
          testId="remote-host-pin-dialog"
          actions={{
            cancel: { label: t('remoteHosts.dialog.cancel'), focus: true },
            primary: {
              label: t('remoteHosts.pin.trustAndConnect'),
              danger: Boolean(pendingPin.changedFrom),
              onClick: () => { void trustAndConnect() }
            }
          }}
        >
          <div className={styles.pinPrompt}>
            {pendingPin.changedFrom ? (
              <Notice intent="danger">{t('remoteHosts.pin.changedWarning', { previous: pendingPin.changedFrom })}</Notice>
            ) : null}
            <div className={styles.fingerprintBox}>
              <span className={styles.fingerprintLabel}>{t('remoteHosts.dialog.fingerprintLabel')}</span>
              <code className={styles.fingerprintValue}>{pendingPin.fingerprint}</code>
            </div>
          </div>
        </Dialog>
      ) : null}
    </section>
  )
}
