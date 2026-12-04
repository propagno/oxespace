import { useEffect, useState, type ReactElement } from 'react'
import { Plus, Trash2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AgentFaceConfig } from '../../../shared/types/oxe-agents'
import { THREAD_PROVIDERS, threadAgentName } from '../../../shared/threadProviders'
import type { ThreadProvider } from '../../../shared/types/thread'
import { useOxeAgentsStore, type OxePersonalAgentView } from '../../store/oxe-agents.store'
import { usePersonaStore } from '../../store/persona.store'
import { Button, Dialog, IconButton, SectionLabel, SegmentedControl, Select, Switch, TextArea, TextField, toast } from '../../ui'
import { DEFAULT_AGENT_FACE, MascotFacePicker } from '../OxeAgents/mascots'
import { OxeAgentMemoryTab, OxeAgentSkillsTab } from '../OxeAgents/OxeAgentMemorySkillsTabs'
import { OxeAgentRoutinesTab } from '../OxeAgents/OxeAgentRoutinesTab'
import styles from './PersonaSection.module.css'

type PersonaStudioTab = 'general' | 'memory' | 'skills' | 'routines'

export interface PersonaEditorDialogProps {
  open: boolean
  editingAgent: OxePersonalAgentView | null
  onClose: () => void
}

export function PersonaEditorDialog({ open, editingAgent, onClose }: PersonaEditorDialogProps): ReactElement | null {
  const { t, i18n } = useTranslation('thread')
  const liveAgent = useOxeAgentsStore(state => (editingAgent ? state.agents.find(item => item.id === editingAgent.id) ?? editingAgent : null))
  const createAgent = useOxeAgentsStore(state => state.create)
  const updateAgent = useOxeAgentsStore(state => state.update)
  const removeAgent = useOxeAgentsStore(state => state.remove)
  const saveSkill = useOxeAgentsStore(state => state.saveSkill)
  const selectPersona = usePersonaStore(state => state.selectPersona)

  const [tab, setTab] = useState<PersonaStudioTab>('general')
  const [name, setName] = useState('')
  const [role, setRole] = useState('')
  const [brief, setBrief] = useState('')
  const [provider, setProvider] = useState<ThreadProvider>('claude')
  const [useMascot, setUseMascot] = useState(false)
  const [face, setFace] = useState<AgentFaceConfig>(DEFAULT_AGENT_FACE)
  const [skills, setSkills] = useState<string[]>([])
  const [skillDraft, setSkillDraft] = useState('')
  const [saving, setSaving] = useState(false)

  const editingAgentId = editingAgent?.id ?? null

  useEffect(() => {
    if (!open) return
    setTab('general')
    const initial = editingAgentId
      ? useOxeAgentsStore.getState().agents.find(item => item.id === editingAgentId) ?? editingAgent
      : null
    if (initial) {
      setName(initial.name)
      setRole(initial.role ?? '')
      setBrief(initial.brief || initial.instructions || '')
      setProvider(
        initial.provider === 'codex' || initial.provider === 'antigravity'
          ? initial.provider
          : 'claude'
      )
      setUseMascot(Boolean(initial.face?.shape))
      setFace(initial.face ?? DEFAULT_AGENT_FACE)
      setSkills(initial.skills.map(skill => skill.name))
    } else {
      setName('')
      setRole('')
      setBrief('')
      setProvider('claude')
      setUseMascot(false)
      setFace(DEFAULT_AGENT_FACE)
      setSkills([])
    }
    setSkillDraft('')
    // Only reset form + tab when opening or switching to a different agent ID,
    // never when Memory/Skills tabs refresh the same agent in the store.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editingAgentId])

  if (!open) return null

  const locale = i18n.language?.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en'
  const showStudioTabs = Boolean(liveAgent)
  const isGeneralTab = !showStudioTabs || tab === 'general'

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
        ...(useMascot ? { face } : {})
      }
      const saved = editingAgent
        ? await updateAgent(editingAgent.id, payload)
        : await createAgent(payload)
      if (saved) {
        if (!editingAgent) {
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
    if (!editingAgent || saving) return
    setSaving(true)
    try {
      await removeAgent(editingAgent.id)
      selectPersona('general')
      toast({ intent: 'info', title: t('personas.editor.deleted', { name: editingAgent.name }) })
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      size={showStudioTabs ? 'lg' : 'md'}
      testId="persona-editor-dialog"
      title={liveAgent ? liveAgent.name : t('personas.editor.newTitle')}
      description={t('personas.editor.description')}
      onClose={onClose}
      footer={
        isGeneralTab ? (
          <>
            {editingAgent && (
              <Button variant="danger" size="sm" icon={<Trash2 size={14} aria-hidden="true" />} disabled={saving} onClick={() => void handleDelete()}>
                {t('personas.editor.delete')}
              </Button>
            )}
            <Button variant="ghost" disabled={saving} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" disabled={saving || !name.trim()} onClick={() => void handleSave()}>
              {saving ? t('personas.editor.saving') : t('personas.editor.save')}
            </Button>
          </>
        ) : (
          <Button variant="secondary" onClick={onClose}>
            {t('personas.editor.close')}
          </Button>
        )
      }
    >
      <div className={styles.editorForm}>
        {showStudioTabs && (
          <div className={styles.studioTabs}>
            <SegmentedControl<PersonaStudioTab>
              label={t('personas.editor.tabsLabel')}
              value={tab}
              onChange={setTab}
              options={[
                { value: 'general', label: t('personas.editor.tabs.general') },
                { value: 'memory', label: t('personas.editor.tabs.memory') },
                { value: 'skills', label: t('personas.editor.tabs.skills') },
                { value: 'routines', label: t('personas.editor.tabs.routines') }
              ]}
            />
          </div>
        )}

        {isGeneralTab && (
          <>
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

            <TextArea
              label={t('personas.editor.briefLabel')}
              placeholder={t('personas.editor.briefPlaceholder')}
              rows={5}
              value={brief}
              onChange={event => setBrief(event.target.value)}
            />

            {!editingAgent && (
              <div className={styles.skillsBox}>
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
              </div>
            )}

            <div className={styles.mascotSection}>
              <div className={styles.mascotHeader}>
                <SectionLabel as="span">{t('personas.editor.mascotLabel')}</SectionLabel>
                <Switch
                  checked={useMascot}
                  onChange={setUseMascot}
                  ariaLabel={t('personas.editor.mascotToggle')}
                />
              </div>
              {useMascot && (
                <MascotFacePicker
                  value={face}
                  onChange={setFace}
                  agentName={name}
                  locale={locale}
                />
              )}
            </div>
          </>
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
    </Dialog>
  )
}
