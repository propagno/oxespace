import { create } from 'zustand'
import type { TFunction } from 'i18next'
import type { CustomAgentDefinition } from '../../shared/types/custom-agents'
import type { AgentFaceConfig } from '../../shared/types/oxe-agents'
import type { ThreadProvider } from '../../shared/types/thread'
import type { OxePersonalAgentView } from './oxe-agents.store'

export interface ResolvedPersona {
  id: string
  name: string
  role: string
  brief: string
  skills: string[]
  source: 'personal' | 'workspace'
  customAgentId?: string
  provider?: ThreadProvider
  model?: string
  face?: AgentFaceConfig
  personalAgent?: OxePersonalAgentView
}

/** Resolves personal (~/.oxespace/agents/) and workspace (.oxe) agents without synthetic presets. */
export function resolvePersonas(
  personalAgents: readonly OxePersonalAgentView[],
  customAgents: readonly CustomAgentDefinition[],
  t: TFunction<'thread'>
): ResolvedPersona[] {
  const personal: ResolvedPersona[] = personalAgents
    .filter(agent => !agent.archived)
    .map(agent => ({
      id: `personal:${agent.id}`,
      name: agent.name,
      role: agent.role || t('personas.sourcePersonal'),
      brief: agent.brief || agent.instructions || '',
      skills: agent.skills.filter(skill => skill.enabled).map(skill => skill.name),
      source: 'personal' as const,
      customAgentId: `personal:${agent.slug}`,
      provider: agent.provider === 'codex' || agent.provider === 'antigravity' ? agent.provider : agent.provider === 'claude' ? 'claude' : undefined,
      model: agent.model,
      face: agent.face,
      personalAgent: agent
    }))

  const personalKeys = new Set<string>()
  for (const agent of personalAgents) {
    if (agent.archived) continue
    personalKeys.add(agent.id.toLowerCase())
    personalKeys.add(`personal:${agent.id.toLowerCase()}`)
    if (agent.slug) {
      personalKeys.add(agent.slug.toLowerCase())
      personalKeys.add(`personal:${agent.slug.toLowerCase()}`)
    }
  }

  const workspace: ResolvedPersona[] = customAgents
    .filter(agent => {
      const normalizedId = agent.id.toLowerCase()
      return !normalizedId.startsWith('personal:') && !personalKeys.has(normalizedId)
    })
    .map(agent => ({
      id: `workspace:${agent.id}`,
      name: agent.name,
      role: agent.description || t('personas.sourceWorkspace'),
      brief: agent.instructions || '',
      skills: agent.handoffs.map(handoff => handoff.label),
      source: 'workspace' as const,
      customAgentId: agent.id,
      model: agent.model
    }))

  return [...personal, ...workspace]
}

interface PersonaStoreState {
  activePersonaId: string
  personasExpanded: boolean
  editorOpen: boolean
  editingPersonalAgentId: string | null
  selectPersona: (id: string) => void
  setPersonasExpanded: (expanded: boolean) => void
  togglePersonasExpanded: () => void
  openPersonaEditor: (personalAgentId?: string | null) => void
  closePersonaEditor: () => void
}

export const usePersonaStore = create<PersonaStoreState>((set) => ({
  activePersonaId: '',
  personasExpanded: true,
  editorOpen: false,
  editingPersonalAgentId: null,
  selectPersona: id => set({ activePersonaId: id }),
  setPersonasExpanded: expanded => set({ personasExpanded: expanded }),
  togglePersonasExpanded: () => set(state => ({ personasExpanded: !state.personasExpanded })),
  openPersonaEditor: (personalAgentId = null) => set({ editorOpen: true, editingPersonalAgentId: personalAgentId }),
  closePersonaEditor: () => set({ editorOpen: false, editingPersonalAgentId: null })
}))
