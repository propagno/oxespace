import { useEffect, useState, type FormEvent, type ReactElement } from 'react'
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
  SectionLabel,
  TextArea,
  TextField,
  cx
} from '../../ui'
import styles from './OxeAgentsStudio.module.css'

export function formatTokenBudget(maxTokens: number): string {
  if (maxTokens >= 1000 && maxTokens % 1000 === 0) return `${maxTokens / 1000}k`
  return String(maxTokens)
}

export function OxeAgentMemoryTab({ agent }: { agent: OxePersonalAgentView }): ReactElement {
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
  const budgetPct = Math.round(budgetRatio * 100)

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
        <div className={styles.memorySubTabs} role="tablist" aria-label="Seções de memória">
          <Button
            variant="ghost"
            size="sm"
            role="tab"
            aria-selected={!rawMode && subTab === 'notes'}
            className={styles.memorySubTab}
            onClick={() => { setRawMode(false); setSubTab('notes') }}
          >
            {`Notas (${memory.notes.length})`}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            role="tab"
            aria-selected={!rawMode && subTab === 'about'}
            className={styles.memorySubTab}
            onClick={() => { setRawMode(false); setSubTab('about') }}
          >
            Sobre você
          </Button>
        </div>

        <div className={styles.memoryControls}>
          <div className={styles.budgetBox}>
            <span className={styles.budgetText} data-testid="memory-budget-label">
              {`${estimatedTokens} de ${formatTokenBudget(maxTokens)}`}
            </span>
            <div
              className={styles.budgetTrack}
              role="meter"
              aria-label="Orçamento de memória"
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
                style={{ width: `${budgetPct}%` }}
              />
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={rawMode}
            onClick={() => setRawMode(prev => !prev)}
          >
            Markdown
          </Button>
        </div>
      </div>

      {!rawMode && subTab === 'notes' && (
        <>
          {memory.notes.length === 0 ? (
            <EmptyState compact title="Nenhuma nota salva ainda">
              Adicione lembretes, preferências ou contexto recorrente para este agente.
            </EmptyState>
          ) : (
            <ul className={styles.notesList}>
              {memory.notes.map((note, index) => (
                <li key={`${index}-${note.slice(0, 24)}`} className={styles.noteItem}>
                  <span className={styles.noteText}>{note}</span>
                  <IconButton
                    size="sm"
                    label={`Remover nota ${index + 1}`}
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
                aria-label="Nova nota de memória"
                placeholder="Algo que este agente deve lembrar…"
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
              Adicionar nota
            </Button>
          </form>
        </>
      )}

      {!rawMode && subTab === 'about' && (
        <>
          <TextArea
            label="Sobre você"
            hint="Preferências pessoais, fuso horário, estilo de escrita ou contexto fixo."
            rows={7}
            value={aboutDraft}
            onChange={event => setAboutDraft(event.currentTarget.value)}
            placeholder="Conte ao agente como você gosta de trabalhar…"
          />
          <div className={styles.configFooter}>
            <span className={styles.skillsHint}>Salvo em memory/about-you.md</span>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              disabled={!dirty}
              onClick={() => { void handleSave() }}
            >
              Salvar memória
            </Button>
          </div>
        </>
      )}

      {rawMode && (
        <>
          <TextArea
            label="memory/notes.md"
            mono
            rows={7}
            value={rawNotesDraft}
            onChange={event => setRawNotesDraft(event.currentTarget.value)}
          />
          <TextArea
            label="memory/about-you.md"
            mono
            rows={4}
            value={aboutDraft}
            onChange={event => setAboutDraft(event.currentTarget.value)}
          />
          <div className={styles.configFooter}>
            <span className={styles.skillsHint}>Edição direta dos arquivos Markdown de memória.</span>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              disabled={!dirty}
              onClick={() => { void handleSave() }}
            >
              Salvar memória
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

export function OxeAgentSkillsTab({ agent }: { agent: OxePersonalAgentView }): ReactElement {
  const skillsFromStore = useOxeAgentsStore(state => state.skillsByAgent[agent.id])
  const loadSkills = useOxeAgentsStore(state => state.loadSkills)
  const saveSkill = useOxeAgentsStore(state => state.saveSkill)
  const deleteSkill = useOxeAgentsStore(state => state.deleteSkill)

  const skills = skillsFromStore ?? agent.skills

  const [formOpen, setFormOpen] = useState(false)
  const [editingSlug, setEditingSlug] = useState<string | undefined>(undefined)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [body, setBody] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setFormOpen(false)
    setEditingSlug(undefined)
    void loadSkills(agent.id)
  }, [agent.id, loadSkills])

  const openNewForm = (): void => {
    setEditingSlug(undefined)
    setName('')
    setDescription('')
    setBody('')
    setFormOpen(true)
  }

  const openEditForm = (skill: OxeAgentSkillDetail): void => {
    setEditingSlug(skill.slug)
    setName(skill.name)
    setDescription(skill.description)
    setBody(skill.body)
    setFormOpen(true)
  }

  const handleSave = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed || saving) return
    setSaving(true)
    try {
      const saved = await saveSkill(agent.id, {
        ...(editingSlug ? { slug: editingSlug } : {}),
        name: trimmed,
        description: description.trim(),
        body
      })
      if (saved) {
        setFormOpen(false)
        setEditingSlug(undefined)
        setName('')
        setDescription('')
        setBody('')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={styles.configPanel} data-testid="oxe-agent-skills-tab">
      <div className={styles.skillsHeader}>
        <p className={styles.skillsHint}>
          Skills ficam na pasta do agente. Ele as lê no início de cada conversa.
        </p>
        <Button variant="secondary" size="sm" icon={<Plus size={14} />} onClick={openNewForm}>
          Nova skill
        </Button>
      </div>

      {formOpen && (
        <form className={styles.skillFormCard} onSubmit={event => { void handleSave(event) }}>
          <SectionLabel as="h4">{editingSlug ? 'Editar skill' : 'Nova skill'}</SectionLabel>
          <TextField
            label="Nome da skill"
            value={name}
            onChange={event => setName(event.currentTarget.value)}
            placeholder="Ex.: Resumo matinal"
          />
          <TextField
            label="Descrição"
            value={description}
            onChange={event => setDescription(event.currentTarget.value)}
            placeholder="Quando e como esta skill deve ser aplicada"
          />
          <TextArea
            label="Instruções (SKILL.md)"
            rows={5}
            value={body}
            onChange={event => setBody(event.currentTarget.value)}
            placeholder="Passos, formato esperado ou checklist…"
          />
          <div className={styles.configFooter}>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => { setFormOpen(false); setEditingSlug(undefined) }}
            >
              Cancelar
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={saving} disabled={!name.trim()}>
              Salvar skill
            </Button>
          </div>
        </form>
      )}

      {skills.length === 0 && !formOpen ? (
        <EmptyState compact title="Nenhuma skill adicionada">
          Crie procedimentos reutilizáveis em SKILL.md para padronizar suas rotinas.
        </EmptyState>
      ) : (
        <div className={styles.skillCardList}>
          {skills.map(skill => (
            <article key={skill.slug} className={styles.skillCard}>
              <div className={styles.skillCardMain}>
                <div className={styles.skillCardTop}>
                  <span className={styles.skillName}>{skill.name}</span>
                  <Badge intent="neutral">SKILL.md</Badge>
                  {!skill.enabled && <Badge intent="warning">Pausada</Badge>}
                </div>
                {skill.description && <p className={styles.skillDesc}>{skill.description}</p>}
              </div>
              <div className={styles.skillActions}>
                <IconButton
                  size="sm"
                  label={`Editar skill ${skill.name}`}
                  icon={<Pencil size={14} />}
                  onClick={() => openEditForm(skill)}
                />
                <IconButton
                  size="sm"
                  label={`Remover skill ${skill.name}`}
                  icon={<Trash2 size={14} />}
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
