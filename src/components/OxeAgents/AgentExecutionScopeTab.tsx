import { useEffect, useMemo, useState, type FormEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Brain, ChevronRight, Clock, Cpu, FolderGit2, ShieldCheck, Sparkles } from 'lucide-react'
import type { CustomAgentMode } from '../../../shared/types/custom-agents'
import { resolveAgentWorkspaceScope, type OxeAgentWorkspaceScope } from '../../../shared/types/oxe-agents'
import type { PolicyView } from '../../../shared/policy'
import type { Schedule } from '../../../shared/schedule'
import type { ThreadModelCatalog, ThreadProvider } from '../../../shared/types/thread'
import { useAccountStore } from '../../store/account.store'
import {
  DEFAULT_OXE_AGENT_MEMORY_MAX_TOKENS,
  useOxeAgentsStore,
  type OxePersonalAgentView
} from '../../store/oxe-agents.store'
import { useThreadStore } from '../../store/thread.store'
import { useUIStore } from '../../store/ui.store'
import { useWorkspaceStore } from '../../store/workspace.store'
import { Button, InfoHint, SectionLabel, SegmentedControl, Select, TextField } from '../../ui'
import { formatTokenBudget } from './OxeAgentMemorySkillsTabs'
import styles from './AgentStudioCanvas.module.css'

const PROVIDER_OPTIONS: Array<{ value: ThreadProvider; label: string }> = [
  { value: 'claude', label: 'Claude' },
  { value: 'codex', label: 'Codex' },
  { value: 'antigravity', label: 'Antigravity' }
]

function normalizeProvider(value?: string): ThreadProvider {
  if (value === 'codex' || value === 'antigravity') return value
  return 'claude'
}

export interface AgentExecutionScopeTabProps {
  agent: OxePersonalAgentView
  activeRootPath?: string
  routines: readonly Schedule[]
  onOpenTab: (tab: 'memory' | 'skills' | 'routines') => void
}

export function AgentExecutionScopeTab({
  agent,
  activeRootPath,
  routines,
  onOpenTab
}: AgentExecutionScopeTabProps): ReactElement {
  const { t } = useTranslation('thread')
  const updateAgent = useOxeAgentsStore(state => state.update)
  const memoryFromStore = useOxeAgentsStore(state => state.memoryByAgent[agent.id])
  const skillsFromStore = useOxeAgentsStore(state => state.skillsByAgent[agent.id])

  const accounts = useAccountStore(state => state.accounts)
  const accountsLoaded = useAccountStore(state => state.accountsLoaded)
  const loadAccounts = useAccountStore(state => state.loadAccounts)

  const projects = useThreadStore(state => state.projects)
  const workspaces = useWorkspaceStore(state => state.workspaces)
  const activeWorkspaceId = useWorkspaceStore(state => state.activeWorkspaceId)
  const openSettingsPage = useUIStore(state => state.openSettingsPage)

  const initialScope = resolveAgentWorkspaceScope(agent.workspaceScope, agent.defaultWorkspaceId)
  const [provider, setProvider] = useState<ThreadProvider>(normalizeProvider(agent.provider))
  const [accountId, setAccountId] = useState<string>(agent.accountId ?? '')
  const [model, setModel] = useState<string>(agent.model ?? '')
  const [workspaceScope, setWorkspaceScope] = useState<OxeAgentWorkspaceScope>(initialScope)
  const [defaultWorkspaceId, setDefaultWorkspaceId] = useState<string>(agent.defaultWorkspaceId ?? '')
  const [mode, setMode] = useState<CustomAgentMode>(agent.mode ?? 'agent')
  const [catalog, setCatalog] = useState<ThreadModelCatalog | null>(null)
  const [policy, setPolicy] = useState<PolicyView | null>(null)
  const [saving, setSaving] = useState(false)
  const [savedNotice, setSavedNotice] = useState(false)

  useEffect(() => {
    setProvider(normalizeProvider(agent.provider))
    setAccountId(agent.accountId ?? '')
    setModel(agent.model ?? '')
    setWorkspaceScope(resolveAgentWorkspaceScope(agent.workspaceScope, agent.defaultWorkspaceId))
    setDefaultWorkspaceId(agent.defaultWorkspaceId ?? '')
    setMode(agent.mode ?? 'agent')
    setSavedNotice(false)
  }, [agent.id])

  useEffect(() => {
    if (!accountsLoaded) void loadAccounts()
  }, [accountsLoaded, loadAccounts])

  useEffect(() => {
    const providerModels = window.oxe?.thread?.providerModels
    if (typeof providerModels !== 'function') {
      setCatalog(null)
      return
    }
    let live = true
    void providerModels(provider, activeRootPath)
      .then(result => { if (live) setCatalog(result) })
      .catch(() => { if (live) setCatalog(null) })
    return () => { live = false }
  }, [provider, activeRootPath])

  useEffect(() => {
    const readPolicy = window.oxe?.policy?.get
    if (typeof readPolicy !== 'function') {
      setPolicy(null)
      return
    }
    let live = true
    void Promise.resolve(readPolicy(activeWorkspaceId ?? undefined))
      .then(next => { if (live) setPolicy(next ?? null) })
      .catch(() => { if (live) setPolicy(null) })
    return () => { live = false }
  }, [activeWorkspaceId])

  const providerAccounts = useMemo(
    () => accounts.filter(acc => acc.provider === provider),
    [accounts, provider]
  )

  const fixedProjectOptions = useMemo(() => {
    const items: Array<{ value: string; label: string }> = []
    const seen = new Set<string>()
    for (const proj of projects) {
      if (proj.hidden) continue
      seen.add(proj.projectId)
      items.push({ value: proj.projectId, label: proj.displayName })
    }
    for (const ws of workspaces) {
      if (seen.has(ws.id)) continue
      items.push({ value: ws.id, label: ws.name })
    }
    return items
  }, [projects, workspaces])

  const modelOptions = useMemo(() => {
    const models = catalog?.models ?? []
    if (models.length === 0) return []
    const list = [
      { value: '', label: t('oxeAgents.execution.modelDefault') },
      ...models.map(item => ({ value: item.id, label: item.label || item.id }))
    ]
    if (model && !models.some(item => item.id === model)) {
      list.push({ value: model, label: model })
    }
    return list
  }, [catalog, model, t])

  const dirty = useMemo(() => {
    const currentScope = resolveAgentWorkspaceScope(agent.workspaceScope, agent.defaultWorkspaceId)
    return (
      provider !== normalizeProvider(agent.provider) ||
      accountId !== (agent.accountId ?? '') ||
      model.trim() !== (agent.model ?? '') ||
      workspaceScope !== currentScope ||
      (workspaceScope === 'fixed' && defaultWorkspaceId !== (agent.defaultWorkspaceId ?? '')) ||
      mode !== (agent.mode ?? 'agent')
    )
  }, [accountId, agent, defaultWorkspaceId, mode, model, provider, workspaceScope])

  const handleProviderChange = (next: ThreadProvider): void => {
    setProvider(next)
    setSavedNotice(false)
    if (accountId && !accounts.some(acc => acc.id === accountId && acc.provider === next)) {
      setAccountId('')
    }
  }

  const handleRevert = (): void => {
    setProvider(normalizeProvider(agent.provider))
    setAccountId(agent.accountId ?? '')
    setModel(agent.model ?? '')
    setWorkspaceScope(resolveAgentWorkspaceScope(agent.workspaceScope, agent.defaultWorkspaceId))
    setDefaultWorkspaceId(agent.defaultWorkspaceId ?? '')
    setMode(agent.mode ?? 'agent')
    setSavedNotice(false)
  }

  const handleSave = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setSavedNotice(false)
    try {
      const updated = await updateAgent(agent.id, {
        provider,
        accountId: accountId || null,
        model: model.trim() || null,
        workspaceScope,
        defaultWorkspaceId: workspaceScope === 'fixed' ? (defaultWorkspaceId || null) : null,
        mode
      })
      if (updated) setSavedNotice(true)
    } finally {
      setSaving(false)
    }
  }

  const memory = memoryFromStore ?? agent.memory
  const skills = skillsFromStore ?? agent.skills
  const activeSkillsCount = skills.filter(s => s.enabled).length
  const maxTokens = memory.maxTokens || DEFAULT_OXE_AGENT_MEMORY_MAX_TOKENS
  const estimatedTokens = memory.estimatedTokens ?? 0
  const budgetRatio = Math.min(1, Math.max(0, maxTokens > 0 ? estimatedTokens / maxTokens : 0))
  const meterLevel = budgetRatio >= 0.9 ? 'danger' : budgetRatio >= 0.75 ? 'warning' : 'normal'

  const policyRulesCount = (policy?.sources ?? []).reduce((acc, source) => acc + source.rules.length, 0)
  const policyDenyCount = (policy?.sources ?? []).reduce(
    (acc, source) => acc + source.rules.filter(rule => rule.effect === 'deny').length,
    0
  )

  const nextRoutine = useMemo(() => {
    const enabled = routines.filter(item => item.enabled)
    if (enabled.length === 0) return null
    return [...enabled].sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity))[0] ?? null
  }, [routines])

  const modeHint =
    mode === 'plan'
      ? t('oxeAgents.execution.modePlanHint')
      : mode === 'ask'
        ? t('oxeAgents.execution.modeAskHint')
        : t('oxeAgents.execution.modeAgentHint')

  const scopeOptions: Array<{ value: OxeAgentWorkspaceScope; title: string; desc: string }> = [
    { value: 'active', title: t('oxeAgents.execution.scopeActiveTitle'), desc: t('oxeAgents.execution.scopeActiveDesc') },
    { value: 'fixed', title: t('oxeAgents.execution.scopeFixedTitle'), desc: t('oxeAgents.execution.scopeFixedDesc') },
    { value: 'personal', title: t('oxeAgents.execution.scopePersonalTitle'), desc: t('oxeAgents.execution.scopePersonalDesc') }
  ]

  return (
    <form
      className={styles.fieldStack}
      data-testid="agent-execution-scope-tab"
      onSubmit={event => { void handleSave(event) }}
    >
      <div className={styles.twoColGrid}>
        <section className={styles.card}>
          <div className={styles.cardHeader}>
            <h3 className={styles.cardTitle}>
              <Cpu size={15} aria-hidden="true" />
              <span>{t('oxeAgents.execution.engineCard')}</span>
            </h3>
          </div>

          <div className={styles.fieldStack}>
            <SectionLabel as="span">{t('oxeAgents.execution.engineLabel')}</SectionLabel>
            <SegmentedControl
              className={styles.fullSegment}
              label={t('oxeAgents.execution.engineLabel')}
              value={provider}
              options={PROVIDER_OPTIONS}
              onChange={handleProviderChange}
            />
          </div>

          <Select
            label={t('oxeAgents.execution.accountLabel')}
            value={accountId}
            onChange={event => { setAccountId(event.currentTarget.value); setSavedNotice(false) }}
            options={[
              { value: '', label: t('oxeAgents.execution.accountDefault') },
              ...providerAccounts.map(acc => ({
                value: acc.id,
                label: acc.email ? `${acc.label} (${acc.email})` : acc.label
              }))
            ]}
          />

          {modelOptions.length > 0 ? (
            <Select
              label={t('oxeAgents.execution.modelLabel')}
              value={model}
              onChange={event => { setModel(event.currentTarget.value); setSavedNotice(false) }}
              options={modelOptions}
            />
          ) : (
            <TextField
              label={t('oxeAgents.execution.modelLabel')}
              mono
              value={model}
              onChange={event => { setModel(event.currentTarget.value); setSavedNotice(false) }}
              placeholder={
                provider === 'codex'
                  ? 'Ex.: gpt-5.4'
                  : provider === 'antigravity'
                    ? 'Ex.: gemini-2.5-pro'
                    : t('oxeAgents.execution.modelPlaceholder')
              }
            />
          )}
        </section>

        <section className={styles.card}>
          <div className={styles.cardHeader}>
            <div className={styles.titleRow}>
              <h3 className={styles.cardTitle}>
                <FolderGit2 size={15} aria-hidden="true" />
                <span>{t('oxeAgents.execution.scopeCard')}</span>
              </h3>
              <InfoHint
                maxWidth={320}
                content={
                  <ul className={styles.hintList}>
                    {scopeOptions.map(option => (
                      <li key={option.value}>
                        <strong>{option.title}:</strong> {option.desc}
                      </li>
                    ))}
                  </ul>
                }
              />
            </div>
          </div>

          <div className={styles.scopeList} role="radiogroup" aria-label={t('oxeAgents.execution.scopeCard')}>
            {scopeOptions.map(option => {
              const checked = workspaceScope === option.value
              return (
                <Button
                  key={option.value}
                  variant="ghost"
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  className={styles.scopeOption}
                  data-testid={`scope-option-${option.value}`}
                  onClick={() => {
                    setWorkspaceScope(option.value)
                    if (option.value === 'fixed' && !defaultWorkspaceId && fixedProjectOptions[0]) {
                      setDefaultWorkspaceId(fixedProjectOptions[0].value)
                    }
                    setSavedNotice(false)
                  }}
                >
                  <span className={styles.scopeRadio} aria-hidden="true">
                    {checked && <span className={styles.scopeRadioDot} />}
                  </span>
                  <span className={styles.scopeCopy}>
                    <span className={styles.scopeTitle}>{option.title}</span>
                  </span>
                </Button>
              )
            })}
          </div>

          {workspaceScope === 'fixed' && (
            <Select
              label={t('oxeAgents.execution.fixedProjectLabel')}
              value={defaultWorkspaceId}
              onChange={event => { setDefaultWorkspaceId(event.currentTarget.value); setSavedNotice(false) }}
              options={[
                { value: '', label: t('oxeAgents.execution.fixedProjectPlaceholder') },
                ...fixedProjectOptions
              ]}
            />
          )}
        </section>

        <section className={styles.card}>
          <div className={styles.cardHeader}>
            <h3 className={styles.cardTitle}>
              <ShieldCheck size={15} aria-hidden="true" />
              <span>{t('oxeAgents.execution.autonomyCard')}</span>
            </h3>
          </div>

          <div className={styles.fieldStack}>
            <div className={styles.labelRow}>
              <SectionLabel as="span">{t('oxeAgents.execution.modeLabel')}</SectionLabel>
              <InfoHint content={modeHint} />
            </div>
            <SegmentedControl
              className={styles.fullSegment}
              label={t('oxeAgents.execution.modeLabel')}
              value={mode}
              options={[
                { value: 'agent' as CustomAgentMode, label: t('oxeAgents.execution.modeAgent') },
                { value: 'plan' as CustomAgentMode, label: t('oxeAgents.execution.modePlan') },
                { value: 'ask' as CustomAgentMode, label: t('oxeAgents.execution.modeAsk') }
              ]}
              onChange={next => { setMode(next); setSavedNotice(false) }}
            />
          </div>

          <div className={styles.policyBox}>
            <div className={styles.policyHeader}>
              <span className={styles.policyTitle}>{t('oxeAgents.execution.policySummaryTitle')}</span>
            </div>
            <p className={styles.policyMeta}>
              {policyRulesCount === 0
                ? t('oxeAgents.execution.policyNoRules')
                : `${t('oxeAgents.execution.policyRulesCount', { count: policyRulesCount })}${
                    policyDenyCount > 0
                      ? ` · ${t('oxeAgents.execution.policyDeniedCount', { count: policyDenyCount })}`
                      : ''
                  }`}
            </p>
            <div>
              <Button
                variant="ghost"
                size="sm"
                data-testid="open-policy-settings-btn"
                onClick={() => openSettingsPage('policy')}
              >
                <span>{t('oxeAgents.execution.openPolicySettings')}</span>
                <ArrowRight size={13} aria-hidden="true" />
              </Button>
            </div>
          </div>
        </section>

        <section className={styles.card}>
          <div className={styles.cardHeader}>
            <h3 className={styles.cardTitle}>
              <Sparkles size={15} aria-hidden="true" />
              <span>{t('oxeAgents.execution.capabilitiesCard')}</span>
            </h3>
          </div>

          <div className={styles.capSummaryList}>
            <Button
              variant="ghost"
              type="button"
              className={styles.capSummaryRow}
              onClick={() => onOpenTab('memory')}
            >
              <span className={styles.capRowLead}>
                <Brain size={15} aria-hidden="true" />
                <span className={styles.capRowCopy}>
                  <span className={styles.capRowLabel}>{t('oxeAgents.canvas.tabMemory')}</span>
                  <span className={styles.capRowSub}>
                    {t('oxeAgents.memory.budgetLabel', { used: estimatedTokens, max: formatTokenBudget(maxTokens) })}
                  </span>
                </span>
              </span>
              <span className={styles.miniMeter} aria-hidden="true">
                <span
                  className={styles.miniMeterFill}
                  data-level={meterLevel}
                  style={{ transform: `scaleX(${budgetRatio})` }}
                />
              </span>
              <ChevronRight size={14} aria-hidden="true" />
            </Button>

            <Button
              variant="ghost"
              type="button"
              className={styles.capSummaryRow}
              onClick={() => onOpenTab('skills')}
            >
              <span className={styles.capRowLead}>
                <Sparkles size={15} aria-hidden="true" />
                <span className={styles.capRowCopy}>
                  <span className={styles.capRowLabel}>{t('oxeAgents.canvas.tabSkills')}</span>
                  <span className={styles.capRowSub}>
                    {t('oxeAgents.execution.activeSkillsCount', { count: activeSkillsCount })}
                  </span>
                </span>
              </span>
              <ChevronRight size={14} aria-hidden="true" />
            </Button>

            <Button
              variant="ghost"
              type="button"
              className={styles.capSummaryRow}
              onClick={() => onOpenTab('routines')}
            >
              <span className={styles.capRowLead}>
                <Clock size={15} aria-hidden="true" />
                <span className={styles.capRowCopy}>
                  <span className={styles.capRowLabel}>{t('oxeAgents.canvas.tabRoutines')}</span>
                  <span className={styles.capRowSub}>
                    {nextRoutine
                      ? t('oxeAgents.execution.routinesSummaryNext', { name: nextRoutine.name })
                      : routines.length > 0
                        ? t('oxeAgents.execution.routinesSummaryCount', { count: routines.length })
                        : t('oxeAgents.execution.routinesSummaryNone')}
                  </span>
                </span>
              </span>
              <ChevronRight size={14} aria-hidden="true" />
            </Button>
          </div>
        </section>
      </div>

      <div className={styles.formFooter}>
        <div className={styles.footerRight}>
          {savedNotice && <span className={styles.savedNote}>{t('oxeAgents.identity.saved')}</span>}
          {dirty && (
            <Button variant="ghost" size="sm" disabled={saving} onClick={handleRevert}>
              {t('oxeAgents.identity.revert')}
            </Button>
          )}
          <Button type="submit" variant="primary" size="sm" loading={saving} disabled={!dirty}>
            {t('oxeAgents.identity.saveChanges')}
          </Button>
        </div>
      </div>
    </form>
  )
}
