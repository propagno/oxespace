import { useState, type ReactElement } from 'react'
import { Bot, Brain, CalendarClock, Plus, SlidersHorizontal, Sparkles, Trash2, Wrench, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AgentFaceConfig } from '../../../shared/types/oxe-agents'
import { THREAD_PROVIDERS, threadAgentName } from '../../../shared/threadProviders'
import type { ThreadProvider } from '../../../shared/types/thread'
import { useOxeAgentsStore, type OxePersonalAgentView } from '../../store/oxe-agents.store'
import { usePersonaStore } from '../../store/persona.store'
import { Badge, Button, Dialog, IconButton, SectionLabel, Select, Switch, TextArea, TextField, cx, toast } from '../../ui'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { DEFAULT_AGENT_FACE, MascotFacePicker, SergipeMascot } from '../OxeAgents/mascots'
import { OxeAgentMemoryTab, OxeAgentSkillsTab } from '../OxeAgents/OxeAgentMemorySkillsTabs'
import { OxeAgentRoutinesTab } from '../OxeAgents/OxeAgentRoutinesTab'
import styles from './PersonaSection.module.css'

type AgentStudioTab = 'general' | 'mascot' | 'memory' | 'skills' | 'routines'

export interface PersonaEditorDialogProps {
  open: boolean
  editingAgent: OxePersonalAgentView | null
  onClose: () => void
}

function initialProviderOf(agent: OxePersonalAgentView | null): ThreadProvider {
  if (agent?.provider === 'codex' || agent?.provider === 'antigravity') return agent.provider
  return 'claude'
}

function AgentStudioDialogBody({
  initialAgent,
  onClose
}: {
  initialAgent: OxePersonalAgentView | null
  onClose: () => void
}): ReactElement {
  const { t, i18n } = useTranslation('thread')
  const liveAgent = useOxeAgentsStore(state => (
    initialAgent ? state.agents.find(item => item.id === initialAgent.id) ?? initialAgent : null
  ))
  const memoryState = useOxeAgentsStore(state => (initialAgent ? state.memoryByAgent[initialAgent.id] : undefined))
  const skillsState = useOxeAgentsStore(state => (initialAgent ? state.skillsByAgent[initialAgent.id] : undefined))
  const createAgent = useOxeAgentsStore(state => state.create)
  const updateAgent = useOxeAgentsStore(state => state.update)
  const removeAgent = useOxeAgentsStore(state => state.remove)
  const saveSkill = useOxeAgentsStore(state => state.saveSkill)
  const selectPersona = usePersonaStore(state => state.selectPersona)

  const [tab, setTab] = useState<AgentStudioTab>('general')
  const [name, setName] = useState(initialAgent?.name ?? '')
  const [role, setRole] = useState(initialAgent?.role ?? '')
  const [brief, setBrief] = useState(initialAgent?.brief || initialAgent?.instructions || '')
  const [provider, setProvider] = useState<ThreadProvider>(() => initialProviderOf(initialAgent))
  const [useMascot, setUseMascot] = useState(Boolean(initialAgent?.face?.shape))
  const [face, setFace] = useState<AgentFaceConfig>(initialAgent?.face ?? DEFAULT_AGENT_FACE)
  const [skills, setSkills] = useState<string[]>(() => initialAgent?.skills.map(skill => skill.name) ?? [])
  const [skillDraft, setSkillDraft] = useState('')
  const [saving, setSaving] = useState(false)

  const locale = i18n.language?.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en'
  const isEditing = Boolean(liveAgent)
  const isFormTab = tab === 'general' || tab === 'mascot'

  const notesCount = (memoryState ?? liveAgent?.memory)?.notes.length ?? 0
  const skillsCount = (skillsState ?? liveAgent?.skills)?.length ?? skills.length
  const briefChars = new Intl.NumberFormat(i18n.language || 'pt-BR').format(brief.length)

  const addSkill = (): void => {
    const trimmed = skillDraft.trim()
    if (!trimmed || skills.includes(trimmed)) return
    setSkills(prev => [...prev, trimmed])
    setSkillDraft('')
  }

  const handleSave = async (): Promise<void> => {
    const trimmedName = name.trim()
    if (!trimmedName || saving) return
    setSaving(true)
    try {
      const payload = {
        name: trimmedName,
        role: role.trim(),
        brief: brief.trim(),
        instructions: brief.trim(),
        provider,
        ...(useMascot ? { face } : { face: undefined })
      }
      const saved = liveAgent
        ? await updateAgent(liveAgent.id, payload)
        : await createAgent(payload)
      if (saved) {
        if (!liveAgent) {
          const existingNames = new Set(saved.skills.map(s => s.name))
          for (const skillName of skills) {
            if (!existingNames.has(skillName)) {
              await saveSkill(saved.id, { name: skillName, description: '', body: '', enabled: true })
            }
          }
        }
        selectPersona(`personal:${saved.id}`)
        toast({ intent: 'success', title: t('personas.editor.saved', { name: saved.name }) })
      } else {
        toast({ intent: 'warning', title: t('personas.editor.saveFallback') })
      }
      onClose()
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (): Promise<void> => {
    if (!liveAgent || saving) return
    setSaving(true)
    try {
      await removeAgent(liveAgent.id)
      selectPersona('')
      toast({ intent: 'info', title: t('personas.editor.deleted', { name: liveAgent.name }) })
      onClose()
    } finally {
      setSaving(false)
    }
  }

  const navTabs: Array<{ id: AgentStudioTab; label: string; icon: ReactElement; count?: number }> = [
    { id: 'general', label: t('personas.editor.tabs.general'), icon: <SlidersHorizontal size={14} aria-hidden="true" /> },
    { id: 'mascot', label: t('personas.editor.tabs.mascot'), icon: <Sparkles size={14} aria-hidden="true" /> },
    ...(isEditing
      ? [
          { id: 'memory' as const, label: t('personas.editor.tabs.memory'), icon: <Brain size={14} aria-hidden="true" />, count: notesCount },
          { id: 'skills' as const, label: t('personas.editor.tabs.skills'), icon: <Wrench size={14} aria-hidden="true" />, count: skillsCount },
          { id: 'routines' as const, label: t('personas.editor.tabs.routines'), icon: <CalendarClock size={14} aria-hidden="true" /> }
        ]
      : [])
  ]

  return (
    <Dialog
      size="lg"
      testId="persona-editor-dialog"
      title={isEditing ? t('personas.editor.editTitle') : t('personas.editor.newTitle')}
      description={isEditing ? undefined : t('personas.editor.description')}
      onClose={onClose}
      actions={
        isFormTab
          ? {
              extra: liveAgent ? (
                <Button
                  variant="ghost"
                  className={styles.deleteGhostBtn}
                  icon={<Trash2 size={14} aria-hidden="true" />}
                  disabled={saving}
                  onClick={() => void handleDelete()}
                >
                  {t('personas.editor.delete')}
                </Button>
              ) : undefined,
              cancel: { label: t('common.cancel'), disabled: saving },
              primary: {
                label: saving
                  ? t('personas.editor.saving')
                  : isEditing
                    ? t('personas.editor.save')
                    : t('personas.editor.create'),
                disabled: saving || !name.trim(),
                loading: saving,
                onClick: () => void handleSave()
              }
            }
          : {
              cancel: { label: t('personas.editor.close') }
            }
      }
    >
      <div className={styles.studioShell}>
        {/* Live Identity Hero Strip */}
        <div className={styles.studioHero}>
          <button
            type="button"
            className={styles.studioAvatar}
            onClick={() => setTab('mascot')}
            title={t('personas.editor.customizeMascot')}
            aria-label={t('personas.editor.customizeMascot')}
          >
            {useMascot ? (
              <SergipeMascot face={face} size={36} state="idle" decorative />
            ) : (
              <Bot size={22} aria-hidden="true" />
            )}
          </button>

          <div className={styles.studioIdentity}>
            <div className={styles.studioIdentityTop}>
              <h3 className={styles.studioName}>
                {name.trim() || t('personas.editor.namePlaceholder')}
              </h3>
              <Badge intent="neutral" className={styles.engineBadge}>
                <AgentProviderIcon provider={provider} size={12} />
                <span>{threadAgentName(provider)}</span>
              </Badge>
            </div>
            <p className={styles.studioRole}>
              {role.trim() || t('personas.editor.rolePlaceholder')}
            </p>
            {liveAgent && (
              <div className={styles.studioMeta}>
                <span>{t('personas.editor.notesCount', { count: notesCount })}</span>
                <span aria-hidden="true">·</span>
                <span>{t('personas.editor.skillsCount', { count: skillsCount })}</span>
                {liveAgent.slug && (
                  <>
                    <span aria-hidden="true">·</span>
                    <code className={styles.studioPath}>{`~/.oxespace/agents/${liveAgent.slug}`}</code>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Studio Underline Tab Navigation */}
        <div className={styles.studioNav} role="tablist" aria-label={t('personas.editor.tabsLabel')}>
          {navTabs.map(item => {
            const active = tab === item.id
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-tab-id={item.id}
                className={cx(styles.studioTab, active && styles.studioTabActive)}
                onClick={() => setTab(item.id)}
              >
                {item.icon}
                <span>{item.label}</span>
                {typeof item.count === 'number' && item.count > 0 && (
                  <span className={styles.studioTabCount}>{item.count}</span>
                )}
              </button>
            )
          })}
        </div>

        {/* Tab Panels */}
        <div className={styles.studioPanel} role="tabpanel">
          {tab === 'general' && (
            <div className={styles.generalStack}>
              <section className={styles.formCard}>
                <div className={styles.cardHeader}>
                  <SectionLabel as="h4">{t('personas.editor.identitySection')}</SectionLabel>
                </div>
                <div className={styles.editorGrid}>
                  <TextField
                    label={t('personas.editor.nameLabel')}
                    placeholder={t('personas.editor.namePlaceholder')}
                    value={name}
                    maxLength={60}
                    onChange={event => setName(event.target.value)}
                    autoFocus
                  />
                  <Select
                    label={t('personas.editor.providerLabel')}
                    value={provider}
                    onChange={event => setProvider(event.target.value as ThreadProvider)}
                    options={THREAD_PROVIDERS.map(id => ({ value: id, label: threadAgentName(id) }))}
                  />
                </div>
                <TextField
                  label={t('personas.editor.roleLabel')}
                  placeholder={t('personas.editor.rolePlaceholder')}
                  value={role}
                  maxLength={100}
                  onChange={event => setRole(event.target.value)}
                />
              </section>

              <section className={styles.formCard}>
                <div className={styles.cardHeader}>
                  <div className={styles.cardHeaderText}>
                    <SectionLabel as="h4">{t('personas.editor.briefSection')}</SectionLabel>
                    <span className={styles.cardHint}>{t('personas.editor.briefHint')}</span>
                  </div>
                  <span className={styles.charCounter}>{t('personas.editor.charsCount', { count: briefChars })}</span>
                </div>
                <TextArea
                  aria-label={t('personas.editor.briefLabel')}
                  placeholder={t('personas.editor.briefPlaceholder')}
                  rows={9}
                  value={brief}
                  onChange={event => setBrief(event.target.value)}
                />
              </section>

              {!isEditing && (
                <section className={styles.formCard}>
                  <div className={styles.skillInputRow}>
                    <TextField
                      label={t('personas.editor.skillsLabel')}
                      placeholder={t('personas.editor.skillsPlaceholder')}
                      value={skillDraft}
                      onChange={event => setSkillDraft(event.target.value)}
                      onKeyDown={event => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          addSkill()
                        }
                      }}
                    />
                    <Button size="sm" variant="secondary" icon={<Plus size={14} aria-hidden="true" />} disabled={!skillDraft.trim()} onClick={addSkill}>
                      {t('personas.editor.addSkill')}
                    </Button>
                  </div>
                  {skills.length > 0 && (
                    <div className={styles.skillChips}>
                      {skills.map(skill => (
                        <span key={skill} className={styles.skillChip}>
                          <span>{skill}</span>
                          <IconButton
                            size="sm"
                            variant="ghost"
                            className={styles.skillRemove}
                            label={t('personas.editor.removeSkill', { skill })}
                            icon={<X size={11} aria-hidden="true" />}
                            onClick={() => setSkills(prev => prev.filter(item => item !== skill))}
                          />
                        </span>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </div>
          )}

          {tab === 'mascot' && (
            <div className={styles.mascotPane}>
              <div className={styles.mascotToggleCard}>
                <div className={styles.mascotToggleCopy}>
                  <SectionLabel as="span">{t('personas.editor.mascotLabel')}</SectionLabel>
                  <p className={styles.cardHint}>{t('personas.editor.mascotHint')}</p>
                </div>
                <Switch
                  checked={useMascot}
                  onChange={setUseMascot}
                  ariaLabel={t('personas.editor.mascotToggle')}
                />
              </div>

              {useMascot ? (
                <div className={styles.mascotPickerWrap}>
                  <MascotFacePicker
                    value={face}
                    onChange={setFace}
                    agentName={name || t('personas.editor.newTitle')}
                    locale={locale}
                  />
                </div>
              ) : (
                <div className={styles.mascotDisabledState}>
                  <div className={styles.mascotDisabledIcon} aria-hidden="true">
                    <Bot size={24} />
                  </div>
                  <strong>{t('personas.editor.mascotEmptyTitle')}</strong>
                  <p>{t('personas.editor.mascotEmptyBody')}</p>
                </div>
              )}
            </div>
          )}

          {liveAgent && tab === 'memory' && (
            <div className={styles.studioTabBody}>
              <OxeAgentMemoryTab agent={liveAgent} />
            </div>
          )}

          {liveAgent && tab === 'skills' && (
            <div className={styles.studioTabBody}>
              <OxeAgentSkillsTab agent={liveAgent} />
            </div>
          )}

          {liveAgent && tab === 'routines' && (
            <div className={styles.studioTabBody}>
              <OxeAgentRoutinesTab agent={liveAgent} />
            </div>
          )}
        </div>
      </div>
    </Dialog>
  )
}

export function PersonaEditorDialog({ open, editingAgent, onClose }: PersonaEditorDialogProps): ReactElement | null {
  if (!open) return null
  return (
    <AgentStudioDialogBody
      key={editingAgent?.id ?? 'new'}
      initialAgent={editingAgent}
      onClose={onClose}
    />
  )
}
