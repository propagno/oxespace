import { browserRecipe, type RecordedAction } from './browserRecipe'
import { Copy, Network, Terminal, AlertTriangle, AlertCircle, Info, MessageSquare, Trash2 } from 'lucide-react'
import { useEffect, useEffectEvent, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  BrowserPreviewAgentAction,
  BrowserPreviewConsoleRow,
  BrowserPreviewEvent,
  BrowserPreviewGrant,
  BrowserPreviewNetworkRow
} from '../../../shared/types/browser-preview'
import { useThreadStore } from '../../store/thread.store'
import { sendTerminalSelectionToChat } from '../Terminal/terminalToChat'
import { IconButton, copyText, Avatar, Badge, Button, SearchInput, toast } from '../../ui'
import './AgentBrowserChrome.css'

export interface AgentBrowserChromeProps {
  ownerKey: string
  tabId: string
  agentName: string
  previewUrl?: string | null
  footerLeft?: ReactElement | null
  children?: ReactNode
}

export type ConsoleLevelFilter = 'all' | 'error' | 'warning' | 'info'

export interface ConsoleEntry {
  row: BrowserPreviewConsoleRow
  at: number
  eventType: 'console' | 'page-error'
}

/** Formats a Browser console/page error into a structured prompt snippet for OxeChat. */
export function formatConsoleErrorForAgent(row: BrowserPreviewConsoleRow, previewUrl?: string | null): string {
  const lines = [
    'Browser console error:',
    previewUrl ? `URL: ${previewUrl}` : null,
    row.source ? `Source: ${row.line > 0 ? `${row.source}:${row.line}` : row.source}` : null,
    `Message: ${row.message}`
  ].filter((line): line is string => Boolean(line))
  return lines.join('\n')
}

const MAX_STEPS = 20
const MAX_CONSOLE_ROWS = 200
const MAX_NETWORK_ROWS = 200
const CONSOLE_MIRROR_DEDUPE_MS = 250

/**
 * Appends a console/page-error entry while suppressing the duplicate mirror event emitted
 * by BrowserPreviewService (which fires both `console` and `page-error` for the same error).
 */
export function appendConsoleEntry(
  current: readonly ConsoleEntry[],
  incoming: ConsoleEntry,
  maxRows = MAX_CONSOLE_ROWS
): ConsoleEntry[] {
  if (incoming.row.level === 'error') {
    const start = Math.max(0, current.length - 8)
    for (let i = current.length - 1; i >= start; i--) {
      const prev = current[i]
      if (
        prev.eventType !== incoming.eventType &&
        prev.row.level === 'error' &&
        prev.row.message === incoming.row.message &&
        prev.row.source === incoming.row.source &&
        prev.row.line === incoming.row.line &&
        Math.abs(incoming.at - prev.at) <= CONSOLE_MIRROR_DEDUPE_MS
      ) {
        return current as ConsoleEntry[]
      }
    }
  }
  return [...current, incoming].slice(-maxRows)
}

/** Filters console rows by severity level and case-insensitive substring query. */
export function filterConsoleRows(
  rows: readonly BrowserPreviewConsoleRow[],
  level: ConsoleLevelFilter,
  query: string
): BrowserPreviewConsoleRow[] {
  const needle = query.trim().toLowerCase()
  return rows.filter(row => {
    if (level !== 'all' && row.level !== level) return false
    if (!needle) return true
    return (
      row.message.toLowerCase().includes(needle) ||
      (row.source ? row.source.toLowerCase().includes(needle) : false)
    )
  })
}

function isConsoleRow(row: unknown): row is BrowserPreviewConsoleRow {
  return Boolean(row && typeof row === 'object' && 'level' in row && 'message' in row)
}

function isNetworkRow(row: unknown): row is BrowserPreviewNetworkRow {
  return Boolean(row && typeof row === 'object' && 'method' in row && 'url' in row)
}

export function AgentBrowserChrome({ ownerKey, tabId, agentName, previewUrl = null, footerLeft = null, children }: AgentBrowserChromeProps): ReactElement {
  const { t } = useTranslation('code')
  const [grant, setGrant] = useState<BrowserPreviewGrant | null>(null)
  const [steps, setSteps] = useState<RecordedAction[]>([])
  const recipe = useMemo(() => browserRecipe(steps), [steps])
  const [consoleEntries, setConsoleEntries] = useState<ConsoleEntry[]>([])
  const [consoleLevel, setConsoleLevel] = useState<ConsoleLevelFilter>('all')
  const [consoleQuery, setConsoleQuery] = useState('')
  const [networkRows, setNetworkRows] = useState<BrowserPreviewNetworkRow[]>([])
  const [devToolsOpen, setDevToolsOpen] = useState(false)
  const [drawer, setDrawer] = useState<'console' | 'network' | null>(null)
  const [trackedUrl, setTrackedUrl] = useState<string | null>(null)

  const [prevScope, setPrevScope] = useState({ ownerKey, tabId })
  if (prevScope.ownerKey !== ownerKey || prevScope.tabId !== tabId) {
    setPrevScope({ ownerKey, tabId })
    setGrant(null)
    setSteps([])
    setConsoleEntries([])
    setConsoleLevel('all')
    setConsoleQuery('')
    setNetworkRows([])
    setDevToolsOpen(false)
    setTrackedUrl(null)
  }

  const receiveEvent = useEffectEvent((event: BrowserPreviewEvent) => {
      if (event.ownerKey !== ownerKey) return
      if (event.type === 'session' && event.session) {
        const active = event.session.tabs.find(item => item.id === tabId)
        if (active?.url) setTrackedUrl(active.url)
        return
      }
      if (event.tabId !== tabId) return
      if (event.type === 'navigation' && event.url) {
        setTrackedUrl(event.url)
        return
      }
      if (event.type === 'grant') {
        setGrant(event.grant ?? null)
        return
      }
      if (event.type === 'broker') {
        setDevToolsOpen(event.devToolsOpen === true)
        return
      }
      if (event.type === 'agent-action' && event.action) {
        const incoming = { ...event.action, succeeded: event.phase === 'after' && event.result === 'ok' }
        if (event.result === 'denied') return
        setSteps(current => {
          const existingIndex = current.findIndex(item => item.id === incoming.id)
          if (existingIndex >= 0) {
            const next = [...current]
            next[existingIndex] = incoming
            return next
          }
          return [...current, incoming].slice(-MAX_STEPS)
        })
        return
      }
      if ((event.type === 'console' || event.type === 'page-error') && isConsoleRow(event.row)) {
        const clean: BrowserPreviewConsoleRow = {
          level: event.type === 'page-error' ? 'error' : event.row.level,
          message: event.row.message,
          source: event.row.source,
          line: event.row.line
        }
        const at = typeof event.at === 'number' ? event.at : Date.now()
        const eventType = event.type
        setConsoleEntries(current => appendConsoleEntry(current, { row: clean, at, eventType }))
        return
      }
      if (event.type === 'network' && isNetworkRow(event.row)) {
        const clean: BrowserPreviewNetworkRow = {
          method: event.row.method,
          url: event.row.url,
          status: event.row.status,
          type: event.row.type,
          ms: event.row.ms,
          ...(event.row.failed ? { failed: event.row.failed } : {}),
          ...(event.row.errorText ? { errorText: event.row.errorText } : {})
        }
        setNetworkRows(current => [...current, clean].slice(-MAX_NETWORK_ROWS))
      }
  })
  useEffect(() => window.oxe?.browserPreview?.onEvent?.(event => receiveEvent(event)), [])

  const effectiveUrl = previewUrl ?? trackedUrl
  const consoleRows = useMemo(() => consoleEntries.map(entry => entry.row), [consoleEntries])
  const filteredConsoleRows = useMemo(
    () => filterConsoleRows(consoleRows, consoleLevel, consoleQuery),
    [consoleRows, consoleLevel, consoleQuery]
  )

  const handleAskAgent = async (row: BrowserPreviewConsoleRow): Promise<void> => {
    const selection = formatConsoleErrorForAgent(row, effectiveUrl)
    const threadId = ownerKey.startsWith('thread:') ? ownerKey.slice('thread:'.length) : null
    const threadState = useThreadStore.getState()
    const matchedThread = threadId
      ? (threadState.snapshot?.thread.id === threadId ? threadState.snapshot.thread : threadState.threads.find(item => item.id === threadId))
      : undefined
    await sendTerminalSelectionToChat({
      selection,
      workspaceId: matchedThread?.workspaceId ?? (threadId ? undefined : ownerKey),
      workspaceRootPath: matchedThread?.rootPath ?? null,
      cwd: matchedThread?.ownedWorktree?.path ?? matchedThread?.rootPath ?? null
    })
  }

  const handleEnd = async (): Promise<void> => {
    await window.oxe?.browserPreview?.revokeGrant?.({ ownerKey, tabId })
    setGrant(null)
    toast({ title: t('agentBrowser.revokedToast', { agent: agentName }) })
  }

  const formatStep = (step: BrowserPreviewAgentAction): string => {
    if (step.kind === 'navigate') return t('agentBrowser.stepOpened', { target: step.label })
    if (step.kind === 'click') return t('agentBrowser.stepClicked', { label: step.label })
    if (step.kind === 'fill') {
      return step.value !== undefined
        ? t('agentBrowser.stepFilled', { label: step.label, value: step.value })
        : t('agentBrowser.stepFilledNoValue', { label: step.label })
    }
    if (step.kind === 'pressKey') return t('agentBrowser.stepPressedKey', { key: step.label })
    if (step.kind === 'uploadFile') return t('agentBrowser.stepUploadedFile', { file: step.value ?? step.label })
    return step.label
      ? t('agentBrowser.stepScrolled', { label: step.label })
      : t('agentBrowser.stepScrolledPlain')
  }

  const errorCount = consoleRows.filter(row => row.level === 'error').length
  const warningCount = consoleRows.filter(row => row.level === 'warning').length
  const sessionScope = grant?.scope === 'session'
  const filterLevels: ReadonlyArray<{ id: ConsoleLevelFilter; label: string; count?: number }> = [
    { id: 'all', label: t('agentBrowser.consoleFilter.all') },
    { id: 'error', label: t('agentBrowser.consoleFilter.errors'), count: errorCount > 0 ? errorCount : undefined },
    { id: 'warning', label: t('agentBrowser.consoleFilter.warnings'), count: warningCount > 0 ? warningCount : undefined },
    { id: 'info', label: t('agentBrowser.consoleFilter.info') }
  ]
  const filterGroupLabel = t('agentBrowser.consoleFilter.groupLabel')
  const filterSearchPlaceholder = t('agentBrowser.consoleFilter.searchPlaceholder')
  const filterSearchLabel = t('agentBrowser.consoleFilter.searchLabel')
  const clearFilterLabel = t('agentBrowser.consoleFilter.clearSearch')
  const clearConsoleLabel = t('agentBrowser.consoleFilter.clear')
  const noMatchesLabel = t('agentBrowser.consoleFilter.noMatches')

  return (
    <div className="agent-browser-chrome">
      {grant ? (
        <div className="agent-browser-strip" role="status">
          <Avatar name={agentName} size={20} />
          <span className="agent-browser-strip-text">{t('agentBrowser.usingPage', { agent: agentName })}</span>
          <span
            className="agent-browser-scope-chip"
            data-tone={sessionScope ? 'info' : 'attn'}
            title={sessionScope ? t('agentBrowser.scopeSessionHint') : t('agentBrowser.scopeActionHint')}
          >
            {sessionScope ? t('agentBrowser.scopeSession') : t('agentBrowser.scopeAction')}
          </span>
          <span className="agent-browser-strip-spacer" />
          <Button variant="secondary" size="sm" onClick={() => void handleEnd()}>
            {t('agentBrowser.end')}
          </Button>
        </div>
      ) : null}

      {devToolsOpen ? (
        <div className="agent-browser-devtools-note" role="status">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{t('agentBrowser.devToolsOpen')}</span>
        </div>
      ) : null}

      {children}
      {drawer === 'console' ? (
        <div className="agent-browser-drawer">
          <div className="agent-browser-console-toolbar" data-ui="console-filter-toolbar">
            <div className="agent-browser-console-filters" role="group" aria-label={filterGroupLabel}>
              {filterLevels.map(level => (
                <Button
                  key={level.id}
                  variant="ghost"
                  size="sm"
                  className="agent-browser-console-filter-chip"
                  data-level-filter={level.id}
                  aria-pressed={consoleLevel === level.id}
                  onClick={() => setConsoleLevel(level.id)}
                >
                  <span>{level.label}</span>
                  {level.count !== undefined ? (
                    <Badge intent={level.id === 'error' ? 'danger' : 'warning'}>{level.count}</Badge>
                  ) : null}
                </Button>
              ))}
            </div>
            <div className="agent-browser-console-tools">
              <SearchInput
                size="sm"
                className="agent-browser-console-search"
                data-ui="console-filter-search"
                value={consoleQuery}
                onChange={setConsoleQuery}
                aria-label={filterSearchLabel}
                placeholder={filterSearchPlaceholder}
                clearLabel={clearFilterLabel}
              />
              <Button
                variant="ghost"
                size="sm"
                className="agent-browser-console-clear"
                data-ui="console-clear"
                disabled={consoleRows.length === 0}
                onClick={() => setConsoleEntries([])}
              >
                <Trash2 size={12} aria-hidden="true" />
                <span>{clearConsoleLabel}</span>
              </Button>
            </div>
          </div>
          {consoleRows.length === 0 ? (
            <p className="agent-browser-drawer-blank">{t('agentBrowser.emptyLog')}</p>
          ) : filteredConsoleRows.length === 0 ? (
            <p className="agent-browser-drawer-blank">{noMatchesLabel}</p>
          ) : (
            <ul className="agent-browser-log-list" role="list">
              {filteredConsoleRows.map((row, index) => {
                const location = row.source ? (row.line > 0 ? `${row.source}:${row.line}` : row.source) : null
                return (
                  <li key={index} className="agent-browser-console-row" data-level={row.level}>
                    <div className="agent-browser-console-main">
                      <span className="agent-browser-console-icon" aria-hidden="true">
                        {row.level === 'error' ? (
                          <AlertCircle size={12} />
                        ) : row.level === 'warning' ? (
                          <AlertTriangle size={12} />
                        ) : (
                          <Info size={12} />
                        )}
                      </span>
                      <span className="agent-browser-console-msg">{row.message}</span>
                    </div>
                    {location || row.level === 'error' ? (
                      <div className="agent-browser-console-meta">
                        {location ? (
                          <span className="agent-browser-console-loc" title={location}>
                            {location}
                          </span>
                        ) : (
                          <span className="agent-browser-console-loc" />
                        )}
                        {row.level === 'error' ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="agent-browser-console-ask"
                            data-ui="console-ask-agent"
                            title={t('agentBrowser.askAgentTitle')}
                            onClick={() => void handleAskAgent(row)}
                          >
                            <MessageSquare size={11} aria-hidden="true" />
                            <span>{t('agentBrowser.askAgent')}</span>
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      ) : null}

      {drawer === 'network' ? (
        <div className="agent-browser-drawer">
          {networkRows.length === 0 ? (
            <p className="agent-browser-drawer-blank">{t('agentBrowser.emptyLog')}</p>
          ) : (
            <ul className="agent-browser-log-list" role="list">
              {networkRows.map((row, index) => (
                <li key={index} className="agent-browser-network-row">
                  <Badge>{row.method}</Badge>
                  <details className="agent-browser-network-url" key={row.url}>
                    <summary title={row.url}><bdi dir="ltr">{row.url}</bdi></summary>
                  </details>
                  <Badge intent={row.status !== null && row.status >= 400 ? 'danger' : undefined}>
                    {row.status !== null ? String(row.status) : row.failed ?? '—'}
                  </Badge>
                  <span className="agent-browser-network-meta">{row.type}</span>
                  {row.ms !== null ? (
                    <span className="agent-browser-network-meta">{t('agentBrowser.ms', { ms: row.ms })}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <div className="agent-browser-footer">
        {steps.length > 0 ? (
          <ul className="agent-browser-steps" role="list" aria-label={t('agentBrowser.stepsLabel')}>
            {steps.map((step, index) => (
              <li
                key={step.id}
                className="agent-browser-step"
                aria-current={index === steps.length - 1 ? 'step' : undefined}
              >
                {formatStep(step)}
              </li>
            ))}
          </ul>
        ) : (
          footerLeft
        )}
        <div className="agent-browser-chips">
          {recipe && (
            <IconButton
              size="sm"
              variant="ghost"
              icon={<Copy size={13} aria-hidden="true" />}
              label={t('agentBrowser.copyRecipe')}
              title={t('agentBrowser.copyRecipe')}
              onClick={() => void copyText(recipe, 'Playwright', t('agentBrowser.copiedRecipe'))}
            />
          )}
          <Button
            variant="ghost"
            size="sm"
            className="agent-browser-chip"
            aria-pressed={drawer === 'console'}
            onClick={() => setDrawer(current => (current === 'console' ? null : 'console'))}
          >
            <Terminal size={14} aria-hidden="true" /><span>{t('agentBrowser.console')}</span>
            {errorCount > 0 ? <Badge intent="danger">{errorCount}</Badge> : null}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="agent-browser-chip"
            aria-pressed={drawer === 'network'}
            onClick={() => setDrawer(current => (current === 'network' ? null : 'network'))}
          >
            <Network size={14} aria-hidden="true" /><span>{t('agentBrowser.network')}</span>
          </Button>
        </div>
      </div>
    </div>
  )
}
