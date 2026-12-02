import { useEffect, useState, useMemo } from 'react'
import { Network, RotateCw, Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { HttpAuditRow, HttpAuditView, HttpAuditHostSummary, HttpAuditQuery } from '../../../shared/types/http-audit'
import { formatRowButtonLabel, formatHeaders, formatBodySize, formatResponse, formatAgentName, formatTime } from './httpCallsModel'
import { Button, IconButton } from '../../ui/Button'
import { EmptyState, ErrorState } from '../../ui/Display'
import { useThreadStore } from '../../store/thread.store'
import './HttpCallsPanel.css'

function methodTone(method: string): 'info' | 'success' | 'warning' | 'danger' | 'neutral' {
  switch (method.toUpperCase()) {
    case 'GET':
    case 'HEAD':
    case 'OPTIONS':
      return 'info'
    case 'POST':
      return 'success'
    case 'PUT':
    case 'PATCH':
      return 'warning'
    case 'DELETE':
      return 'danger'
    default:
      return 'neutral'
  }
}

function statusTone(status: number): 'success' | 'info' | 'warning' | 'danger' {
  if (status >= 500) return 'danger'
  if (status >= 400) return 'warning'
  if (status >= 300) return 'info'
  return 'success'
}

export function HttpCallsPanel({ workspaceId, actor }: { workspaceId: string; actor?: string }) {
  const { t } = useTranslation('code')
  const [view, setView] = useState<HttpAuditView>('all')
  const [filter, setFilter] = useState('')
  const [rows, setRows] = useState<HttpAuditRow[]>([])
  const [hosts, setHosts] = useState<HttpAuditHostSummary[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [hasError, setHasError] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)
  useEffect(() => { void window.oxe?.featureUsage?.record?.('httpCalls') }, [])

  useEffect(() => {
    const off = window.oxe?.httpAudit?.onChanged?.((event) => {
      if (!event?.workspaceId || event.workspaceId === workspaceId) {
        setRefreshTick((tick) => tick + 1)
      }
    })
    return () => { off?.() }
  }, [workspaceId])

  useEffect(() => {
    let active = true
    setLoading(true)
    setHasError(false)
    const query: HttpAuditQuery = {
      workspaceId,
      ...(actor ? { actor } : {}),
      ...(view !== 'all' ? { view } : {}),
      ...(filter.trim() ? { filter: filter.trim() } : {})
    }
    const list = window.oxe?.httpAudit?.list
    if (!list) {
      setLoading(false)
      return
    }
    list(query)
      .then(page => {
        if (!active) return
        setRows(page.rows || [])
        setHosts(page.hosts || [])
        setLoading(false)
      })
      .catch(() => {
        if (!active) return
        setHasError(true)
        setLoading(false)
      })
    return () => { active = false }
  }, [workspaceId, actor, view, filter, refreshTick])

  const groupedHosts = useMemo(() => {
    const map = new Map<string, { host: string; production: boolean; rows: HttpAuditRow[] }>()
    for (const h of hosts) {
      map.set(h.host, { host: h.host, production: h.production, rows: [] })
    }
    for (const r of rows) {
      const existing = map.get(r.host)
      if (existing) {
        existing.rows.push(r)
        if (r.production) existing.production = true
      } else {
        map.set(r.host, { host: r.host, production: r.production, rows: [r] })
      }
    }
    return Array.from(map.values()).filter(g => g.rows.length > 0)
  }, [hosts, rows])

  const selectedRow = useMemo(() => rows.find(r => r.id === selectedId) || null, [rows, selectedId])
  const noStatusLabel = t('httpCalls.noStatus')
  const filterPlaceholder = t('httpCalls.filterPlaceholder')

  return (
    <div className="http-calls-panel">
      <div className="http-calls-toolbar">
        <div className="http-calls-toolbar-row">
          <div role="toolbar" className="http-calls-views">
            <button
              type="button"
              className="http-calls-view-btn"
              aria-pressed={view === 'all'}
              onClick={() => setView('all')}
            >
              {t('httpCalls.all')}
            </button>
            <button
              type="button"
              className="http-calls-view-btn"
              aria-pressed={view === 'errors'}
              onClick={() => setView('errors')}
            >
              {t('httpCalls.errors')}
            </button>
            <button
              type="button"
              className="http-calls-view-btn"
              aria-pressed={view === 'flagged'}
              onClick={() => setView('flagged')}
            >
              {t('httpCalls.flagged')}
            </button>
          </div>
          <IconButton
            size="sm"
            className="http-calls-refresh-btn"
            label={t('background.refresh')}
            title={t('background.refresh')}
            icon={<RotateCw size={12} aria-hidden="true" />}
            onClick={() => setRefreshTick((tick) => tick + 1)}
          />
        </div>
        <label className="http-calls-filter-box">
          <Search size={13} aria-hidden="true" className="http-calls-filter-icon" />
          <input
            type="text"
            className="http-calls-filter-input"
            aria-label={filterPlaceholder}
            placeholder={filterPlaceholder}
            value={filter}
            onChange={e => setFilter(e.target.value)}
          />
        </label>
      </div>

      <div className="http-calls-content">
        {hasError ? (
          <ErrorState title={t('httpCalls.error')} compact />
        ) : !loading && rows.length === 0 ? (
          filter.trim() || view !== 'all' ? (
            <EmptyState
              icon={<Network size={18} aria-hidden="true" />}
              title={t('panels.httpCalls')}
              actions={<Button variant="secondary" size="sm" onClick={() => { setFilter(''); setView('all') }}>{t('httpCalls.clearFilters')}</Button>}
            >
              {t('httpCalls.emptyFiltered')}
            </EmptyState>
          ) : (
            <EmptyState
              icon={<Network size={18} aria-hidden="true" />}
              title={t('panels.httpCalls')}
            >
              {t('httpCalls.empty')}
            </EmptyState>
          )
        ) : (
          <div className="http-calls-list">
            {groupedHosts.map(group => (
              <section key={group.host} className="http-host-section">
                <div className="http-host-heading-row">
                  <h4 className="http-host-heading">{group.host}</h4>
                  {group.production && <span className="http-pill-production">{t('httpCalls.production')}</span>}
                </div>
                {group.rows.map(row => {
                  const method = (row.method || 'GET').toUpperCase()
                  const path = row.pathTemplate || '/'
                  const agentName = formatAgentName(row.agent)
                  const time = formatTime(row.at)
                  const meta = agentName ? `${agentName} · ${time}` : time
                  return (
                    <button
                      key={row.id}
                      type="button"
                      className={`http-call-row ${selectedId === row.id ? 'selected' : ''}`}
                      onClick={() => setSelectedId(row.id)}
                      aria-label={formatRowButtonLabel(row, noStatusLabel)}
                    >
                      <div className="http-call-row-main">
                        <span className="http-call-row-request">
                          <span className={`http-method-badge tone-${methodTone(method)}`}>{method}</span>
                          <span className="http-call-path" title={path}>{path}</span>
                        </span>
                        <span className="http-call-row-meta">
                          {row.status != null ? (
                            <span className={`http-status-badge tone-${statusTone(row.status)}`}>{row.status}</span>
                          ) : (
                            <span className="sr-only">{noStatusLabel}</span>
                          )}
                          <span className="http-call-meta-text">{meta}</span>
                        </span>
                      </div>
                      {(row.plainHttpExternal || row.insecure) && (
                        <div className="http-call-row-pills">
                          {row.plainHttpExternal && <span className="http-pill-warning">{t('httpCalls.notEncrypted')}</span>}
                          {row.insecure && <span className="http-pill-warning">{t('httpCalls.tlsNotChecked')}</span>}
                        </div>
                      )}
                    </button>
                  )
                })}
              </section>
            ))}
          </div>
        )}

        {selectedRow && (
          <aside className="http-call-detail">
            {selectedRow.headerNames && selectedRow.headerNames.length > 0 && (
              <div className="http-detail-headers">{formatHeaders(selectedRow.headerNames)}</div>
            )}
            {selectedRow.hasBody && selectedRow.bodyBytes != null && (
              <div>{formatBodySize(selectedRow.bodyBytes)}</div>
            )}
            {selectedRow.status != null ? (
              <div>{formatResponse(selectedRow.status, selectedRow.durationMs, noStatusLabel)}</div>
            ) : (
              <div>{noStatusLabel}</div>
            )}
            {(selectedRow.sourceKind === 'rollout' || selectedRow.agent === 'codex') && (
              <div>{t('httpCalls.readAfterTurn')}</div>
            )}
            {selectedRow.production && (
              <div className="http-callout-warning">{t('httpCalls.productionCallout')}</div>
            )}
            {selectedRow.plainHttpExternal && (
              <div className="http-callout-warning">{t('httpCalls.plainHttpCallout')}</div>
            )}
            {selectedRow.commandRedacted && (
              <pre>
                <code>{selectedRow.commandRedacted}</code>
              </pre>
            )}
            {selectedRow.actor?.kind === 'thread' && selectedRow.actor.id && (
              <button
                type="button"
                onClick={() => void useThreadStore.getState().select(selectedRow.actor.id)}
              >
                {t('httpCalls.openConversation')}
              </button>
            )}
          </aside>
        )}
      </div>
    </div>
  )
}
