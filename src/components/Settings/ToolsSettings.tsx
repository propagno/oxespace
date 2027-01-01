import { useEffect, useRef, useState, type ReactElement } from 'react'
import { ChevronDown, ChevronRight, FolderOpen, Plug, RefreshCw, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { PolicyView } from '../../../shared/policy'
import {
  MCP_TOOL_GROUP_MODES, type ConfigurableMcpToolGroup, type McpToolCost, type McpToolDecision, type McpToolGroupInfo,
  type McpToolGroupMode, type McpToolGroupsReport, type McpToolRule
} from '../../../shared/types/mcp-tools'
import { Badge, Button, ConfirmDialog, EmptyState, ErrorState, InfoHint, LoadingState, Notice, Panel, SegmentedControl, Select, toast, type Intent } from '../../ui'
import { SettingsPageTitle } from '../../ui/Settings'
import { i18n } from '../../i18n'

const tc = i18n.getFixedT(null, 'common')
import { formatNumber } from '../../utils/formatTime'
import { humanizeError } from '../../utils/humanizeError'
import { claudeFixedCost, decisionsFor, organizationToolRules, OXESPACE_SERVER, otherServerRules, ruleFor } from './toolsModel'
import styles from './ToolsSettings.module.css'
import { SkillsList } from './SkillsList'
import { useUIStore } from '../../store/ui.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { selectMcpServers, useMcpStore } from '../../store/mcp.store'

/** File and key names: the same in every language. */
const OXE_YAML = 'oxe.yaml', THREAD_TOOLS_KEY = 'thread.tools'
const MODE_INTENT: Record<McpToolGroupMode, Intent> = { always: 'success', 'on-demand': 'info', off: 'neutral' }

type T = TFunction<'settings'>
const groupName = (t: T, id: string): string => t(`tools.groups.${id}.name`, { defaultValue: id })
const modeName = (t: T, mode: McpToolGroupMode): string => t(`tools.modes.${mode}`)
const decisionName = (t: T, decision: McpToolDecision): string => t(`tools.rules.decisions.${decision}`)
const costText = (t: T, value: McpToolCost): string => t('tools.cost.value', { tokens: formatNumber(value.tokens), chars: formatNumber(value.chars) })

/** One tool's rule: allow, ask or block, with where it holds or why it cannot change. */
function RuleRow({ rule, busy, onChoose }: { rule: McpToolRule; busy: boolean; onChoose: (rule: McpToolRule, decision: McpToolDecision) => void }): ReactElement {
  const { t } = useTranslation('settings')
  const choices = decisionsFor(rule)
  const note = rule.source === 'user' || rule.source === 'managed' || rule.source === 'reads' ? t(`tools.rules.source.${rule.source}`)
    : !choices.includes('allow') ? t('tools.rules.confirmLevel')
      : rule.scope ? t(`tools.rules.scope.${rule.scope}`) : ''
  return <li className={styles.rule}>
    <code className={styles.toolName}>{rule.server === OXESPACE_SERVER ? rule.tool : `${rule.server} · ${rule.tool}`}</code>
    <Select className={styles.ruleSelect} aria-label={t('tools.rules.label', { tool: rule.tool })} value={rule.decision} disabled={busy || !rule.editable}
      options={choices.map(decision => ({ value: decision, label: decisionName(t, decision) }))}
      onChange={event => onChoose(rule, event.target.value as McpToolDecision)} />
    {note && <span className={styles.ruleNote}>{note}</span>}
  </li>
}

function yamlPath(rootPath: string): string {
  const separator = rootPath.includes('\\') && !rootPath.includes('/') ? '\\' : '/'
  return `${rootPath.replace(/[\\/]+$/, '')}${separator}${OXE_YAML}`
}

function GroupPanel({ group, rules, busy, unread = false, locked = false, onMode, onRule }: {
  group: McpToolGroupInfo; rules: McpToolRule[] | null; busy: boolean
  unread?: boolean
  locked?: boolean
  onMode: (group: ConfigurableMcpToolGroup, mode: McpToolGroupMode) => void
  onRule: (rule: McpToolRule, decision: McpToolDecision) => void
}): ReactElement {
  const { t } = useTranslation('settings')
  const [rulesOpen, setRulesOpen] = useState(false)
  const name = groupName(t, group.id)
  const fixed = claudeFixedCost(group)
  const groupRules = rules ? group.tools.map(tool => ruleFor(rules, OXESPACE_SERVER, tool)) : []
  const ruled = groupRules.filter(rule => rule.source !== 'default' && rule.source !== 'reads').length
  const off = group.mode === 'off'
  const summary = fixed ? t('tools.cost.short', { tokens: formatNumber(fixed.tokens) }) : t('tools.cost.label', { group: name })
  const groupDesc = t(`tools.groups.${group.id}.description`, { defaultValue: '' })
  return <section className={styles.groupRow} aria-label={name} data-tool-group={group.id}>
    <div className={styles.mode}>
      <h3 className="settings-title-row">{name}{groupDesc && <InfoHint field={name} content={groupDesc} />}</h3>
      {group.configurable
        ? <SegmentedControl label={t('tools.modeLabel', { group: name })} value={unread ? null : group.mode}
          options={MCP_TOOL_GROUP_MODES.map(mode => ({ value: mode, label: modeName(t, mode) }))}
          onChange={mode => onMode(group.id as ConfigurableMcpToolGroup, mode)} disabled={busy || locked} />
        : <Badge intent={MODE_INTENT[group.mode]}>{modeName(t, group.mode)}</Badge>}
      {locked && group.configurable && <p className={styles.hint}>{t('tools.invalidYaml.modeLocked', { file: OXE_YAML })}</p>}
    </div>
    {unread && group.configurable ? <Badge intent="warning">{t('tools.invalidYaml.modeUnread')}</Badge>
      : <span className={styles.origin} data-source={group.source} title={t(`tools.sourceHint.${group.source}`)}>{t(`tools.source.${group.source}`)}</span>}
    <span className={styles.toolCount}>{t('tools.toolCount', { count: group.tools.length })}</span>
    <details className={styles.breakdown}>
      <summary aria-label={fixed ? [t('tools.cost.label', { group: name }), t('tools.cost.claudeFixed'), summary].join(' · ') : undefined}
        title={fixed ? t('tools.cost.claudeFixed') : undefined}>{summary}</summary>
      <dl className={styles.costs} aria-label={t('tools.cost.label', { group: name })}>
        <div><dt>{t('tools.cost.claudeFixed')}</dt><dd>{fixed ? costText(t, fixed) : t('tools.cost.notOffered')}</dd></div>
        <div><dt>{t('tools.cost.claudeLoaded')}</dt><dd>{off ? t('tools.cost.notOffered') : costText(t, group.cost.claude.loaded)}</dd></div>
        <div><dt>{t('tools.cost.codex')}</dt><dd>{off ? t('tools.cost.notOffered') : t('tools.cost.codexValue', { cost: costText(t, group.cost.codex.loaded) })}</dd></div>
      </dl>
    </details>
    {rules && <details className={styles.rules} onToggle={event => setRulesOpen(event.currentTarget.open)}>
      <summary className={styles.rulesSummary} data-custom={ruled > 0 || undefined}
        aria-label={t('tools.rules.summary', { count: ruled })}>
        {rulesOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
        <span>{ruled ? t('tools.rules.summary', { count: ruled }) : t('tools.rules.manage')}</span>
      </summary>
      <ul aria-label={t('tools.rules.listLabel', { group: name })}>{groupRules.map(rule => <RuleRow key={rule.tool} rule={rule} busy={busy} onChoose={onRule} />)}</ul>
    </details>}
  </section>
}

function CostTotals({ totals }: { totals: McpToolGroupsReport['totals'] }): ReactElement {
  const { t } = useTranslation('settings')
  const { plainConversation: base, everythingOnDemand: deferred } = totals
  const same = base.tokens === deferred.tokens && base.chars === deferred.chars
  return <dl className={styles.totals} aria-label={t('tools.totals.title')}>
    <div><dt>{t(same ? 'tools.totals.same' : 'tools.totals.plain')}</dt><dd>{costText(t, base)}</dd></div>
    {!same && <div><dt>{t('tools.totals.everything')}</dt><dd>{costText(t, deferred)}</dd></div>}
  </dl>
}

export type ToolsTab = 'mcp' | 'skills'

export function ToolsSettings({ rootPath: propRootPath, workspaceId: propWorkspaceId, initialTab = 'mcp' }: { rootPath: string; workspaceId?: string; initialTab?: ToolsTab }): ReactElement {
  const activeWs = useWorkspaceStore(s => s.workspaces.find(w => w.id === s.activeWorkspaceId) ?? s.workspaces[0])
  const rootPath = propRootPath || activeWs?.rootPath || ''
  const workspaceId = propWorkspaceId ?? activeWs?.id
  const connectedServers = useMcpStore(selectMcpServers(workspaceId ?? null))
  const { t } = useTranslation('settings')
  const [tab, setTab] = useState<ToolsTab>(initialTab)
  const [report, setReport] = useState<McpToolGroupsReport | null>(null)
  const [groupsError, setGroupsError] = useState('')
  const [rules, setRules] = useState<McpToolRule[] | null>(null)
  const [rulesError, setRulesError] = useState('')
  const [policy, setPolicy] = useState<PolicyView | null>(null)
  const [policyError, setPolicyError] = useState('')
  const [reloads, setReloads] = useState(0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [actionError, setActionError] = useState<{ title: string; message: string } | null>(null)
  const [confirmAllow, setConfirmAllow] = useState<McpToolRule | null>(null)
  const wasInvalid = useRef(false)
  const [readAgain, setReadAgain] = useState(false)

  useEffect(() => {
    let live = true
    const api = window.oxe?.mcpInternal
    if (rootPath) {
      api?.toolGroups?.({ rootPath }).then(next => {
        if (!live) return
        setReport(next)
        if (wasInvalid.current && next.oxeYaml !== 'invalid') setReadAgain(true)
        wasInvalid.current = false
      }, (cause: unknown) => { if (live) setGroupsError(humanizeError(cause)) })
      api?.toolRules?.({ rootPath }).then(next => { if (live) setRules(next) }, (cause: unknown) => { if (live) setRulesError(humanizeError(cause)) })
    }
    window.oxe?.policy?.get(workspaceId).then(next => { if (live) setPolicy(next) }, (cause: unknown) => { if (live) setPolicyError(humanizeError(cause)) })
    return () => { live = false }
  }, [rootPath, workspaceId, reloads])

  const reload = (): void => {
    wasInvalid.current = report?.oxeYaml === 'invalid'
    setReadAgain(false)
    setReport(null); setGroupsError(''); setRules(null); setRulesError(''); setPolicy(null); setPolicyError(''); setStatus(''); setActionError(null)
    setReloads(count => count + 1)
  }
  const missing = t('tools.unavailable')
  const groupsProblem = window.oxe?.mcpInternal?.toolGroups ? groupsError : missing
  const rulesProblem = window.oxe?.mcpInternal?.toolRules ? rulesError : missing

  const setMode = async (group: ConfigurableMcpToolGroup, mode: McpToolGroupMode, undoable = true): Promise<void> => {
    const api = window.oxe.mcpInternal
    const before = report?.groups.find(item => item.id === group)?.mode
    if (busy || !api.setToolGroupMode || before === mode) return
    setBusy(true); setActionError(null); setStatus('')
    try {
      setReport(await api.setToolGroupMode({ rootPath, group, mode }))
      setStatus(t('tools.modeSaved', { group: groupName(t, group), mode: modeName(t, mode) }))
      if (undoable && before && MCP_TOOL_GROUP_MODES.indexOf(mode) < MCP_TOOL_GROUP_MODES.indexOf(before)) {
        toast({ title: t('tools.modeSaved', { group: groupName(t, group), mode: modeName(t, mode) }), intent: 'info', action: { label: tc('ui.undo'), run: () => void setMode(group, before, false) } })
      }
    } catch (cause) { setActionError({ title: t('tools.modeFailed'), message: humanizeError(cause) }) }
    finally { setBusy(false) }
  }

  const applyRule = async (rule: McpToolRule, decision: McpToolDecision, undoable = true): Promise<void> => {
    const api = window.oxe.mcpInternal
    if (busy || !api.setToolRule || rule.decision === decision) return
    setBusy(true); setActionError(null); setStatus('')
    try {
      setRules(await api.setToolRule({ rootPath, server: rule.server, tool: rule.tool, decision }))
      setStatus(t('tools.rules.saved', { tool: rule.tool, decision: decisionName(t, decision) }))
      if (undoable && decision === 'allow') {
        toast({ title: t('tools.rules.saved', { tool: rule.tool, decision: decisionName(t, decision) }), intent: 'info', action: { label: tc('ui.undo'), run: () => void applyRule({ ...rule, decision }, rule.decision, false) } })
      }
    } catch (cause) { setActionError({ title: t('tools.rules.failed'), message: humanizeError(cause) }) }
    finally { setBusy(false) }
  }
  const chooseRule = (rule: McpToolRule, decision: McpToolDecision): void => {
    if (decision === 'allow') setConfirmAllow(rule)
    else void applyRule(rule, decision)
  }
  const onMode = (group: ConfigurableMcpToolGroup, mode: McpToolGroupMode): void => { void setMode(group, mode) }

  const invalid = report?.oxeYaml === 'invalid'
  const effectiveFrom = (report as { effectiveFrom?: 'file' | 'last-valid' | 'defaults' } | null)?.effectiveFrom
  const unread = invalid && effectiveFrom !== 'last-valid' && effectiveFrom !== 'defaults'
  const chosen = report?.groups.filter(group => group.configurable || group.id === 'core') ?? []
  const byRole = report?.groups.filter(group => !group.configurable && group.id !== 'core') ?? []
  const others = rules ? otherServerRules(rules) : []
  const organization = organizationToolRules(policy)

  return <section className={styles.page} data-testid="tools-settings" aria-label={t('tools.title')}>
    <div className={styles.header}>
      <div className={styles.titleBlock}>
        <div className="settings-title-row">
          <SettingsPageTitle>{t('center.sections.mcp.label')}</SettingsPageTitle>
          {tab === 'mcp' && <InfoHint field={t('center.sections.mcp.label')} content={<>{t('tools.intro')} <code title={rootPath || undefined}>{OXE_YAML}</code> · <code>{THREAD_TOOLS_KEY}</code></>} />}
        </div>
      </div>
      {tab === 'mcp' && <div className={styles.headerActions}>
        {connectedServers.length > 0 && <Badge intent="success"><Plug size={12} aria-hidden="true" />{connectedServers.length} MCP</Badge>}
        <Button variant="secondary" size="sm" data-mcp-manager-trigger="" onClick={() => useUIStore.getState().openMcpPanel()}>{t('tools.manageMcp')}</Button>
        {rootPath && <Button variant="secondary" size="sm" disabled={busy} onClick={reload}><RefreshCw size={14} aria-hidden="true" /> {t('tools.reload')}</Button>}
      </div>}
    </div>
    <div className={styles.tabs}>
      <SegmentedControl<ToolsTab>
        label={t('tools.tabs.label')}
        value={tab}
        onChange={setTab}
        options={[
          { value: 'mcp', label: t('tools.tabs.mcp'), icon: <Plug size={13} aria-hidden="true" /> },
          { value: 'skills', label: t('tools.tabs.skills'), icon: <Sparkles size={13} aria-hidden="true" /> }
        ]}
      />
    </div>
    {tab === 'skills' ? <SkillsList /> : <>
      <div className={styles.compactBanner} role="note" aria-label={t('tools.providers.title')}>
        <details className={styles.breakdown}><summary>{t('tools.providers.title')}</summary>
          <p className={styles.bannerLine} data-testid="tools-where-to-add">{t('tools.whereToAdd')}</p>
          <p className={styles.bannerSub} data-testid="tools-codex-note">{t('tools.providers.codex')}</p>
        </details>
      </div>
      {(status || readAgain) && <p className={styles.status} role="status">{status || t('tools.invalidYaml.readAgain')}</p>}
      {actionError && <ErrorState compact title={actionError.title} message={actionError.message} />}
      {!rootPath ? <div className={styles.noProjectCard}>
        <EmptyState icon={<FolderOpen size={18} aria-hidden="true" />} title={t('tools.noProject.title')}>{t('tools.noProject.body')}</EmptyState>
      </div>
        : groupsProblem ? <ErrorState title={t('tools.loadFailed')} message={groupsProblem} onRetry={reload} />
          : !report ? <LoadingState label={t('tools.loading')} />
            : <>
              {invalid && <Notice intent="warning" title={t('tools.invalidYaml.title', { file: OXE_YAML })}>
                <code>{yamlPath(rootPath)}</code>: {t(effectiveFrom === 'last-valid' ? 'tools.invalidYaml.bodyLastValid' : effectiveFrom === 'defaults' ? 'tools.invalidYaml.bodyDefaults' : 'tools.invalidYaml.body')}
              </Notice>}
              {report.profiles && <details data-testid="mcp-profiles">
                <summary>{t('tools.profiles.title')}</summary>
                <p className={styles.hint}>{t('tools.profiles.scope')}</p>
                <dl className={styles.costs}>
                  {report.profiles.map(row => <div key={row.profile}>
                    <dt>{t(`tools.profiles.${row.profile}`)}</dt>
                    <dd>{t('tools.profiles.size', { tools: row.tools, bytes: formatNumber(row.bytes) })}</dd>
                  </div>)}
                </dl>
              </details>}
              <CostTotals totals={report.totals} />
              {rulesProblem && <ErrorState compact title={t('tools.rules.loadFailed')} message={rulesProblem} />}
              <h3 className={styles.sectionTitle}>{t('tools.sections.project')}</h3>
              <div className={styles.groupsGrid}>{chosen.map(group => <GroupPanel key={group.id} group={group} rules={rules} busy={busy} unread={unread} locked={invalid} onMode={onMode} onRule={chooseRule} />)}</div>
              <h3 className={styles.sectionTitle}>{t('tools.sections.role')}</h3>
              <div className={styles.groupsGrid}>{byRole.map(group => <GroupPanel key={group.id} group={group} rules={rules} busy={busy} onMode={onMode} onRule={chooseRule} />)}</div>
            </>}
      {rules && <Panel className={styles.group} label={t('tools.rules.otherTitle')} title={t('tools.rules.otherTitle')}>
        {others.length ? <ul aria-label={t('tools.rules.otherTitle')} className={styles.list}>{others.map(rule => <RuleRow key={`${rule.server}/${rule.tool}`} rule={rule} busy={busy} onChoose={chooseRule} />)}</ul>
          : <EmptyState compact title={t('tools.rules.otherEmpty')} />}
      </Panel>}
      <Panel className={styles.group} label={t('tools.policy.title')} title={t('tools.policy.title')}>
        {policyError ? <ErrorState compact title={t('tools.policy.loadFailed')} message={policyError} />
          : organization.length ? <ul className={styles.list} aria-label={t('tools.policy.title')}>
            {organization.map(({ source, rule }, index) => <li key={`${source.path}-${index}`} className={styles.policyRule}>
              <Badge intent={rule.effect === 'deny' ? 'warning' : 'success'}>{t(`tools.policy.effect.${rule.effect}`)}</Badge>
              <code className={styles.toolName}>{rule.resource}</code>
              <span className={styles.ruleNote} title={source.path}>{t(`tools.policy.layer.${source.layer}`)}{source.organization ? ` · ${source.organization}` : ''}</span>
            </li>)}
          </ul>
            : policy ? <EmptyState compact title={t('tools.policy.empty')} /> : null}
      </Panel>
    </>}
    {confirmAllow && <ConfirmDialog danger title={t('tools.rules.confirmAllow.title', { tool: confirmAllow.tool })}
      description={t('tools.rules.confirmAllow.description', { tool: confirmAllow.tool })} confirmLabel={t('tools.rules.confirmAllow.confirm')}
      onCancel={() => setConfirmAllow(null)} onConfirm={() => { const rule = confirmAllow; setConfirmAllow(null); void applyRule(rule, 'allow') }} />}
  </section>
}
