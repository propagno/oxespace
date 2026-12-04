import { create } from 'zustand'
import type { TFunction } from 'i18next'
import type { CustomAgentDefinition } from '../../shared/types/custom-agents'
import type { AgentFaceConfig } from '../../shared/types/oxe-agents'
import type { ThreadProvider } from '../../shared/types/thread'
import type { OxePersonalAgentView } from './oxe-agents.store'

export type BuiltinPersonaId = 'general' | 'product-architect' | 'pr-reviewer' | 'researcher'

export interface ResolvedPersona {
  id: string
  name: string
  role: string
  brief: string
  skills: string[]
  source: 'builtin' | 'personal' | 'workspace'
  builtinId?: BuiltinPersonaId
  customAgentId?: string
  provider?: ThreadProvider
  model?: string
  face?: AgentFaceConfig
  personalAgent?: OxePersonalAgentView
}

export const BUILTIN_PERSONA_IDS: readonly BuiltinPersonaId[] = [
  'general',
  'product-architect',
  'pr-reviewer',
  'researcher'
]

export function isBuiltinPersonaId(id: string): id is BuiltinPersonaId {
  return (BUILTIN_PERSONA_IDS as readonly string[]).includes(id)
}

export function resolvePersonas(
  personalAgents: readonly OxePersonalAgentView[],
  customAgents: readonly CustomAgentDefinition[],
  t: TFunction<'thread'>
): ResolvedPersona[] {
  const builtins: ResolvedPersona[] = [
    {
      id: 'general',
      builtinId: 'general',
      name: t('personas.presets.general.name'),
      role: t('personas.presets.general.role'),
      brief: t('personas.presets.general.brief'),
      skills: [],
      source: 'builtin'
    },
    {
      id: 'product-architect',
      builtinId: 'product-architect',
      name: t('personas.presets.productArchitect.name'),
      role: t('personas.presets.productArchitect.role'),
      brief: t('personas.presets.productArchitect.brief'),
      skills: [
        t('personas.skills.specDesign'),
        t('personas.skills.tradeoffs'),
        t('personas.skills.architecture')
      ],
      source: 'builtin'
    },
    {
      id: 'pr-reviewer',
      builtinId: 'pr-reviewer',
      name: t('personas.presets.prReviewer.name'),
      role: t('personas.presets.prReviewer.role'),
      brief: t('personas.presets.prReviewer.brief'),
      skills: [
        t('personas.skills.diffAudit'),
        t('personas.skills.securityCheck'),
        t('personas.skills.testCoverage')
      ],
      source: 'builtin'
    },
    {
      id: 'researcher',
      builtinId: 'researcher',
      name: t('personas.presets.researcher.name'),
      role: t('personas.presets.researcher.role'),
      brief: t('personas.presets.researcher.brief'),
      skills: [
        t('personas.skills.codebaseMap'),
        t('personas.skills.evidenceTrace')
      ],
      source: 'builtin'
    }
  ]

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

  return [...builtins, ...personal, ...workspace]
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
  activePersonaId: 'general',
  personasExpanded: true,
  editorOpen: false,
  editingPersonalAgentId: null,
  selectPersona: id => set({ activePersonaId: id || 'general' }),
  setPersonasExpanded: expanded => set({ personasExpanded: expanded }),
  togglePersonasExpanded: () => set(state => ({ personasExpanded: !state.personasExpanded })),
  openPersonaEditor: (personalAgentId = null) => set({ editorOpen: true, editingPersonalAgentId: personalAgentId }),
  closePersonaEditor: () => set({ editorOpen: false, editingPersonalAgentId: null })
}))
