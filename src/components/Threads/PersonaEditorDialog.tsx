import { useEffect, useState, type ReactElement } from 'react'
import { Plus, Trash2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AgentFaceConfig } from '../../../shared/types/oxe-agents'
import { THREAD_PROVIDERS, threadAgentName } from '../../../shared/threadProviders'
import type { ThreadProvider } from '../../../shared/types/thread'
import { useOxeAgentsStore, type OxePersonalAgentView } from '../../store/oxe-agents.store'
import { usePersonaStore } from '../../store/persona.store'
import { Button, Dialog, IconButton, SectionLabel, Select, Switch, TextArea, TextField, toast } from '../../ui'
import { DEFAULT_AGENT_FACE, MascotFacePicker } from '../OxeAgents/mascots'
import styles from './PersonaSection.module.css'

export interface PersonaEditorDialogProps {
  open: boolean
  editingAgent: OxePersonalAgentView | null
  onClose: () => void
}

export function PersonaEditorDialog({ open, editingAgent, onClose }: PersonaEditorDialogProps): ReactElement | null {
  const { t, i18n } = useTranslation('thread')
  const createAgent = useOxeAgentsStore(state => state.create)
  const updateAgent = useOxeAgentsStore(state => state.update)
  const removeAgent = useOxeAgentsStore(state => state.remove)
  const saveSkill = useOxeAgentsStore(state => state.saveSkill)
  const selectPersona = usePersonaStore(state => state.selectPersona)

  const [name, setName] = useState('')
  const [role, setRole] = useState('')
  const [brief, setBrief] = useState('')
  const [provider, setProvider] = useState<ThreadProvider>('claude')
  const [useMascot, setUseMascot] = useState(false)
  const [face, setFace] = useState<AgentFaceConfig>(DEFAULT_AGENT_FACE)
  const [skills, setSkills] = useState<string[]>([])
  const [skillDraft, setSkillDraft] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    if (editingAgent) {
      setName(editingAgent.name)
      setRole(editingAgent.role ?? '')
      setBrief(editingAgent.brief || editingAgent.instructions || '')
      setProvider(
        editingAgent.provider === 'codex' || editingAgent.provider === 'antigravity'
          ? editingAgent.provider
          : 'claude'
      )
      setUseMascot(Boolean(editingAgent.face?.shape))
      setFace(editingAgent.face ?? DEFAULT_AGENT_FACE)
      setSkills(editingAgent.skills.map(skill => skill.name))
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
  }, [open, editingAgent])

  if (!open) return null

  const locale = i18n.language?.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en'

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
        const existingNames = new Set(saved.skills.map(s => s.name))
        for (const skillName of skills) {
          if (!existingNames.has(skillName)) {
            await saveSkill(saved.id, { name: skillName, description: '', body: '', enabled: true })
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
      size="md"
      testId="persona-editor-dialog"
      title={editingAgent ? t('personas.editor.editTitle') : t('personas.editor.newTitle')}
      description={t('personas.editor.description')}
      onClose={onClose}
      footer={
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
      }
    >
      <div className={styles.editorForm}>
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
      </div>
    </Dialog>
  )
}
