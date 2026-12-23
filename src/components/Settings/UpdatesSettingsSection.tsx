import { ArrowUpCircle, Download, Package, RefreshCw } from 'lucide-react'
import { useEffect, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { APP_VERSION } from '../../lib/appVersion'
import { useUpdaterStore } from '../../store/updater.store'
import { Button, InfoHint, Meter } from '../../ui'
import { ExternalAnchor } from '../ExternalLinks/ExternalAnchor'
import { AboutColophonCard } from './AboutColophonCard'
import { SettingsContentHeader } from './SettingsContentHeader'
import { UpdatePreferences } from './UpdatePreferences'

export function UpdatesSettingsSection(): ReactElement {
  const app = useUpdaterStore((s) => s.app)
  const bootstrap = useUpdaterStore((s) => s.bootstrap)
  const checkAppUpdates = useUpdaterStore((s) => s.checkAppUpdates)
  const quitAndInstall = useUpdaterStore((s) => s.quitAndInstall)
  const downloadAppUpdate = useUpdaterStore((s) => s.downloadAppUpdate)
  const setUpdatePreferences = useUpdaterStore((s) => s.setUpdatePreferences)
  const { t } = useTranslation('settings')

  useEffect(() => {
    if (typeof window !== 'undefined' && typeof window.oxe?.app?.getUpdateState === 'function') bootstrap()
  }, [bootstrap])

  const manualInstall = app.installMode === 'manual' || app.status === 'disabled'
  const preferences = app.preferences ?? { mode: 'auto' as const, pinnedVersion: null, channel: 'stable' as const }
  const pinned = preferences.pinnedVersion !== null
  const asksToDownload = !manualInstall && (preferences.mode !== 'auto' || pinned)
  const isDevBuild = app.status === 'disabled'
  const versionLabel = app.currentVersion === 'dev' || !app.currentVersion
    ? `v${APP_VERSION}`
    : `v${app.currentVersion}`

  const appStatusLabel = (() => {
    switch (app.status) {
      case 'disabled':
        return t('updates.status.disabled')
      case 'checking':
        return t('updates.status.checking')
      case 'available':
        return t(manualInstall ? 'updates.status.availableManual' : asksToDownload ? 'updates.status.availableAsk' : 'updates.status.availableAuto', { version: app.availableVersion })
      case 'downloading':
        return app.availableVersion ? t('updates.status.downloading', { version: app.availableVersion, percent: app.progress ?? 0 }) : t('updates.status.downloadingUnknown', { percent: app.progress ?? 0 })
      case 'downloaded':
        return t('updates.status.downloaded', { version: app.availableVersion })
      case 'not-available':
        return t('updates.status.notAvailable')
      case 'error':
        return t('updates.status.error')
      default:
        return t('updates.status.idle')
    }
  })()

  const appPillClass = isDevBuild
    ? 'muted'
    : app.status === 'downloaded' || app.status === 'available' || app.status === 'downloading'
      ? 'warn'
      : app.status === 'not-available'
        ? 'ok'
        : app.status === 'error'
          ? 'err'
          : 'muted'

  const appPillLabel = t(isDevBuild
    ? 'updates.pill.devBuild'
    : app.status === 'not-available'
      ? 'updates.pill.upToDate'
      : app.status === 'available'
        ? 'updates.pill.update'
        : app.status === 'downloaded'
          ? 'updates.pill.ready'
          : app.status === 'downloading'
            ? 'updates.pill.downloading'
            : app.status === 'checking'
              ? 'updates.pill.checking'
              : app.status === 'error'
                ? 'updates.pill.error'
                : 'updates.pill.idle')

  return (
    <section className="settings-modal-content" aria-labelledby="settings-updates-title">
      <SettingsContentHeader
        kicker={t('updates.kicker')}
        title={t('center.pages.about.label', { defaultValue: t('updates.title') })}
        titleId="settings-updates-title"
        description={t('updates.description')}
      />

      <div className="settings-content-body settings-form settings-updates-form">
        <AboutColophonCard />
        <h3 className="settings-update-group-label">{t('updates.group')}</h3>
        <div className="settings-update-group">
          <article
            className={`settings-update-card${isDevBuild ? ' is-dev' : ''}`}
            data-testid="settings-app-update"
            data-status={app.status}
          >
            <div className="settings-update-card-head">
              <span className="settings-update-icon app" aria-hidden="true">
                <ArrowUpCircle size={16} />
              </span>
              <div>
                <span className="settings-title-row">
                  <strong>OXESpace</strong>
                  <InfoHint field={t('updates.title')} content={t(manualInstall ? 'updates.hint.manual' : asksToDownload ? 'updates.hint.ask' : 'updates.hint.auto')} />
                </span>
                <span>{versionLabel}</span>
              </div>
              <span className={`settings-status-pill ${appPillClass}`} data-testid="app-update-pill">
                {appPillLabel}
              </span>
            </div>
            <p className="settings-update-status">{appStatusLabel}</p>
            {app.status === 'downloading' && app.progress != null ? (
              <div className="settings-progress">
                <Meter label={t('updates.downloadingLabel')} value={app.progress} detail={`${Math.round(app.progress)}%`} />
              </div>
            ) : null}
            {app.error && app.status === 'error' ? (
              <p className="settings-error" data-testid="app-update-error">{app.error}</p>
            ) : null}
            {app.preferences ? (
              <UpdatePreferences preferences={preferences} currentVersion={app.currentVersion} onChange={(next) => void setUpdatePreferences(next)} />
            ) : null}
            <div className="settings-update-actions">
              {asksToDownload && app.status === 'available' ? (
                <Button variant="primary" onClick={() => void downloadAppUpdate()} data-testid="btn-download-app-update">
                  <Download size={14} aria-hidden="true" />
                  {t('updates.download', { version: app.availableVersion })}
                </Button>
              ) : null}
              <Button
                variant="secondary"
                disabled={app.status === 'checking' || app.status === 'downloading'}
                onClick={() => void checkAppUpdates()}
                data-testid="btn-check-app-updates"
                title={t('updates.checkTitle')}
              >
                <RefreshCw size={14} aria-hidden="true" />
                {t('updates.check')}
              </Button>
              {app.status === 'downloaded' ? (
                <Button
                  variant="primary"
                  onClick={() => void quitAndInstall()}
                  data-testid="btn-install-app-update"
                >
                  <Download size={14} aria-hidden="true" />
                  {t('updates.restartInstall')}
                </Button>
              ) : null}
              {manualInstall && app.status === 'available' ? <ExternalAnchor className="settings-btn primary" href="https://github.com/propagno/oxespace/releases/latest" source="app"><Download size={14} aria-hidden="true" /> {t('updates.openReleases')}</ExternalAnchor> : null}
            </div>
          </article>
        </div>

        <h3 className="settings-update-group-label">{t('updates.bundled.group')}</h3>
        <article className="settings-update-card bundled" data-testid="settings-bundled-tools">
          <div className="settings-update-card-head">
            <span className="settings-update-icon bundled" aria-hidden="true">
              <Package size={16} />
            </span>
            <div>
              <strong>{t('updates.bundled.title')}</strong>
              <span>{t('updates.bundled.subtitle')}</span>
            </div>
            <span className="settings-status-pill ok">{t('updates.bundled.included')}</span>
          </div>
          <ul className="settings-bundled-list">
            <li>
              <strong>Caveman</strong>
              <span>{t('updates.bundled.caveman')}</span>
            </li>
          </ul>
        </article>
      </div>
    </section>
  )
}
