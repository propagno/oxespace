import { useEffect, useId, useMemo, useState, type FormEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Smile, Trash2 } from 'lucide-react'
import type { AgentFaceConfig } from '../../../shared/types/oxe-agents'
import type { ThreadProvider } from '../../../shared/types/thread'
import { useAccountStore } from '../../store/account.store'
import { useOxeAgentsStore, type OxePersonalAgentView } from '../../store/oxe-agents.store'
import {
  Badge,
  Button,
  ConfirmDialog,
  InfoHint,
  SectionLabel,
  SegmentedControl,
  Select,
  TextArea,
  TextField
} from '../../ui'
import { MascotFacePicker, SergipeMascot } from './mascots'
import { OxeAgentMemoryTab, OxeAgentSkillsTab, formatTokenBudget } from './OxeAgentMemorySkillsTabs'
import { OxeAgentRoutinesTab, isAgentSchedule } from './OxeAgentRoutinesTab'
import styles from './OxeAgentsStudio.module.css'

export { formatTokenBudget }

export type OxeAgentConfigTab = 'settings' | 'memory' | 'skills' | 'routines'

export interface OxeAgentConfigTabsProps {
  agent: OxePersonalAgentView
  activeTab?: OxeAgentConfigTab
  onTabChange?: (tab: OxeAgentConfigTab) => void
  onDeleted?: (agentId: string) => void
}

const PROVIDER_OPTIONS: Array<{ value: ThreadProvider; label: string }> = [
  { value: 'claude', label: 'Claude' },
  { value: 'codex', label: 'Codex' },
  { value: 'antigravity', label: 'Antigravity' }
]

function normalizeProvider(value?: string): ThreadProvider {
  if (value === 'codex' || value === 'antigravity') return value
  return 'claude'
}

function facesEqual(a: AgentFaceConfig, b: AgentFaceConfig): boolean {
  return a.shape === b.shape && a.color.toLowerCase() === b.color.toLowerCase() && a.eyeStyle === b.eyeStyle
}

export function OxeAgentConfigTabs({
  agent,
  activeTab,
  onTabChange,
  onDeleted
}: OxeAgentConfigTabsProps): ReactElement {
  const { t, i18n } = useTranslation('thread')
  const locale = i18n.language === 'pt-BR' ? 'pt-BR' : 'en'
  const briefInputId = useId()
  const [internalTab, setInternalTab] = useState<OxeAgentConfigTab>('settings')
  const currentTab = activeTab ?? internalTab
  const setTab = (next: OxeAgentConfigTab): void => {
    setInternalTab(next)
    onTabChange?.(next)
  }

  const memoryFromStore = useOxeAgentsStore(state => state.memoryByAgent[agent.id])
  const skillsFromStore = useOxeAgentsStore(state => state.skillsByAgent[agent.id])
  const updateAgent = useOxeAgentsStore(state => state.update)
  const removeAgent = useOxeAgentsStore(state => state.remove)

  const accounts = useAccountStore(state => state.accounts)
  const accountsLoaded = useAccountStore(state => state.accountsLoaded)
  const loadAccounts = useAccountStore(state => state.loadAccounts)

  const memoryCount = memoryFromStore?.notes.length ?? agent.memory.notes.length
  const skillsCount = skillsFromStore?.length ?? agent.skills.length
  const [routinesCount, setRoutinesCount] = useState(0)

  const [name, setName] = useState(agent.name)
  const [face, setFace] = useState<AgentFaceConfig>(agent.face)
  const [facePickerOpen, setFacePickerOpen] = useState(false)
  const [provider, setProvider] = useState<ThreadProvider>(normalizeProvider(agent.provider))
  const [accountId, setAccountId] = useState<string>(agent.accountId ?? '')
  const [model, setModel] = useState<string>(agent.model ?? '')
  const [brief, setBrief] = useState<string>(agent.brief)
  const [savingSettings, setSavingSettings] = useState(false)
  const [savedNotice, setSavedNotice] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    setName(agent.name)
    setFace(agent.face)
    setFacePickerOpen(false)
    setProvider(normalizeProvider(agent.provider))
    setAccountId(agent.accountId ?? '')
    setModel(agent.model ?? '')
    setBrief(agent.brief)
    setSavedNotice(false)
  }, [agent.id, agent.updatedAt])

  useEffect(() => {
    if (!accountsLoaded) void loadAccounts()
  }, [accountsLoaded, loadAccounts])

  useEffect(() => {
    const api = window.oxe?.schedules
    if (!api) {
      setRoutinesCount(0)
      return
    }
    let live = true
    const loadRoutinesCount = (): void => {
      void api.state()
        .then(state => {
          if (!live) return
          const count = (state?.schedules ?? []).filter(item => isAgentSchedule(item, agent)).length
          setRoutinesCount(count)
        })
        .catch(() => {
          if (live) setRoutinesCount(0)
        })
    }
    loadRoutinesCount()
    const unsubscribe = api.onChanged?.(() => {
      loadRoutinesCount()
    })
    return () => {
      live = false
      unsubscribe?.()
    }
  }, [agent.slug, agent.homePath])

  const providerAccounts = useMemo(
    () => accounts.filter(acc => acc.provider === provider),
    [accounts, provider]
  )

  const settingsDirty = useMemo(() => {
    return (
      name.trim() !== agent.name ||
      !facesEqual(face, agent.face) ||
      provider !== normalizeProvider(agent.provider) ||
      accountId !== (agent.accountId ?? '') ||
      model.trim() !== (agent.model ?? '') ||
      brief !== agent.brief
    )
  }, [accountId, agent, brief, face, model, name, provider])

  const handleProviderChange = (next: ThreadProvider): void => {
    setProvider(next)
    if (accountId && !accounts.some(acc => acc.id === accountId && acc.provider === next)) {
      setAccountId('')
    }
  }

  const handleRevertSettings = (): void => {
    setName(agent.name)
    setFace(agent.face)
    setFacePickerOpen(false)
    setProvider(normalizeProvider(agent.provider))
    setAccountId(agent.accountId ?? '')
    setModel(agent.model ?? '')
    setBrief(agent.brief)
    setSavedNotice(false)
  }

  const handleSaveSettings = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmedName = name.trim()
    if (!trimmedName || savingSettings) return
    setSavingSettings(true)
    setSavedNotice(false)
    try {
      const updated = await updateAgent(agent.id, {
        name: trimmedName,
        face,
        provider,
        accountId: accountId || null,
        model: model.trim() || null,
        brief
      })
      if (updated) setSavedNotice(true)
    } finally {
      setSavingSettings(false)
    }
  }

  const handleDeleteConfirm = async (): Promise<void> => {
    if (deleting) return
    setDeleting(true)
    try {
      const removed = await removeAgent(agent.id)
      if (removed) {
        setConfirmDelete(false)
        onDeleted?.(agent.id)
      }
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className={styles.configShell} data-testid="oxe-agent-config-tabs">
      <div className={styles.configTabList} role="tablist" aria-label={t('oxeAgents.config.tabsLabel')}>
        <Button
          variant="ghost"
          size="sm"
          role="tab"
          aria-selected={currentTab === 'settings'}
          className={styles.configTabButton}
          onClick={() => setTab('settings')}
        >
          {t('oxeAgents.config.tabSettings')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          role="tab"
          aria-selected={currentTab === 'memory'}
          className={styles.configTabButton}
          onClick={() => setTab('memory')}
        >
          <span>{t('oxeAgents.canvas.tabMemory')}</span>
          <Badge intent="neutral">{memoryCount}</Badge>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          role="tab"
          aria-selected={currentTab === 'skills'}
          className={styles.configTabButton}
          onClick={() => setTab('skills')}
        >
          <span>{t('oxeAgents.canvas.tabSkills')}</span>
          <Badge intent="neutral">{skillsCount}</Badge>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          role="tab"
          aria-selected={currentTab === 'routines'}
          className={styles.configTabButton}
          onClick={() => setTab('routines')}
        >
          <span>{t('oxeAgents.canvas.tabRoutines')}</span>
          <Badge intent="neutral">{routinesCount}</Badge>
        </Button>
      </div>

      {currentTab === 'settings' && (
        <form className={styles.configPanel} onSubmit={event => { void handleSaveSettings(event) }}>
          <div className={styles.identityEditRow}>
            <div className={styles.identityMascotPreview}>
              <SergipeMascot face={face} size={28} state={agent.state ?? 'idle'} decorative />
            </div>
            <div className={styles.identityNameField}>
              <TextField
                label={t('oxeAgents.identity.nameLabel')}
                value={name}
                onChange={event => { setName(event.currentTarget.value); setSavedNotice(false) }}
                placeholder={t('oxeAgents.identity.namePlaceholder')}
              />
            </div>
            <Button
              variant="secondary"
              size="sm"
              icon={<Smile size={14} />}
              aria-expanded={facePickerOpen}
              onClick={() => setFacePickerOpen(open => !open)}
            >
              {t('oxeAgents.identity.changeFace')}
            </Button>
          </div>

          {facePickerOpen && (
            <div className={styles.pickerDrawer} data-testid="settings-face-picker-drawer">
              <MascotFacePicker
                value={face}
                onChange={next => { setFace(next); setSavedNotice(false) }}
                agentName={name}
                locale={locale}
              />
            </div>
          )}

          <div className={styles.sectionBlock}>
            <SectionLabel as="span">{t('oxeAgents.execution.engineLabel')}</SectionLabel>
            <SegmentedControl
              label={t('oxeAgents.execution.engineLabel')}
              value={provider}
              options={PROVIDER_OPTIONS}
              onChange={next => { handleProviderChange(next); setSavedNotice(false) }}
            />
          </div>

          <div className={styles.fieldGridTwo}>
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
            <TextField
              label={t('oxeAgents.execution.modelLabel')}
              mono
              value={model}
              onChange={event => { setModel(event.currentTarget.value); setSavedNotice(false) }}
              placeholder={t('oxeAgents.execution.modelPlaceholder')}
            />
          </div>

          <div className={styles.fieldGroup}>
            <div className={styles.labelRow}>
              <label htmlFor={briefInputId} className={styles.fieldLabel}>{t('oxeAgents.identity.briefLabel')}</label>
              <InfoHint content={t('oxeAgents.identity.briefHint')} />
            </div>
            <TextArea
              id={briefInputId}
              rows={6}
              value={brief}
              onChange={event => { setBrief(event.currentTarget.value); setSavedNotice(false) }}
              placeholder={t('oxeAgents.identity.briefPlaceholder')}
            />
          </div>

          <div className={styles.homePathRow}>
            <div className={styles.labelRow}>
              <span className={styles.homePathLabel}>{t('oxeAgents.identity.homePathLabel')}</span>
              <InfoHint content={t('oxeAgents.identity.homePathHint')} />
            </div>
            <code className={styles.homePathCode}>{`~/.oxespace/agents/${agent.slug}`}</code>
          </div>

          <div className={styles.configFooter}>
            <Button
              variant="ghost"
              size="sm"
              icon={<Trash2 size={14} />}
              className={styles.dangerGhostButton}
              onClick={() => setConfirmDelete(true)}
            >
              {t('oxeAgents.identity.deleteAgent')}
            </Button>
            <div className={styles.footerRight}>
              {savedNotice && <span className={styles.savedNote}>{t('oxeAgents.identity.saved')}</span>}
              {settingsDirty && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={savingSettings}
                  onClick={handleRevertSettings}
                >
                  {t('oxeAgents.identity.revert')}
                </Button>
              )}
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={savingSettings}
                disabled={!settingsDirty || !name.trim()}
              >
                {t('oxeAgents.identity.save')}
              </Button>
            </div>
          </div>
        </form>
      )}

      {currentTab === 'memory' && <OxeAgentMemoryTab agent={agent} />}
      {currentTab === 'skills' && <OxeAgentSkillsTab agent={agent} />}
      {currentTab === 'routines' && <OxeAgentRoutinesTab agent={agent} onCountChange={setRoutinesCount} />}

      {confirmDelete && (
        <ConfirmDialog
          title={t('oxeAgents.identity.deleteTitle', { name: agent.name })}
          description={t('oxeAgents.identity.deleteDescription', { slug: agent.slug })}
          confirmLabel={t('oxeAgents.identity.deleteAgent')}
          cancelLabel={t('common.cancel')}
          danger
          busy={deleting}
          onConfirm={() => { void handleDeleteConfirm() }}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
    </div>
  )
}
