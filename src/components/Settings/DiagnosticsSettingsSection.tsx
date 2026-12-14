import { Download, RefreshCw } from 'lucide-react'
import { useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Meter } from '../../ui'
import { humanizeError } from '../../utils/humanizeError'
import { AgentProcessesSection } from './AgentProcessesSection'
import { SettingsContentHeader } from './SettingsContentHeader'

export function DiagnosticsSettingsSection(): ReactElement {
  const { t } = useTranslation('settings')
  const [snapshot, setSnapshot] = useState<import('../../../shared/types/diagnostics').DiagnosticsSnapshot | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const refresh = (): void => {
    setNotice(null)
    void window.oxe.diagnostics.getSnapshot().then(setSnapshot).catch((error) => setNotice(humanizeError(error)))
  }

  useEffect(refresh, [])

  const exportReport = (): void => {
    setNotice(null)
    void window.oxe.diagnostics.exportReport()
      .then((path) => setNotice(path ? t('diagnostics.savedReport', { path }) : t('diagnostics.exportCancelled')))
      .catch((error) => setNotice(humanizeError(error)))
  }

  const failing = snapshot?.checks.filter((check) => check.tone === 'error').length ?? 0
  const warning = snapshot?.checks.filter((check) => check.tone === 'warning').length ?? 0
  const failingText = t('diagnostics.failing', { count: failing })
  const warningText = t('diagnostics.warning', { count: warning })
  const summary = !snapshot
    ? t('diagnostics.checking')
    : failing > 0
      ? `${failingText}${warning > 0 ? ` · ${warningText}` : ''}`
      : warning > 0 ? warningText : t('diagnostics.allPassing', { count: snapshot.checks.length })

  return (
    <section className="settings-modal-content" aria-labelledby="settings-diagnostics-title">
      <SettingsContentHeader
        kicker={t('diagnostics.kicker')}
        title={t('diagnostics.title')}
        titleId="settings-diagnostics-title"
        description={t('diagnostics.description')}
        actions={
          <Button variant="secondary" size="sm" onClick={refresh} title={t('diagnostics.refreshTitle')}>
            <RefreshCw size={14} aria-hidden="true" />
            <span>{t('diagnostics.refresh')}</span>
          </Button>
        }
      />
      <div className="settings-content-body">
        <div className="diagnostics-hero" data-testid="diagnostics-summary">
          <div className="diagnostics-hero-text">
            <strong>{summary}</strong>
            <span>{t('diagnostics.collected')}</span>
          </div>
          <div className="diagnostics-hero-badges">
            {failing > 0 ? <span className="diagnostics-badge tone-error">{failingText}</span> : null}
            {warning > 0 ? <span className="diagnostics-badge tone-warning">{warningText}</span> : null}
            {snapshot && failing === 0 && warning === 0 ? <span className="diagnostics-badge tone-ok">{t('diagnostics.healthy')}</span> : null}
          </div>
          {snapshot && snapshot.checks.length > 0 ? (() => {
            const healthy = Math.max(0, snapshot.checks.length - failing - warning)
            const healthPct = Math.round((healthy / snapshot.checks.length) * 100)
            const healthIntent = failing > 0 ? 'danger' : warning > 0 ? 'warning' : 'success'
            return (
              <div className="diagnostics-health-bar">
                <Meter
                  label={t('liveStudios.doctor.label')}
                  value={healthPct}
                  intent={healthIntent}
                  detail={`${healthy}/${snapshot.checks.length}`}
                />
              </div>
            )
          })() : null}
        </div>

        {snapshot?.mcpOperations && !!(snapshot.mcpOperations.calls || snapshot.mcpOperations.admission?.attempts || snapshot.mcpOperations.admission?.listRequests) && (
          <details className="diagnostics-checks" data-testid="diagnostics-mcp-operations">
            <summary>{t('diagnostics.mcpWindow', { count: snapshot.mcpOperations.calls })}</summary>
            <p>{t('diagnostics.mcpCounts', { ...snapshot.mcpOperations })}</p>
            {snapshot.mcpOperations.admission && <p>{t('diagnostics.mcpAdmission', { ...snapshot.mcpOperations.admission })}</p>}
            <p>{t('diagnostics.mcpLatency', {
              p50: snapshot.mcpOperations.p50 ?? '—', p95: snapshot.mcpOperations.p95 ?? '—',
              p99: snapshot.mcpOperations.p99 ?? '—', bytes: snapshot.mcpOperations.bytes.toLocaleString()
            })}</p>
            <details>
              <summary>{t('diagnostics.mcpByTool')}</summary>
              {snapshot.mcpOperations.tools.map(tool => (
                <div className="diagnostics-check" key={tool.tool}>
                  <span className="diagnostics-check-label">{tool.tool}</span>
                  <span>{t('diagnostics.mcpTool', tool)}</span>
                </div>
              ))}
            </details>
            <details>
              <summary>{t('diagnostics.mcpRecent')}</summary>
              {snapshot.mcpOperations.recent.map(op => (
                <div className="diagnostics-check" key={op.operationId} title={op.operationId}>
                  <span className="diagnostics-check-label">{new Date(op.startedAt).toLocaleTimeString()} · {op.tool}</span>
                  <span>{op.origin} · {op.state} · {op.operationId.slice(0, 8)}</span>
                </div>
              ))}
            </details>
          </details>
        )}
        <div className="diagnostics-checks" data-testid="diagnostics-checks">
          {snapshot
            ? snapshot.checks.map((check) => (
              <div key={check.id} className={`diagnostics-check tone-${check.tone}`}>
                <span className="diagnostics-check-dot" aria-hidden="true" />
                <span className="diagnostics-check-label">{check.label}</span>
                <span className="diagnostics-check-detail" title={check.detail}>{check.detail}</span>
              </div>
            ))
            : [0, 1, 2, 3].map((i) => <div key={i} className="diagnostics-check is-loading" aria-hidden="true" />)}
        </div>

        {snapshot ? (
          <dl className="diagnostics-env" data-testid="diagnostics-env">
            <div><dt>OXESpace</dt><dd>{snapshot.appVersion}</dd></div>
            <div><dt>Electron</dt><dd>{snapshot.electronVersion}</dd></div>
            <div><dt>Node</dt><dd>{snapshot.nodeVersion}</dd></div>
            <div><dt>{t('diagnostics.platform')}</dt><dd>{snapshot.platform} {snapshot.arch}</dd></div>
            <div><dt>{t('diagnostics.workspaces')}</dt><dd>{snapshot.workspaceCount}</dd></div>
          </dl>
        ) : null}

        {notice ? <div className="settings-callout" role="status">{notice}</div> : null}

        <div className="settings-inline-actions">
          <Button variant="primary" onClick={exportReport}>
            <Download size={14} aria-hidden="true" /> {t('diagnostics.export')}
          </Button>
        </div>

        <AgentProcessesSection />
      </div>
    </section>
  )
}
