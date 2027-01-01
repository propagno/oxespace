import { useEffect, useId, useState, type FormEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Pencil, Plus, Trash2, X } from 'lucide-react'
import {
  DEFAULT_OXE_AGENT_MEMORY_MAX_TOKENS,
  useOxeAgentsStore,
  type OxeAgentSkillDetail,
  type OxePersonalAgentView
} from '../../store/oxe-agents.store'
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  InfoHint,
  SectionLabel,
  TextArea,
  TextField,
  cx
} from '../../ui'
import { useSkillDraft } from './agentDrafts'
import { AgentDraftError } from './AgentDraftError'
import styles from './OxeAgentsStudio.module.css'

export function formatTokenBudget(maxTokens: number): string {
  if (maxTokens >= 1000 && maxTokens % 1000 === 0) return `${maxTokens / 1000}k`
  return String(maxTokens)
}

export function OxeAgentMemoryTab({ agent }: { agent: OxePersonalAgentView }): ReactElement {
  const { t } = useTranslation('thread')
  const aboutInputId = useId()
  const rawNotesInputId = useId()
  const memoryFromStore = useOxeAgentsStore(state => state.memoryByAgent[agent.id])
  const loadMemory = useOxeAgentsStore(state => state.loadMemory)
  const addMemoryNote = useOxeAgentsStore(state => state.addMemoryNote)
  const removeMemoryNote = useOxeAgentsStore(state => state.removeMemoryNote)
  const saveMemory = useOxeAgentsStore(state => state.saveMemory)

  const memory = memoryFromStore ?? agent.memory

  const [subTab, setSubTab] = useState<'notes' | 'about'>('notes')
  const [rawMode, setRawMode] = useState(false)
  const [noteDraft, setNoteDraft] = useState('')
  const [addingNote, setAddingNote] = useState(false)
  const [aboutDraft, setAboutDraft] = useState(memory.aboutYou)
  const [rawNotesDraft, setRawNotesDraft] = useState(memory.rawNotes)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void loadMemory(agent.id)
  }, [agent.id, loadMemory])

  useEffect(() => {
    setAboutDraft(memory.aboutYou)
    setRawNotesDraft(memory.rawNotes)
  }, [agent.id, memory.aboutYou, memory.rawNotes])

  const dirty = aboutDraft !== memory.aboutYou || rawNotesDraft !== memory.rawNotes
  const maxTokens = memory.maxTokens || DEFAULT_OXE_AGENT_MEMORY_MAX_TOKENS
  const estimatedTokens = memory.estimatedTokens ?? 0
  const budgetRatio = Math.min(1, Math.max(0, maxTokens > 0 ? estimatedTokens / maxTokens : 0))

  const handleAddNote = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmed = noteDraft.trim()
    if (!trimmed || addingNote) return
    setAddingNote(true)
    try {
      const next = await addMemoryNote(agent.id, trimmed)
      if (next) setNoteDraft('')
    } finally {
      setAddingNote(false)
    }
  }

  const handleSave = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    try {
      await saveMemory(agent.id, {
        aboutYou: aboutDraft,
        ...(rawMode ? { rawNotes: rawNotesDraft } : {})
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={styles.configPanel} data-testid="oxe-agent-memory-tab">
      <div className={styles.memoryHeader}>
        <div className={styles.memorySubTabs} role="tablist" aria-label={t('oxeAgents.memory.sectionsLabel')}>
          <Button
            variant="ghost"
            size="sm"
            role="tab"
            aria-selected={!rawMode && subTab === 'notes'}
            className={styles.memorySubTab}
            onClick={() => { setRawMode(false); setSubTab('notes') }}
          >
            {t('oxeAgents.memory.notesTab', { count: memory.notes.length })}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            role="tab"
            aria-selected={!rawMode && subTab === 'about'}
            className={styles.memorySubTab}
            onClick={() => { setRawMode(false); setSubTab('about') }}
          >
            {t('oxeAgents.memory.aboutTab')}
          </Button>
        </div>

        <div className={styles.memoryControls}>
          <div className={styles.budgetBox}>
            <span className={styles.budgetText} data-testid="memory-budget-label">
              {t('oxeAgents.memory.budgetLabel', { used: estimatedTokens, max: formatTokenBudget(maxTokens) })}
            </span>
            <div
              className={styles.budgetTrack}
              role="meter"
              aria-label={t('oxeAgents.memory.budgetAria')}
              aria-valuemin={0}
              aria-valuemax={maxTokens}
              aria-valuenow={Math.min(maxTokens, estimatedTokens)}
            >
              <div
                className={cx(
                  styles.budgetFill,
                  budgetRatio >= 0.9
                    ? styles.budgetFillDanger
                    : budgetRatio >= 0.75
                      ? styles.budgetFillWarning
                      : undefined
                )}
                style={{ transform: `scaleX(${budgetRatio})` }}
              />
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={rawMode}
            onClick={() => setRawMode(prev => !prev)}
          >
            {t('oxeAgents.memory.markdownToggle')}
          </Button>
        </div>
      </div>

      {!rawMode && subTab === 'notes' && (
        <>
          {memory.notes.length === 0 ? (
            <EmptyState
              compact
              title={
                <span className={styles.titleRow}>
                  <span>{t('oxeAgents.memory.emptyTitle')}</span>
                  <InfoHint content={t('oxeAgents.memory.emptyBody')} />
                </span>
              }
            />
          ) : (
            <ul className={styles.notesList}>
              {memory.notes.map((note, index) => (
                <li key={`${index}-${note.slice(0, 24)}`} className={styles.noteItem}>
                  <span className={styles.noteText}>{note}</span>
                  <IconButton
                    size="sm"
                    label={t('oxeAgents.memory.removeNote', { index: index + 1 })}
                    icon={<X size={14} />}
                    onClick={() => { void removeMemoryNote(agent.id, index) }}
                  />
                </li>
              ))}
            </ul>
          )}

          <form className={styles.addNoteForm} onSubmit={event => { void handleAddNote(event) }}>
            <div className={styles.addNoteInput}>
              <TextField
                aria-label={t('oxeAgents.memory.newNoteLabel')}
                placeholder={t('oxeAgents.memory.newNotePlaceholder')}
                value={noteDraft}
                onChange={event => setNoteDraft(event.currentTarget.value)}
              />
            </div>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={addingNote}
              disabled={!noteDraft.trim()}
            >
              {t('oxeAgents.memory.addNote')}
            </Button>
          </form>
        </>
      )}

      {!rawMode && subTab === 'about' && (
        <>
          <div className={styles.fieldGroup}>
            <div className={styles.labelRow}>
              <label htmlFor={aboutInputId} className={styles.fieldLabel}>{t('oxeAgents.memory.aboutTab')}</label>
              <InfoHint content={`${t('oxeAgents.memory.aboutHint')} (${t('oxeAgents.memory.savedInAbout')})`} />
            </div>
            <TextArea
              id={aboutInputId}
              rows={7}
              value={aboutDraft}
              onChange={event => setAboutDraft(event.currentTarget.value)}
              placeholder={t('oxeAgents.memory.aboutPlaceholder')}
            />
          </div>
          <div className={styles.configFooter}>
            <span />
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              disabled={!dirty}
              onClick={() => { void handleSave() }}
            >
              {t('oxeAgents.memory.saveMemory')}
            </Button>
          </div>
        </>
      )}

      {rawMode && (
        <>
          <div className={styles.fieldGroup}>
            <div className={styles.labelRow}>
              <label htmlFor={rawNotesInputId} className={styles.fieldLabel}>memory/notes.md</label>
              <InfoHint content={t('oxeAgents.memory.rawHint')} />
            </div>
            <TextArea
              id={rawNotesInputId}
              mono
              rows={7}
              value={rawNotesDraft}
              onChange={event => setRawNotesDraft(event.currentTarget.value)}
            />
          </div>
          <TextArea
            label="memory/about-you.md"
            mono
            rows={4}
            value={aboutDraft}
            onChange={event => setAboutDraft(event.currentTarget.value)}
          />
          <div className={styles.configFooter}>
            <span />
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              disabled={!dirty}
              onClick={() => { void handleSave() }}
            >
              {t('oxeAgents.memory.saveMemory')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

export function OxeAgentSkillsTab({ agent }: { agent: OxePersonalAgentView }): ReactElement {
  const { t } = useTranslation('thread')
  const aboutInputId = useId()
  const rawNotesInputId = useId()
  const skillsFromStore = useOxeAgentsStore(state => state.skillsByAgent[agent.id])
  const loadSkills = useOxeAgentsStore(state => state.loadSkills)
  const saveSkill = useOxeAgentsStore(state => state.saveSkill)
  const deleteSkill = useOxeAgentsStore(state => state.deleteSkill)

  const skills = skillsFromStore ?? agent.skills

  const { draft, edit, clear, expectedRevision, fail, saveError } = useSkillDraft(agent)
  const { editingSlug, name = '', description = '', body = '' } = draft ?? {}
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void loadSkills(agent.id)
  }, [agent.id, loadSkills])

  const openNewForm = (): void => edit({ name: '', description: '', body: '' })

  const openEditForm = (skill: OxeAgentSkillDetail): void => {
    edit({ editingSlug: skill.slug, name: skill.name, description: skill.description, body: skill.body })
  }

  const handleSave = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed || saving) return
    setSaving(true)
    try {
      const skill = {
        expectedRevision,
        ...(editingSlug ? { slug: editingSlug } : {}),
        name: trimmed,
        description: description.trim(),
        body
      }
      const saved = await saveSkill(agent.id, skill)
      if (saved) clear()
      else fail(useOxeAgentsStore.getState().error || t('oxeAgents.sidebar.draftSaveFailed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={styles.configPanel} data-testid="oxe-agent-skills-tab">
      <div className={styles.skillsHeader}>
        <div className={styles.labelRow}>
          <SectionLabel as="h4">{t('oxeAgents.canvas.tabSkills')}</SectionLabel>
          <InfoHint content={t('oxeAgents.skills.hint')} />
        </div>
        <Button variant="secondary" size="sm" icon={<Plus size={14} />} disabled={!!draft} onClick={openNewForm}>
          {t('oxeAgents.skills.newSkill')}
        </Button>
      </div>

      {draft && (
        <form className={styles.skillFormCard} onSubmit={event => { void handleSave(event) }}>
          <SectionLabel as="h4">{editingSlug ? t('oxeAgents.skills.editSkill') : t('oxeAgents.skills.newSkill')}</SectionLabel>
          <TextField
            label={t('oxeAgents.skills.nameLabel')}
            value={name}
            onChange={event => edit({ ...draft, name: event.currentTarget.value })}
            placeholder={t('oxeAgents.skills.namePlaceholder')}
          />
          <TextField
            label={t('oxeAgents.skills.descLabel')}
            value={description}
            onChange={event => edit({ ...draft, description: event.currentTarget.value })}
            placeholder={t('oxeAgents.skills.descPlaceholder')}
          />
          <TextArea
            label={t('oxeAgents.skills.bodyLabel')}
            rows={5}
            value={body}
            onChange={event => edit({ ...draft, body: event.currentTarget.value })}
            placeholder={t('oxeAgents.skills.bodyPlaceholder')}
          />
          {saveError && <AgentDraftError message={saveError} />}
          <div className={styles.configFooter}>
            <Button
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={clear}
            >
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={saving} disabled={!name.trim()}>
              {t('oxeAgents.skills.saveSkill')}
            </Button>
          </div>
        </form>
      )}

      {skills.length === 0 && !draft ? (
        <EmptyState
          compact
          title={
            <span className={styles.titleRow}>
              <span>{t('oxeAgents.skills.emptyTitle')}</span>
              <InfoHint content={t('oxeAgents.skills.emptyBody')} />
            </span>
          }
        />
      ) : (
        <div className={styles.skillCardList}>
          {skills.map(skill => (
            <article key={skill.slug} className={styles.skillCard}>
              <div className={styles.skillCardMain}>
                <div className={styles.skillCardTop}>
                  <span className={styles.skillName}>{skill.name}</span>
                  <Badge intent="neutral">SKILL.md</Badge>
                  {!skill.enabled && (
                    <Badge intent="warning" className={styles.pausedBadge}>
                      {t('oxeAgents.skills.paused')}
                    </Badge>
                  )}
                </div>
                {skill.description && <p className={styles.skillDesc}>{skill.description}</p>}
              </div>
              <div className={styles.skillActions}>
                <IconButton
                  size="sm"
                  label={t('oxeAgents.skills.editAria', { name: skill.name })}
                  icon={<Pencil size={14} />}
                  disabled={!!draft}
                  onClick={() => openEditForm(skill)}
                />
                <IconButton
                  size="sm"
                  label={t('oxeAgents.skills.removeAria', { name: skill.name })}
                  icon={<Trash2 size={14} />}
                  disabled={editingSlug === skill.slug}
                  onClick={() => { void deleteSkill(agent.id, skill.slug) }}
                />
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  )
}
