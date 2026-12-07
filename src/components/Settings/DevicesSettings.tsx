import { useState, type ReactElement } from 'react'
import { Check, Lock, Radio, Shield, Smartphone, Wifi } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { REMOTE_COMMANDS, REMOTE_FORBIDDEN, REMOTE_SUBSCRIPTIONS, type RemoteCommand, type RemoteForbidden } from '../../../shared/remote/protocol'
import { REMOTE_DEFAULT_DESKTOP_NAME, REMOTE_MAX_DESKTOP_NAME_LENGTH } from '../../../shared/types/remote'
import { Badge, Button, Dialog, ErrorState, LoadingState, Notice, Panel, Switch, TextField, toast } from '../../ui'
import { i18n } from '../../i18n'
import { formatMainMessage } from '../../i18n/mainMessage'
import { remoteApi, useRemoteGateway, useRemoteStore } from '../../store/remote.store'
import { DevicesFirewall } from './DevicesFirewall'
import { DevicesList } from './DevicesList'
import { DevicesPairing } from './DevicesPairing'
import { DevicesVpn } from './DevicesVpn'
import styles from './DevicesSettings.module.css'

/** Set once the person has read the firewall explanation; it is shown before the first time the connection turns on. */
export const FIREWALL_EXPLAINED_KEY = 'oxe.remote.firewallExplained'
const errorText = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause)
const firewallExplained = (): boolean => { try { return localStorage.getItem(FIREWALL_EXPLAINED_KEY) === '1' } catch { return false } }
const rememberFirewallExplained = (): void => { try { localStorage.setItem(FIREWALL_EXPLAINED_KEY, '1') } catch { /* Shown again next time. */ } }

/** Catalog keys of what the protocol lets a phone do and what it never does (shared/remote/protocol.ts). */
const COMMAND_KEYS = {
  'thread.send': 'threadSend', 'thread.steer': 'threadSteer', 'thread.interrupt': 'threadInterrupt',
  'thread.respondRequest': 'threadRespondRequest', 'terminal.write': 'terminalWrite', 'thread.history': 'threadHistory',
  'agent.markSeen': 'agentMarkSeen', 'pane.conversation': 'paneConversation',
  'terminal.resize': 'terminalResize', 'terminal.release': 'terminalRelease'
} as const satisfies Record<RemoteCommand, string>
const FORBIDDEN_KEYS = {
  'oxequery.approve': 'oxequeryApprove', 'mcp.confirm': 'mcpConfirm', 'mcp.trust': 'mcpTrust', 'accounts.signIn': 'accountsSignIn',
  'accounts.token': 'accountsToken', 'secrets.read': 'secretsRead', 'secrets.write': 'secretsWrite', 'policy.edit': 'policyEdit',
  'thread.access': 'threadAccess', 'host.exec': 'hostExec'
} as const satisfies Record<RemoteForbidden, string>

/** Settings › Devices: visual Desktop ↔ Phone Bridge Studio with scannable status, 2-col layout and compact permission chips. */
export function DevicesSettings(): ReactElement {
  const { t } = useTranslation('settings')
  useRemoteGateway()
  const status = useRemoteStore(state => state.status)
  const devices = useRemoteStore(state => state.devices)
  const loadError = useRemoteStore(state => state.loadError)
  const [toggling, setToggling] = useState(false)
  const [toggleError, setToggleError] = useState('')
  const [vpnToggling, setVpnToggling] = useState(false)
  const [vpnPairing, setVpnPairing] = useState(false)
  const [vpnError, setVpnError] = useState('')
  const [firewallOpen, setFirewallOpen] = useState(false)
  const [pairingRound, setPairingRound] = useState(0)

  if (!remoteApi()) return <section className="settings-general" data-testid="devices-settings"><h2>{t('devices.title')}</h2><ErrorState compact title={t('devices.unavailable')} /></section>
  if (loadError && !status) return <section className="settings-general" data-testid="devices-settings"><h2>{t('devices.title')}</h2>
    <ErrorState compact title={t('devices.loadFailed')} detail={loadError} onRetry={() => void useRemoteStore.getState().reload()} /></section>
  if (!status || !devices) return <section className="settings-general" data-testid="devices-settings"><h2>{t('devices.title')}</h2><LoadingState /></section>

  const setEnabled = async (enabled: boolean, undoable = true): Promise<void> => {
    setToggling(true); setToggleError('')
    try {
      useRemoteStore.getState().apply({ status: await remoteApi()!.setEnabled({ enabled }) })
      if (enabled && undoable) toast({ title: t('devices.gateway.on'), intent: 'info', action: { label: i18n.t('ui.undo'), run: () => void setEnabled(false, false) } })
    } catch (cause) { setToggleError(t('devices.gateway.failed', { error: errorText(cause) })) } finally { setToggling(false) }
  }
  const onToggle = (enabled: boolean): void => {
    if (enabled && !firewallExplained()) { setFirewallOpen(true); return }
    void setEnabled(enabled)
  }
  const onToggleVpn = async (allowed: boolean): Promise<void> => {
    const setAllowVpn = remoteApi()?.setAllowVpn
    if (!setAllowVpn) return
    setVpnToggling(true); setVpnError('')
    try {
      useRemoteStore.getState().apply({ status: await setAllowVpn({ allowed }) })
    } catch (cause) { setVpnError(t('devices.gateway.vpnFailed', { error: errorText(cause) })) } finally { setVpnToggling(false) }
  }
  const listening = Boolean(status.enabled && status.listening)
  const full = devices.length >= status.maxDevices
  const blockedReason = !listening ? t('devices.pairing.needsGateway') : full ? t('devices.pairing.full', { max: status.maxDevices }) : null
  const windows = window.oxe?.app?.platform === 'win32'

  return <section className="settings-general" data-testid="devices-settings">
    <div className={styles.heroHeader}>
      <div>
        <h2>{t('devices.title')}</h2>
        <p className={styles.intro}>{t('devices.intro')}</p>
      </div>
      <div className={styles.statusStrip} data-testid="devices-bridge-strip">
        <Badge intent={listening ? 'success' : 'neutral'}>
          <Radio size={12} aria-hidden="true" />
          {listening ? t('devices.list.connected') : t('devices.list.disconnected')}
        </Badge>
        <Badge intent="neutral">
          <Smartphone size={12} aria-hidden="true" />
          {`${devices.length}/${status.maxDevices}`}
        </Badge>
        <Badge intent={status.allowVpn ? 'info' : 'neutral'}>
          <Wifi size={12} aria-hidden="true" />
          {status.allowVpn ? 'LAN + VPN' : 'LAN'}
        </Badge>
      </div>
    </div>

    <div className={styles.page}>
      <Panel title={t('devices.gateway.title')} label={t('devices.gateway.title')}>
        <div className={styles.gatewayGrid}>
          <div className={styles.gatewayRow}>
            <Switch checked={status.enabled} disabled={toggling} onChange={onToggle} label={t('devices.gateway.label')} description={t('devices.gateway.hint')} />
            <p className={styles.endpointChip} data-testid="devices-gateway-state" data-online={listening ? 'true' : undefined}>
              {listening && status.listening
                ? t('devices.gateway.listening', { addresses: status.listening.addresses.join(', '), port: status.listening.port })
                : t('devices.gateway.off')}
            </p>
          </div>
          <div className={styles.gatewayDivider} />
          <Switch checked={Boolean(status.allowVpn)} disabled={vpnToggling} onChange={allowed => void onToggleVpn(allowed)}
            label={t('devices.gateway.vpnLabel')} description={t('devices.gateway.vpnHint')} />
          {status.error ? <div data-testid="devices-gateway-error"><ErrorState compact title={formatMainMessage(status.error)} /></div> : null}
          {toggleError ? <ErrorState compact title={toggleError} /> : null}
          {vpnError ? <ErrorState compact title={vpnError} /> : null}
          <DevicesFirewall listening={listening} pairingKey={String(pairingRound)} onStatusChange={() => setPairingRound(round => round + 1)}
            publicFallback={status.network?.category === 'public' ? <div data-testid="devices-network-public"><Notice intent="warning" title={t('devices.network.publicTitle', { network: status.network.interfaceName })}>
              <p>{t('devices.network.publicBody')}</p></Notice></div> : null} />
        </div>
      </Panel>

      <DevicesVpn allowVpn={Boolean(status.allowVpn)} listening={listening} refreshKey={pairingRound} onChange={setVpnPairing} />

      <div className={styles.studioSplit}>
        <DevicesPairing canPair={!blockedReason} blockedReason={blockedReason} onOffer={() => setPairingRound(round => round + 1)} vpnPairing={vpnPairing} />
        <div className={styles.sideCol}>
          <DesktopName current={status.desktopName} />
          <PhoneTyping panes={status.phoneWritePanes} />
        </div>
      </div>

      <DevicesList devices={devices} maxDevices={status.maxDevices} />

      <Panel title={t('devices.scope.title')} label={t('devices.scope.title')}>
        <div className={styles.scope}>
          <div className={styles.scopeCol} data-tone="allow">
            <h3 className={styles.scopeHeading}>
              <Check size={13} aria-hidden="true" />
              <span>{t('devices.scope.can')}</span>
            </h3>
            <ul className={styles.chipList} data-testid="devices-scope-can">
              {REMOTE_SUBSCRIPTIONS.map(id => <li key={id} className={styles.scopeChip}>{t(`devices.scope.subscriptions.${id}`)}</li>)}
              {REMOTE_COMMANDS.map(id => <li key={id} className={styles.scopeChip}>{t(`devices.scope.commands.${COMMAND_KEYS[id]}`)}</li>)}
            </ul>
          </div>
          <div className={styles.scopeCol} data-tone="deny">
            <h3 className={styles.scopeHeading}>
              <Lock size={13} aria-hidden="true" />
              <span>{t('devices.scope.cannot')}</span>
            </h3>
            <ul className={styles.chipList} data-testid="devices-scope-cannot">
              {REMOTE_FORBIDDEN.map(id => <li key={id} className={styles.scopeChip}>{t(`devices.scope.forbidden.${FORBIDDEN_KEYS[id]}`)}</li>)}
            </ul>
            <p className={styles.scopeNote}>
              <Shield size={12} aria-hidden="true" />
              <span>{t('devices.scope.deskOnly')}</span>
            </p>
          </div>
        </div>
      </Panel>
    </div>

    {firewallOpen ? <Dialog title={t('devices.firewall.title')} size="sm" testId="devices-firewall" onClose={() => setFirewallOpen(false)}
      footer={<>
        <Button autoFocus onClick={() => setFirewallOpen(false)}>{t('devices.pairing.cancel')}</Button>
        <Button variant="primary" onClick={() => { rememberFirewallExplained(); setFirewallOpen(false); void setEnabled(true) }}>{t('devices.firewall.confirm')}</Button>
      </>}>
      <div className={styles.stack}>
        <p>{windows ? t('devices.firewall.windowsAsk') : t('devices.firewall.otherAsk')}</p>
        {windows ? <p>{t('devices.firewall.windowsPublic')}</p> : null}
        <p>{t('devices.firewall.internet')}</p>
        <p className={styles.meta}>{t('devices.firewall.later')}</p>
      </div>
    </Dialog> : null}
  </section>
}

/** The name phones see. "OXESpace" until the person picks one; the host name is never offered or sent. */
function DesktopName({ current }: { current: string }): ReactElement {
  const { t } = useTranslation('settings')
  const [edited, setEdited] = useState<string | null>(null)
  const draft = edited ?? current
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const trimmed = draft.trim()
  const invalid = !trimmed ? t('devices.name.empty') : trimmed.length > REMOTE_MAX_DESKTOP_NAME_LENGTH ? t('devices.name.tooLong', { max: REMOTE_MAX_DESKTOP_NAME_LENGTH }) : ''
  const save = async (name: string | null): Promise<void> => {
    setBusy(true); setError('')
    try {
      const status = await remoteApi()!.setDesktopName({ name })
      useRemoteStore.getState().apply({ status })
      setEdited(null)
      toast({ title: t('devices.name.saved', { name: status.desktopName }), intent: 'success', duration: 2500 })
    } catch (cause) { setError(t('devices.name.failed', { error: errorText(cause) })) } finally { setBusy(false) }
  }
  return <Panel title={t('devices.name.title')} label={t('devices.name.title')}>
    <form className={styles.stack} onSubmit={event => { event.preventDefault(); if (!invalid && trimmed !== current) void save(trimmed) }}>
      <TextField label={t('devices.name.label')} hint={t('devices.name.hint')} error={draft !== current ? invalid || undefined : undefined} value={draft}
        maxLength={REMOTE_MAX_DESKTOP_NAME_LENGTH} onChange={event => setEdited(event.currentTarget.value)} />
      <div className={styles.actions}>
        <Button type="submit" size="sm" variant="primary" loading={busy} disabled={busy || !!invalid || trimmed === current}>{t('devices.name.save')}</Button>
        {current !== REMOTE_DEFAULT_DESKTOP_NAME ? <Button size="sm" disabled={busy} onClick={() => void save(null)}>{t('devices.name.reset', { name: REMOTE_DEFAULT_DESKTOP_NAME })}</Button> : null}
      </div>
    </form>
    {error ? <ErrorState compact title={error} /> : null}
  </Panel>
}

/** Which terminals a phone may type into: set per pane from its ⋯ menu, off again when the app restarts. */
function PhoneTyping({ panes }: { panes: string[] }): ReactElement {
  const { t } = useTranslation('settings')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const stopAll = async (): Promise<void> => {
    setBusy(true); setError('')
    try {
      for (const paneId of panes) useRemoteStore.getState().apply({ status: await remoteApi()!.setPhoneWrite({ paneId, allowed: false }) })
    } catch (cause) { setError(t('devices.typing.failed', { error: errorText(cause) })) } finally { setBusy(false) }
  }
  return <Panel title={t('devices.typing.title')} label={t('devices.typing.title')}>
    <div className={styles.stack}>
      <p className={styles.meta} data-testid="devices-typing">{panes.length ? t('devices.typing.some', { count: panes.length }) : t('devices.typing.none')}</p>
      {panes.length ? <div className={styles.actions}><Button size="sm" variant="secondary" loading={busy} onClick={() => void stopAll()}>{t('devices.typing.stopAll')}</Button></div> : null}
      {error ? <ErrorState compact title={error} /> : null}
    </div>
  </Panel>
}
