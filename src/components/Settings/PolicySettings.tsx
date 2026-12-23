import { useEffect, useState, type ReactElement } from 'react'
import { RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PolicyLayer, PolicyView } from '../../../shared/policy'
import { Button, ErrorState, InfoHint, Notice } from '../../ui'
import { PolicyTrustStudio } from './PolicyTrustStudio'

/** Read only: shows which policy files apply and what they block. Nothing here writes a policy. */
export function PolicySettings({ workspaceId, scope = 'workspace', hideHeading = false }: { workspaceId?: string; scope?: 'application' | 'workspace'; hideHeading?: boolean }): ReactElement {
  const { t } = useTranslation('settings')
  const label = (layer: PolicyLayer): string => t(`policy.layers.${layer}.label`)
  const [view, setView] = useState<PolicyView | null>(null)
  const [error, setError] = useState('')
  const [reloads, setReloads] = useState(0)
  useEffect(() => {
    let current = true
    Promise.resolve(window.oxe?.policy?.get?.(workspaceId)).then(
      next => { if (current) { setView(next ?? null); setError('') } },
      (cause: unknown) => { if (current) setError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { current = false }
  }, [workspaceId, reloads])

  return <section className="settings-general" data-testid="policy-settings">{hideHeading ? null : <div className="settings-title-row"><h2>{scope === 'application' ? t('center.pages.policy.label') : t('policy.title')}</h2><InfoHint field={scope === 'application' ? t('center.pages.policy.label') : t('policy.title')} content={t('policy.intro')} /></div>}
    <PolicyTrustStudio policy={view} />
    {error ? <ErrorState compact title={error} /> : null}
    {view?.problems.map(problem => <Notice key={problem} intent="warning">{t('policy.notApplied', { problem })}</Notice>)}
    {(view?.locations ?? []).map(({ layer, path }) => {
      const source = view?.sources.find(item => item.path === path)
      return <div key={path}>
        <div className="settings-title-row">
          <h3>{label(layer)}{source?.organization ? ` · ${source.organization}` : ''}</h3>
          <InfoHint field={label(layer)} content={t(`policy.layers.${layer}.hint`)} />
        </div>
        <div className="settings-general-card"><div style={{ width: '100%' }}>
          <p title={path}><code>{path}</code></p>
          {!source ? (view?.problems.some(problem => problem.startsWith(path)) ? <p>{t('policy.fileError')}</p> : <Notice intent="info">{t('policy.noFile')}</Notice>)
            : source.rules.length === 0 ? <p>{t('policy.noRules')}</p>
              : <ul className="diagnostics-checks" aria-label={t('policy.rules', { layer: label(layer) })}>
                {source.rules.map((rule, index) => <li key={index} className={`diagnostics-check tone-${rule.effect === 'deny' ? 'warning' : 'ok'}`}>
                  <span className="diagnostics-check-dot" aria-hidden="true" />
                  <span className="diagnostics-check-label">{rule.effect}</span>
                  <span className="diagnostics-check-detail">{rule.action} · {rule.resource}</span>
                </li>)}
              </ul>}
        </div></div>
      </div>
    })}
    <div className="settings-inline-actions">
      <Button variant="secondary" onClick={() => setReloads(count => count + 1)}><RefreshCw size={14} aria-hidden="true" /> {t('policy.reload')}</Button>
    </div>
  </section>
}
