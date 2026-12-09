import { AlertTriangle, ArrowUpCircle, Download, RefreshCw } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useUpdaterStore } from '../../store/updater.store'
import { Badge, Button, Popover } from '../../ui'
import { useApprovalsStore } from '../Approvals/approvals.store'
import { ExternalAnchor } from '../ExternalLinks/ExternalAnchor'
import { updateChipView } from './updateChip'
import styles from './AppUpdateIndicator.module.css'

const RELEASE_URL = 'https://github.com/propagno/oxespace/releases/latest'

export function AppUpdateIndicator(): ReactElement | null {
  const { t } = useTranslation()
  const app = useUpdaterStore(state => state.app)
  const quitAndInstall = useUpdaterStore(state => state.quitAndInstall)
  const dismissBanner = useUpdaterStore(state => state.dismissBanner)
  const criticalHold = useApprovalsStore(state => state.queue.some(req => req.risk === 'critical'))
  const [open, setOpen] = useState(false)

  const chip = updateChipView(app, { criticalHold })
  if (!chip) return null
  const manual = app.installMode === 'manual'
  const statusIcon = app.status === 'downloading'
    ? <Download size={14} aria-hidden="true" />
    : app.status === 'error'
      ? <AlertTriangle size={14} aria-hidden="true" />
      : <ArrowUpCircle size={14} aria-hidden="true" />

  return <div className="app-update-indicator">
    <Popover open={open} onOpenChange={setOpen} align="end" label={t('updates.app.title')}
      trigger={<Button variant="ghost" size="sm" square className={styles.trigger} data-status={app.status} aria-label={chip.label} title={chip.label}
        icon={statusIcon}>
        <span className="app-update-dot" aria-hidden="true" />
      </Button>}>
      <div className="app-update-popover">
        <div className={styles.head}>
          <span className={styles.iconTile} data-status={app.status} aria-hidden="true">
            {statusIcon}
          </span>
          <div className={styles.headCopy}>
            <div className={styles.titleRow}>
              <strong>OXESpace</strong>
              {app.availableVersion && <Badge intent={app.status === 'error' ? 'danger' : 'accent'}>v{app.availableVersion}</Badge>}
            </div>
            <p className={styles.subtitle}>{manual ? t('updates.app.manual') : chip.label}</p>
          </div>
        </div>
        {manual || app.status === 'error' ? (
          <div className={styles.footer}>
            <ExternalAnchor href={RELEASE_URL} source="app">{t('updates.chip.openReleases')} <ArrowUpCircle size={13} /></ExternalAnchor>
          </div>
        ) : app.status === 'downloaded' ? (
          <div className={styles.footer}>
            <Button size="sm" variant="ghost" onClick={() => { dismissBanner(); setOpen(false) }}>{t('updates.chip.later')}</Button>
            <Button size="sm" variant="primary" icon={<RefreshCw size={13} />} onClick={() => void quitAndInstall()}>{t('updates.chip.restartNow')}</Button>
          </div>
        ) : null}
      </div>
    </Popover>
  </div>
}
