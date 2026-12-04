import { useEffect, useMemo, type ReactElement } from 'react'
import { Bot, ChevronDown, Pencil, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useOxeAgentsStore } from '../../store/oxe-agents.store'
import { resolvePersonas, usePersonaStore, type ResolvedPersona } from '../../store/persona.store'
import { useUIStore } from '../../store/ui.store'
import { Button, IconButton } from '../../ui'
import { SergipeMascot } from '../OxeAgents/mascots'
import { useCustomAgents } from './useCustomAgents'
import { PersonaEditorDialog } from './PersonaEditorDialog'
import styles from './PersonaSection.module.css'

export interface ThreadPersonasSectionProps {
  rootPath?: string
  onSelectPersona?: (persona: ResolvedPersona | null) => void
}

function AgentIcon({ persona }: { persona: ResolvedPersona }): ReactElement {
  if (persona.face?.shape) {
    return <SergipeMascot face={persona.face} size={15} state="idle" decorative />
  }
  return <Bot size={14} aria-hidden="true" />
}

/** Collapsible AGENTS section in the OxeChat sidebar uniting ~/.oxespace/agents/ and workspace custom agents. */
export function ThreadPersonasSection({ rootPath, onSelectPersona }: ThreadPersonasSectionProps): ReactElement {
  const { t } = useTranslation('thread')
  const personalAgents = useOxeAgentsStore(state => state.agents)
  const loaded = useOxeAgentsStore(state => state.loaded)
  const loadAgents = useOxeAgentsStore(state => state.load)
  const customAgents = useCustomAgents(rootPath)

  const activePersonaId = usePersonaStore(state => state.activePersonaId)
  const expanded = usePersonaStore(state => state.personasExpanded)
  const editorOpen = usePersonaStore(state => state.editorOpen)
  const editingPersonalAgentId = usePersonaStore(state => state.editingPersonalAgentId)
  const selectPersona = usePersonaStore(state => state.selectPersona)
  const toggleExpanded = usePersonaStore(state => state.togglePersonasExpanded)
  const openPersonaEditor = usePersonaStore(state => state.openPersonaEditor)
  const closePersonaEditor = usePersonaStore(state => state.closePersonaEditor)

  const isOxeAgentsOpen = useUIStore(state => state.isOxeAgentsOpen)
  const closeOxeAgents = useUIStore(state => state.closeOxeAgents)

  useEffect(() => {
    if (!loaded) void loadAgents()
  }, [loaded, loadAgents])

  useEffect(() => {
    if (isOxeAgentsOpen) {
      openPersonaEditor(null)
      closeOxeAgents()
    }
  }, [isOxeAgentsOpen, openPersonaEditor, closeOxeAgents])

  const personas = useMemo(
    () => resolvePersonas(personalAgents, customAgents, t),
    [personalAgents, customAgents, t]
  )

  const editingAgent = useMemo(
    () => (editingPersonalAgentId ? personalAgents.find(item => item.id === editingPersonalAgentId) ?? null : null),
    [editingPersonalAgentId, personalAgents]
  )

  return (
    <section className={styles.section} data-ui="thread-personas-section" aria-label={t('personas.heading')}>
      <div className={styles.headerRow}>
        <Button
          variant="ghost"
          size="sm"
          className={styles.toggle}
          aria-expanded={expanded}
          data-testid="personas-section-toggle"
          onClick={toggleExpanded}
        >
          <ChevronDown size={12} className={styles.chevron} aria-hidden="true" />
          <span>{t('personas.heading')}</span>
        </Button>
        <IconButton
          size="sm"
          label={t('personas.newPersona')}
          title={t('personas.newPersona')}
          data-testid="new-persona-icon-btn"
          icon={<Plus size={13} aria-hidden="true" />}
          onClick={() => openPersonaEditor(null)}
        />
      </div>

      {expanded && (
        <div className={styles.list} role="list">
          {personas.length === 0 ? (
            <div className={styles.emptyState}>
              <span className={styles.emptyText}>{t('personas.emptySidebar')}</span>
              <Button
                size="sm"
                variant="ghost"
                className={styles.emptyAction}
                icon={<Plus size={12} aria-hidden="true" />}
                onClick={() => openPersonaEditor(null)}
              >
                {t('personas.newPersona')}
              </Button>
            </div>
          ) : (
            personas.map(persona => {
              const active = persona.id === activePersonaId
              return (
                <div key={persona.id} className={styles.row} role="listitem">
                  <Button
                    variant="ghost"
                    size="sm"
                    className={styles.item}
                    aria-current={active ? 'true' : undefined}
                    data-persona-id={persona.id}
                    title={persona.role ? `${persona.name} — ${persona.role}` : persona.name}
                    onClick={() => {
                      if (active) {
                        selectPersona('')
                        onSelectPersona?.(null)
                      } else {
                        selectPersona(persona.id)
                        onSelectPersona?.(persona)
                      }
                    }}
                  >
                    <span className={styles.iconWrap} aria-hidden="true">
                      <AgentIcon persona={persona} />
                    </span>
                    <span className={styles.label}>{persona.name}</span>
                    {persona.source === 'workspace' && (
                      <span className={styles.sourceTag}>.oxe</span>
                    )}
                  </Button>
                  {persona.personalAgent && (
                    <IconButton
                      size="sm"
                      className={styles.editBtn}
                      label={t('personas.editNamed', { name: persona.name })}
                      title={t('personas.editNamed', { name: persona.name })}
                      icon={<Pencil size={12} aria-hidden="true" />}
                      onClick={() => openPersonaEditor(persona.personalAgent!.id)}
                    />
                  )}
                </div>
              )
            })
          )}
        </div>
      )}

      <PersonaEditorDialog
        open={editorOpen}
        editingAgent={editingAgent}
        onClose={closePersonaEditor}
      />
    </section>
  )
}
