import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { AlertTriangle, Check, Circle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { RemoteVpnDiagnostics } from '../../../shared/types/remote'
import { Button, InfoHint, Panel } from '../../ui'
import { remoteApi } from '../../store/remote.store'
import styles from './DevicesSettings.module.css'

/**
 * Front D1 · Guided VPN: reach this computer from a phone away from home through the person's own VPN (Tailscale,
 * WireGuard, ZeroTier). Read only: each step says what is done and what to do next; the switches and the firewall
 * repair stay where they are. Hidden in an app without the read (`vpnDiagnostics` is optional) or when it fails.
 */
export function DevicesVpn({ allowVpn, listening, refreshKey = 0, onChange }: { allowVpn: boolean; listening: boolean; refreshKey?: number
  /** Whether a pairing QR can name the VPN address. */
  onChange?: (canPairOverVpn: boolean) => void }): ReactElement | null {
  const { t } = useTranslation('settings')
  const [result, setResult] = useState<RemoteVpnDiagnostics | null>(null)
  const [checking, setChecking] = useState(false)
  const seqRef = useRef(0)

  const read = useCallback(async (): Promise<void> => {
    const diagnose = remoteApi()?.vpnDiagnostics
    if (!diagnose) return
    const seq = ++seqRef.current
    setChecking(true)
    try {
      const next = await diagnose()
      if (seq !== seqRef.current) return
      setResult(next ?? null)
      onChange?.(Boolean(next?.canPairOverVpn))
    } catch {
      if (seq !== seqRef.current) return
      onChange?.(false)
    } finally {
      if (seq === seqRef.current) setChecking(false)
    }
  }, [onChange])
  // Again whenever the opt-in, listener, or firewall rule changes: all move the steps.
  useEffect(() => {
    const diagnose = remoteApi()?.vpnDiagnostics
    if (!diagnose) return
    const seq = ++seqRef.current
    diagnose().then(next => {
      if (seq !== seqRef.current) return
      setResult(next ?? null)
      onChange?.(Boolean(next?.canPairOverVpn))
    }, () => {
      if (seq !== seqRef.current) return
      setResult(null)
      onChange?.(false)
    })
    return () => { seqRef.current += 1 }
  }, [onChange, allowVpn, listening, refreshKey])

  if (!result) return null
  return <Panel title={<span className="settings-title-row">{t('devices.vpn.title')}<InfoHint field={t('devices.vpn.title')} content={t('devices.vpn.intro')} /></span>} label={t('devices.vpn.title')}>
    <div className={styles.stack} data-testid="devices-vpn">
      <ol className={styles.vpnSteps} aria-label={t('devices.vpn.title')}>
        {result.steps.map(step => {
          const current = step.id === result.next
          const Icon = step.state === 'done' ? Check : step.state === 'warning' ? AlertTriangle : Circle
          const text = step.id === 'firewall' && step.state === 'warning'
            ? t(result.networkCategory === 'public' ? 'devices.vpn.steps.firewall.public' : 'devices.vpn.steps.firewall.blocked')
            : t(step.id === 'pair' || step.state !== 'done' ? `devices.vpn.steps.${step.id}.todo` : `devices.vpn.steps.${step.id}.done`, { name: result.adapter?.name ?? '', address: result.adapter?.address ?? '', port: result.port ?? '' })
          return <li key={step.id} data-step={step.id} data-state={step.state} aria-current={current ? 'step' : undefined}>
            <Icon size={14} aria-hidden="true" /> <strong>{t(`devices.vpn.steps.${step.id}.title`)}</strong>
            <p className={styles.meta}>{text}</p>
          </li>
        })}
      </ol>
      <div className={styles.actions}>
        <Button size="sm" variant="secondary" loading={checking} onClick={() => void read()}>{t('devices.vpn.checkAgain')}</Button>
      </div>
    </div>
  </Panel>
}
