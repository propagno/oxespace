import { Bot, Check, ChevronDown, ChevronRight, ExternalLink, Play, Plus, RefreshCw, Settings2, SquareTerminal, Palette } from 'lucide-react'
import { AgentsFullAccessSetting, NewConversationAccessSetting } from './AccessSettings'; import { ConversationSettings } from './ConversationSettings'
import { useTranslation } from 'react-i18next'
import { RichText } from '../../i18n/RichText'
import { AppearanceSettings } from './AppearanceSettings'
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { AgentProfile, AgentProvider, AgentReadiness } from '../../../shared/types/agent'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { AgentCliOnboarding, openInstallDocs } from '../Onboarding/AgentCliOnboarding'
import { CapabilityCenter } from './CapabilityCenter'
import { AgentActivitySettings } from './AgentActivitySettings'
import { useAgentStore } from '../../store/agent.store'
import { TERMINAL_PREFS_DEFAULTS, useTerminalPrefsStore, type TerminalCursorStyle, type TerminalPrefs } from '../../store/terminal-prefs.store'
import { applyWithUndo, Button, EmptyState, InfoHint, SegmentedControl, SettingRow, Slider, Switch, Select } from '../../ui'
import { SettingsSection as SettingsCard } from '../../ui/Settings'
import { ToolsSettings } from './ToolsSettings'; import { DataSettings } from './DataSettings'
import { TerminalLiveLab } from './TerminalLiveLab'
import { DiagnosticsSettingsSection } from './DiagnosticsSettingsSection'
import { NotificationsSettingsSection } from './NotificationsSettingsSection'
import { SettingsContentHeader } from './SettingsContentHeader'
import { UpdatesSettingsSection } from './UpdatesSettingsSection'
export interface SettingsModalProps {
  agentProfiles: AgentProfile[]
  agentReadiness: AgentReadiness[]
  isDiscoveringAgents: boolean
  onClose: () => void
  onDiscoverAgents: () => void
  onConfigureAgent: (profile: AgentProfile) => void
  onNewCustomAgent: () => void
  /** Bind a ready agent to the active terminal pane and restart it. */
  onUseProviderInPane?: (profile: AgentProfile) => void | Promise<void>
}
import { installDocLabel, PROVIDER_INSTALL_DOCS } from './providerInstallDocs'
import type { TFunction } from 'i18next'
import { compatibilityBadge, type ProviderCompatibility } from '../../../shared/providerCompatibility'
import { formatNumber } from '../../utils/formatTime'
export { PROVIDER_INSTALL_DOCS }
function formatCheckedAgo(ts: number | null, t: TFunction<'settings'>): string | null {
  if (ts == null) return null
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (sec < 45) return t('checked.justNow')
  if (sec < 3600) return t('checked.minutes', { value: Math.floor(sec / 60) })
  if (sec < 86400) return t('checked.hours', { value: Math.floor(sec / 3600) })
  return t('checked.days', { value: Math.floor(sec / 86400) })
}
export type SettingsSection = 'providers' | 'appearance' | 'terminal' | 'notifications' | 'updates' | 'diagnostics' | 'mcp' | 'privacy' | 'activity' | 'about'
export function SettingsContent({ section, ...props }: SettingsModalProps & { section: SettingsSection }): ReactElement {
  switch (section) {
    case 'appearance': return <AppearanceSettingsSection />
    case 'terminal': return <TerminalSettingsSection />
    case 'notifications': return <NotificationsSettingsSection />
    case 'updates': case 'about': return <UpdatesSettingsSection />
    case 'activity': return <AgentActivitySettings />
    case 'mcp': return <ToolsSettings rootPath="" />
    case 'privacy': return <DataSettings />
    case 'diagnostics': return <DiagnosticsSettingsSection />
    default: return <ProvidersSettingsSection {...props} />
  }
}
type ProviderStatus = AgentReadiness['status'] | 'checking' | 'custom'

function readinessFor(profile: AgentProfile, readiness: AgentReadiness[]): AgentReadiness | undefined {
  return readiness.find((item) => item.provider === profile.provider)
}

function resolveProviderStatus(
  profile: AgentProfile,
  readiness: AgentReadiness | undefined,
  isDiscovering: boolean
): ProviderStatus {
  if (profile.provider === 'custom') return 'custom'
  if (isDiscovering && (!readiness || readiness.status === 'unknown')) return 'checking'
  return readiness?.status ?? 'unknown'
}

const STATUS_RANK: Record<ProviderStatus, number> = {
  ready: 0,
  partial: 1,
  custom: 2,
  checking: 3,
  unknown: 4,
  missing: 5
}

function ReadinessBadge({ status }: { status: ProviderStatus }): ReactElement {
  const { t } = useTranslation('settings')
  const tone = status === 'checking' ? 'unknown' : status === 'custom' ? 'ready' : status
  return <span className={`agent-badge ${tone}`}>{t(`providers.status.${status}`)}</span>
}

function SettingsSwitch({ checked, onChange, ariaLabel }: { checked: boolean; onChange: (next: boolean) => void; ariaLabel: string }): ReactElement {
  return <Switch checked={checked} onChange={onChange} ariaLabel={ariaLabel} />
}

// Readiness and compatibility refresh on open. These controls subscribe to their own preferences.
const ConversationPreferences = memo(function ConversationPreferences(): ReactElement {
  return <>
    <NewConversationAccessSetting />
    <ConversationSettings />
  </>
})

function ProvidersSettingsSection({
  agentProfiles,
  agentReadiness,
  isDiscoveringAgents,
  onDiscoverAgents,
  onConfigureAgent,
  onNewCustomAgent,
  onUseProviderInPane
}: {
  agentProfiles: AgentProfile[]
  agentReadiness: AgentReadiness[]
  isDiscoveringAgents: boolean
  onDiscoverAgents: () => void
  onConfigureAgent: (profile: AgentProfile) => void
  onNewCustomAgent: () => void
  onUseProviderInPane?: (profile: AgentProfile) => void | Promise<void>
}): ReactElement {
  const { t } = useTranslation('settings')
  // Show provider status, health checks and actions first. Mount the remaining
  // controls together in a lower-priority render, without a timer or a second IPC probe.
  const showDetails = useDeferredValue(true, false)
  const [showMissing, setShowMissing] = useState(false)
  const [usingId, setUsingId] = useState<string | null>(null)
  const [compatibility, setCompatibility] = useState<ProviderCompatibility | null>(null) // the nightly contract check, cached by main
  useEffect(() => {
    let active = true
    void window.oxe?.agent?.compatibility?.().then(value => { if (active) setCompatibility(value) }).catch(() => {})
    void useAgentStore.getState().loadReadiness() // what main knows of each CLI (no probe): not whatever loaded at boot
    return () => { active = false }
  }, [])
  const lastHealthCheckAt = useAgentStore((s) => s.lastHealthCheckAt)
  const checkedLabel = formatCheckedAgo(lastHealthCheckAt, t)

  // NO auto health check on open. This section is the first tab of Agent
  // Settings, and probing every provider spawns one `<cli> --version` process
  // each — on a cold PATH that stalls the panel for seconds before the user
  // can reach any other tab. Detection is now explicitly user-driven via the
  // Health check button; until then the summary reads "Not checked yet".

  const enriched = useMemo(() => {
    return agentProfiles
      .map((profile) => {
        const readiness = readinessFor(profile, agentReadiness)
        const status = resolveProviderStatus(profile, readiness, isDiscoveringAgents)
        return { profile, readiness, status }
      })
      .sort((a, b) => {
        const rank = STATUS_RANK[a.status] - STATUS_RANK[b.status]
        if (rank !== 0) return rank
        return a.profile.name.localeCompare(b.profile.name)
      })
  }, [agentProfiles, agentReadiness, isDiscoveringAgents])

  const builtins = enriched.filter((e) => e.profile.provider !== 'custom')
  const readyCount = builtins.filter((e) => e.status === 'ready').length
  const missingCount = builtins.filter((e) => e.status === 'missing').length
  const uncheckedCount = builtins.filter((e) => e.status === 'unknown' || e.status === 'checking').length
  const customCount = enriched.filter((e) => e.status === 'custom').length
  const primary = enriched.filter((e) => e.status !== 'missing')
  const missing = enriched.filter((e) => e.status === 'missing')
  const allMissing = readyCount === 0 && missingCount > 0 && !isDiscoveringAgents

  const summaryPrimary = (() => {
    if (agentProfiles.length === 0) return t('providers.summary.none')
    if (isDiscoveringAgents && readyCount === 0 && missingCount === 0) return t('providers.summary.detecting')
    if (uncheckedCount === builtins.length && !isDiscoveringAgents) return t('providers.summary.notChecked')
    if (readyCount === 0 && missingCount > 0) return t('providers.summary.noneOnPath')
    const ready = t('providers.summary.ready', { count: readyCount })
    return missingCount > 0 ? `${ready} · ${t('providers.summary.notInstalled', { count: missingCount })}` : ready
  })()

  // Only speaks when there is something to act on. With providers already
  // detected the counts above say everything; a line explaining what a CLI is
  // for is noise the user reads once and then scrolls past forever.
  const summarySecondary = (() => {
    if (isDiscoveringAgents) return ''
    if (uncheckedCount === builtins.length) return t('providers.summary.runToDetect')
    if (readyCount === 0 && missingCount > 0) return t('providers.summary.installThenRun')
    return ''
  })()

  const handleUseInPane = async (profile: AgentProfile): Promise<void> => {
    if (!onUseProviderInPane) return
    setUsingId(profile.agentProfileId)
    try {
      await onUseProviderInPane(profile)
    } finally {
      setUsingId(null)
    }
  }

  const renderCard = ({
    profile,
    readiness,
    status
  }: {
    profile: AgentProfile
    readiness: AgentReadiness | undefined
    status: ProviderStatus
  }): ReactElement => {
    const isCustom = profile.provider === 'custom'
    const install = !isCustom ? PROVIDER_INSTALL_DOCS[profile.provider] : undefined
    // A custom agent starts on its parent's CLI: it is offered when that CLI is ready or was never checked.
    const startStatus = isCustom ? agentReadiness.find((item) => item.provider === profile.parentProvider)?.status ?? 'unknown' : status
    const canUse = startStatus === 'ready' || startStatus === 'unknown'
    const contract = status === 'ready' ? compatibilityBadge(profile.provider, readiness?.version, compatibility) : null
    const detail = isCustom
      ? t('providers.card.skillParent', { parent: profile.parentProvider ?? '—' })
      : readiness?.details && status === 'missing'
        ? readiness.details
        : readiness?.version && status === 'ready'
          ? readiness.version
          : profile.command

    return (
      <article
        className={`settings-provider-card status-${status}`}
        key={profile.agentProfileId}
        data-testid={`provider-card-${profile.provider}`}
        data-status={status}
      >
        <div className="settings-provider-card-top">
          <AgentProviderIcon provider={profile.provider} />
          <div className="settings-provider-card-main">
            <strong>{profile.name}</strong>
            <span title={detail}>{detail}</span>
            {contract ? <span className="settings-provider-contract" data-state={contract.state} title={contract.title} data-testid={`provider-contract-${profile.provider}`}>{contract.label}</span> : null}
          </div>
          <div className="settings-provider-card-status">
            <ReadinessBadge status={status} />
          </div>
        </div>
        <div className="settings-provider-card-actions">
          {status === 'ready' ? (
            <span className="settings-provider-hint ok">
              <Check size={12} aria-hidden="true" />
              {t('providers.card.available')}
            </span>
          ) : status === 'missing' ? (
            <span className="settings-provider-hint muted">{t('providers.card.notOnPath')}</span>
          ) : status === 'checking' ? (
            <span className="settings-provider-hint muted">{t('providers.card.probing')}</span>
          ) : status === 'custom' ? (
            <span className="settings-provider-hint muted">{t('providers.card.usesParent')}</span>
          ) : (
            <span className="settings-provider-hint muted">{t('providers.card.runToDetect')}</span>
          )}
          <div className="settings-provider-card-btns">
            {/* Also offered for 'unknown': without an automatic probe on open, a
                never-checked provider would otherwise have no primary action at
                all. If the CLI turns out to be absent, starting the pane says so
                with the exact command it tried — the same information, at the
                moment it actually matters. */}
            {canUse && onUseProviderInPane ? (
              <Button
                variant="secondary"
                size="sm"
                aria-label={t('providers.card.useInPaneLabel', { name: profile.name })}
                title={t('providers.card.bindTitle')}
                disabled={usingId === profile.agentProfileId}
                onClick={() => void handleUseInPane(profile)}
                data-testid={`btn-use-agent-${profile.provider}`}
              >
                <Play size={14} aria-hidden="true" />
                {usingId === profile.agentProfileId ? t('providers.card.starting') : t('providers.card.useInPane')}
              </Button>
            ) : null}
            {status === 'missing' && install ? (
              <Button
                variant="secondary"
                size="sm"
                aria-label={installDocLabel(install)}
                title={install.url}
                onClick={() => openInstallDocs(install.url)}
                data-testid={`btn-install-docs-${profile.provider}`}
              >
                <ExternalLink size={14} aria-hidden="true" />
                {t('providers.card.installGuide')}
              </Button>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              aria-label={t('providers.card.configureLabel', { name: profile.name })}
              title={t('providers.card.configureTitle')}
              onClick={() => onConfigureAgent(profile)}
              data-testid={`btn-configure-agent-${profile.provider}`}
            >
              <Settings2 size={14} aria-hidden="true" />
              {status === 'missing' ? t('providers.card.fixPath') : t('providers.card.configure')}
            </Button>
          </div>
        </div>
      </article>
    )
  }

  return (
    <section className="settings-modal-content" aria-labelledby="settings-providers-title">
      <SettingsContentHeader
        kicker={t('providers.kicker')}
        title={t('providers.title')}
        titleId="settings-providers-title"
        description={t('providers.description')}
        actions={
          <Button
            size="sm"
            aria-label={t('providers.runHealthCheck')}
            title={t('providers.healthCheckTitle')}
            data-testid="btn-discover-agents"
            disabled={isDiscoveringAgents}
            onClick={onDiscoverAgents}
            icon={<RefreshCw size={14} aria-hidden="true" className={isDiscoveringAgents ? 'spin' : undefined} />}
          >
            {isDiscoveringAgents ? t('providers.checking') : t('providers.healthCheck')}
          </Button>
        }
      />

      <div className="settings-content-body">
        {agentProfiles.length > 0 ? <div className="settings-providers-hero" data-testid="providers-summary">
          <div className="settings-providers-hero-text">
            <strong>{summaryPrimary}</strong>
            {summarySecondary ? <span>{summarySecondary}</span> : null}
            {checkedLabel ? (
              <span className="settings-providers-checked" data-testid="providers-last-checked">
                {checkedLabel}
              </span>
            ) : null}
          </div>
          <div className="settings-providers-stats" aria-label={t('providers.counts')}>
            <span className={`settings-stat${readyCount > 0 ? ' ready' : ''}`}>
              <em>{readyCount}</em> {t('providers.stat.ready', { count: readyCount })}
            </span>
            {missingCount > 0 ? (
              <span className="settings-stat missing">
                <em>{missingCount}</em> {t('providers.stat.missing', { count: missingCount })}
              </span>
            ) : null}
            {customCount > 0 ? (
              <span className="settings-stat custom">
                <em>{customCount}</em> {t('providers.stat.custom', { count: customCount })}
              </span>
            ) : null}
          </div>
        </div> : null}

        {allMissing ? <AgentCliOnboarding checking={isDiscoveringAgents} onCheck={onDiscoverAgents} /> : null}

        {agentProfiles.length === 0 ? (
          <EmptyState icon={<Bot size={20} />} title={t('providers.empty.title')} actions={
            <Button
              variant="primary"
              disabled={isDiscoveringAgents}
              onClick={onDiscoverAgents}
            >
              <RefreshCw size={14} aria-hidden="true" className={isDiscoveringAgents ? 'spin' : undefined} />
              {t('providers.runHealthCheck')}
            </Button>
          }>{t('providers.empty.hint')}</EmptyState>
        ) : (
          <>
            {primary.length > 0 ? (
              <div className="settings-provider-grid" data-testid="providers-primary-list">
                {primary.map(renderCard)}
              </div>
            ) : null}

            {missing.length > 0 ? (
              <div className="settings-provider-missing-block">
                <button
                  type="button"
                  className="settings-provider-missing-toggle"
                  aria-expanded={showMissing || allMissing}
                  data-testid="btn-toggle-missing-providers"
                  onClick={() => setShowMissing((v) => !v)}
                >
                  {(showMissing || allMissing) ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                  <span>{t('providers.notInstalled', { count: missing.length })}</span>
                  <em>{t('providers.missingHint')}</em>
                </button>
                {(showMissing || allMissing) ? (
                  <div className="settings-provider-grid dimmed" data-testid="providers-missing-list">
                    {missing.map(renderCard)}
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        )}

        {showDetails && <>
          <CapabilityCenter readiness={agentReadiness} lastHealthCheckAt={lastHealthCheckAt} />

          {/* BRD-23: Custom agent is a Button in a section header, not a field or a row. With no agent yet the empty
              state's health check is the one main action. */}
          <SettingsCard title={t('providers.customAgents')} description={t('providers.customAgentsHint')} actions={
            <Button
              variant="secondary"
              size="md"
              className="settings-new-agent-btn"
              onClick={onNewCustomAgent}
              data-testid="btn-new-custom-agent"
              icon={<Plus size={14} aria-hidden="true" />}
            >
              {t('providers.newCustomAgent')}
            </Button>
          }>{null}</SettingsCard>

          <ConversationPreferences />
        </>}
      </div>
    </section>
  )
}

const CURSOR_STYLES: TerminalCursorStyle[] = ['block', 'bar', 'underline']

const FONT_PRESETS = [
  TERMINAL_PREFS_DEFAULTS.fontFamily,
  'Cascadia Mono, Consolas, monospace',
  'Cascadia Code, monospace',
  'JetBrains Mono, monospace',
  'Fira Code, monospace',
  'Consolas, monospace',
  // Ship with most Linux desktops, where the Windows families above resolve
  // to nothing.
  'DejaVu Sans Mono, monospace',
  'Ubuntu Mono, monospace',
  'Liberation Mono, monospace',
  'monospace'
]

function AppearanceSettingsSection(): ReactElement {
  const { t } = useTranslation('settings')
  return (
    <section className="settings-modal-content" aria-labelledby="settings-appearance-title">
      <SettingsContentHeader kicker={t('appearance.kicker')} title={t('appearance.title')} titleId="settings-appearance-title" description={t('appearance.description')} />
      <div className="settings-content-body settings-form"><AppearanceSettings global /></div>
    </section>
  )
}

function TerminalSettingsSection(): ReactElement {
  const global = useTerminalPrefsStore((s) => s.global)
  const setGlobal = useTerminalPrefsStore((s) => s.setGlobal)
  const { t } = useTranslation('settings')
  // T54 · Kept in main, where only this window changes it: a session's own hooks never can. Null until read.
  const [resumeBypass, setResumeBypass] = useState<boolean | null>(null)
  useEffect(() => {
    let live = true
    void window.oxe?.terminal?.resumeBypass?.().then(value => { if (live) setResumeBypass(value) }, () => undefined)
    return () => { live = false }
  }, [])
  const changeResumeBypass = (next: boolean): void => {
    const set = window.oxe?.terminal?.setResumeBypass
    if (!set) return
    // U2: turning the bypass on widens what a resumed agent may do, so it applies at once with Undo.
    if (next) void applyWithUndo({ apply: () => set(true).then(setResumeBypass), undo: () => set(false).then(setResumeBypass), done: t('terminal.resumeBypassOn') })
    else void set(false).then(setResumeBypass, () => undefined)
  }
  return (
    <section className="settings-modal-content" aria-labelledby="settings-terminal-title">
      <SettingsContentHeader
        kicker={t('appearance.kicker')}
        title={t('terminal.title')}
        titleId="settings-terminal-title"
        description={<>{t('terminal.description')}<br /><RichText text={t('terminal.globalDefaults')} /></>}
      />

      <div className="settings-content-body settings-form">
        <TerminalLiveLab prefs={global} onApplyPreset={setGlobal} />

        <div className="settings-form-group">
          <h3 className="settings-form-group-title">{t('terminal.font')}</h3>
          <label className="settings-field">
            <span>{t('terminal.family')}</span>
            <Select value={global.fontFamily} onChange={(e) => setGlobal({ fontFamily: e.target.value })}>
              {FONT_PRESETS.map((f) => <option key={f} value={f}>{f.split(',')[0]}</option>)}
              {FONT_PRESETS.includes(global.fontFamily) ? null : (
                <option value={global.fontFamily}>{global.fontFamily.split(',')[0]}</option>
              )}
            </Select>
          </label>

          <SettingRow
            label={t('terminal.size')}
            description={t('terminal.sizeHint')}
            htmlFor="terminal-font-size"
            control={
              <Slider
                id="terminal-font-size"
                min={8}
                max={32}
                step={1}
                value={global.fontSize}
                valueLabel={`${global.fontSize}px`}
                onChange={(fontSize) => setGlobal({ fontSize })}
              />
            }
          >
            {global.fontSize !== TERMINAL_PREFS_DEFAULTS.fontSize && (
              <button type="button" className="settings-reset-font" onClick={() => setGlobal({ fontSize: TERMINAL_PREFS_DEFAULTS.fontSize })}>
                {t('terminal.resetSize', { size: TERMINAL_PREFS_DEFAULTS.fontSize })}
              </button>
            )}
          </SettingRow>

          <SettingRow
            label={t('terminal.lineHeight')}
            htmlFor="terminal-line-height"
            control={
              <Slider
                id="terminal-line-height"
                min={1}
                max={2}
                step={0.1}
                value={global.lineHeight}
                valueLabel={global.lineHeight.toFixed(1)}
                onChange={(lineHeight) => setGlobal({ lineHeight })}
              />
            }
          />

          <SettingRow
            label={t('terminal.letterSpacing')}
            htmlFor="terminal-letter-spacing"
            control={
              <Slider
                id="terminal-letter-spacing"
                min={0}
                max={4}
                step={0.5}
                value={global.letterSpacing}
                valueLabel={`${global.letterSpacing}px`}
                onChange={(letterSpacing) => setGlobal({ letterSpacing })}
              />
            }
          />
        </div>

        <div className="settings-form-group">
          <h3 className="settings-form-group-title">{t('terminal.cursorBuffer')}</h3>
          <label className="settings-field">
            <span>{t('terminal.cursorStyle')}</span>
            <Select
              value={global.cursorStyle}
              onChange={(e) => setGlobal({ cursorStyle: e.target.value as TerminalCursorStyle })}
            >
              {CURSOR_STYLES.map((style) => <option key={style} value={style}>{t(`terminal.cursor.${style}`)}</option>)}
            </Select>
          </label>

          <div className="settings-toggle-row">
            <span className="settings-title-row">
              <strong>{t('terminal.blink')}</strong>
              <InfoHint field={t('terminal.blink')} content={t('terminal.blinkHint')} />
            </span>
            <SettingsSwitch
              checked={global.cursorBlink}
              onChange={(next) => setGlobal({ cursorBlink: next })}
              ariaLabel={t('terminal.blink')}
            />
          </div>

          <div className="settings-toggle-row">
            <span className="settings-title-row">
              <strong>{t('terminal.resume')}</strong>
              <InfoHint field={t('terminal.resume')} content={t('terminal.resumeHint')} />
            </span>
            <SettingsSwitch
              checked={global.resumeAgentSessions !== false}
              onChange={(next) => setGlobal({ resumeAgentSessions: next })}
              ariaLabel={t('terminal.resume')}
            />
          </div>

          <AgentsFullAccessSetting />
          {resumeBypass !== null && <div className="settings-toggle-row">
            <span className="settings-title-row">
              <strong>{t('terminal.resumeBypass')}</strong>
              <InfoHint field={t('terminal.resumeBypass')} content={t('terminal.resumeBypassHint')} />
            </span>
            <SettingsSwitch
              checked={resumeBypass}
              onChange={changeResumeBypass}
              ariaLabel={t('terminal.resumeBypass')}
            />
          </div>}

          <SettingRow
            label={t('terminal.scrollback')}
            htmlFor="terminal-scrollback"
            control={
              <Slider
                id="terminal-scrollback"
                min={1000}
                max={200000}
                step={1000}
                value={global.scrollback}
                valueLabel={t('terminal.lines', { lines: formatNumber(global.scrollback) })}
                onChange={(scrollback) => setGlobal({ scrollback })}
              />
            }
          />

          <SettingRow
            label={t('terminal.opacity')}
            htmlFor="terminal-opacity"
            control={
              <Slider
                id="terminal-opacity"
                min={0.6}
                max={1}
                step={0.05}
                value={global.backgroundOpacity}
                valueLabel={`${Math.round(global.backgroundOpacity * 100)}%${global.backgroundOpacity < 1 ? ` ${t('terminal.translucent')}` : ''}`}
                onChange={(backgroundOpacity) => setGlobal({ backgroundOpacity })}
              />
            }
          />
        </div>
      </div>
    </section>
  )
}
