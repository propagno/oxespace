import { create } from 'zustand'
import type { CustomAgentMode } from '../../shared/types/custom-agents'
import {
  resolveAgentWorkspaceScope,
  type AgentFaceConfig,
  type OxeAgentCreateInput,
  type OxeAgentMemoryState,
  type OxeAgentOpenRequest,
  type OxeAgentSkillSummary,
  type OxeAgentUpdateInput,
  type OxeAgentWorkspaceScope,
  type OxePersonalAgent
} from '../../shared/types/oxe-agents'
import { DEFAULT_AGENT_FACE, resolveAgentFace } from '../components/OxeAgents/mascots'

export const DEFAULT_OXE_AGENT_MEMORY_MAX_TOKENS = 4000

export interface OxeAgentMemoryDetails extends OxeAgentMemoryState {
  notes: string[]
  aboutYou: string
  rawNotes: string
  estimatedTokens: number
  maxTokens: number
}

export interface OxeAgentSkillDetail extends OxeAgentSkillSummary {
  slug: string
  description: string
  body: string
  relativePath?: string
}

export interface OxePersonalAgentView extends OxePersonalAgent {
  slug: string
  brief: string
  accountId?: string
  mode?: CustomAgentMode
  workspaceScope: OxeAgentWorkspaceScope
  defaultWorkspaceId?: string
  memoryCount: number
  skillsCount: number
  skills: OxeAgentSkillDetail[]
  memory: OxeAgentMemoryDetails
}

export interface OxeAgentStoreCreateInput extends OxeAgentCreateInput {
  slug?: string
  brief?: string
  accountId?: string
  mode?: CustomAgentMode
  workspaceScope?: OxeAgentWorkspaceScope
  defaultWorkspaceId?: string
  aboutYou?: string
  notes?: string[]
}

type RevisionGuard = { expectedRevision?: { agentId: string; updatedAt: string } }

export interface OxeAgentStoreUpdateInput extends OxeAgentUpdateInput, RevisionGuard {
  brief?: string
  accountId?: string | null
  mode?: CustomAgentMode
  workspaceScope?: OxeAgentWorkspaceScope
  defaultWorkspaceId?: string | null
  lastUsedAt?: string | null
}

export interface OxeAgentMemorySaveInput {
  rawNotes?: string
  aboutYou?: string
}

export interface OxeAgentSkillSaveInput extends RevisionGuard {
  slug?: string
  name: string
  description: string
  body: string
  enabled?: boolean
}

export interface OxeAgentsBridgeApi {
  list(): Promise<Array<Partial<OxePersonalAgentView> & Pick<OxePersonalAgent, 'id' | 'name'>>>
  get?(idOrSlug: string): Promise<(Partial<OxePersonalAgentView> & Pick<OxePersonalAgent, 'id' | 'name'>) | null>
  create(input: OxeAgentStoreCreateInput): Promise<Partial<OxePersonalAgentView> & Pick<OxePersonalAgent, 'id' | 'name'>>
  update(idOrSlug: string, patch: OxeAgentStoreUpdateInput): Promise<Partial<OxePersonalAgentView> & Pick<OxePersonalAgent, 'id' | 'name'>>
  delete?(idOrSlug: string): Promise<boolean>
  remove?(idOrSlug: string): Promise<boolean>
  getMemory?(idOrSlug: string): Promise<Partial<OxeAgentMemoryDetails>>
  loadMemory?(idOrSlug: string): Promise<Partial<OxeAgentMemoryDetails>>
  addMemoryNote?(idOrSlug: string, note: string): Promise<Partial<OxeAgentMemoryDetails>>
  removeMemoryNote?(idOrSlug: string, index: number): Promise<Partial<OxeAgentMemoryDetails>>
  saveMemory?(idOrSlug: string, data: OxeAgentMemorySaveInput): Promise<Partial<OxeAgentMemoryDetails>>
  listSkills?(idOrSlug: string): Promise<OxeAgentSkillDetail[]>
  saveSkill?(idOrSlug: string, skill: OxeAgentSkillSaveInput): Promise<OxeAgentSkillDetail>
  deleteSkill?(idOrSlug: string, skillSlug: string): Promise<boolean>
  onOpenAgent?(listener: (request: OxeAgentOpenRequest) => void): () => void
}

// Older main processes reject the field during input validation, before any write.
// Only that exact rejection can take the compatibility path. Never retry conflicts.
export async function writeAgentDraft<T extends RevisionGuard, R>(
  bridge: Pick<OxeAgentsBridgeApi, 'list'>, id: string, input: T, write: (payload: T) => Promise<R>
): Promise<R> {
  try {
    return await write(input)
  } catch (error) {
    const revision = input.expectedRevision
    if (!revision || revision.agentId !== id || !(error instanceof Error) ||
      !/(?:^|: )Unknown (?:update agent|save skill) input field: expectedRevision$/.test(error.message)) throw error
    const current = (await bridge.list()).find(agent => agent.id === id)
    if (!current?.updatedAt || current.updatedAt !== revision.updatedAt) throw error
    const legacy = { ...input }
    delete legacy.expectedRevision
    return write(legacy)
  }
}

function getOxeAgentsBridge(): OxeAgentsBridgeApi | null {
  if (typeof window === 'undefined') return null
  return (window as unknown as { oxe?: { oxeAgents?: OxeAgentsBridgeApi } }).oxe?.oxeAgents ?? null
}

function slugFallback(name: string, id: string): string {
  const normalized = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return normalized || id.toLowerCase().replace(/[^a-z0-9-]+/g, '-') || 'agent'
}

export function normalizeMemory(raw?: Partial<OxeAgentMemoryDetails> | Partial<OxeAgentMemoryState> | null): OxeAgentMemoryDetails {
  const details = raw as Partial<OxeAgentMemoryDetails> | null | undefined
  const notes = Array.isArray(details?.notes)
    ? details.notes.filter((entry): entry is string => typeof entry === 'string')
    : Array.isArray(details?.facts)
      ? details.facts.filter((entry): entry is string => typeof entry === 'string')
      : []
  const aboutYou = typeof details?.aboutYou === 'string'
    ? details.aboutYou
    : typeof details?.summary === 'string'
      ? details.summary
      : ''
  const rawNotes = typeof details?.rawNotes === 'string'
    ? details.rawNotes
    : notes.length > 0
      ? notes.map(note => `- ${note}`).join('\n')
      : ''
  const maxTokens = typeof details?.maxTokens === 'number' && details.maxTokens > 0
    ? details.maxTokens
    : DEFAULT_OXE_AGENT_MEMORY_MAX_TOKENS
  const estimatedTokens = typeof details?.estimatedTokens === 'number' && details.estimatedTokens >= 0
    ? details.estimatedTokens
    : Math.ceil((rawNotes.length + aboutYou.length) / 4)

  return {
    summary: aboutYou,
    facts: notes,
    notes,
    aboutYou,
    rawNotes,
    updatedAt: details?.updatedAt ?? null,
    entryCount: typeof details?.entryCount === 'number' ? details.entryCount : notes.length,
    estimatedTokens,
    maxTokens
  }
}

export function normalizeSkill(raw: Partial<OxeAgentSkillDetail> & Pick<OxeAgentSkillSummary, 'name'>): OxeAgentSkillDetail {
  const slug = raw.slug?.trim() || raw.id?.trim() || slugFallback(raw.name, 'skill')
  return {
    id: raw.id?.trim() || slug,
    slug,
    name: raw.name,
    description: raw.description ?? '',
    body: raw.body ?? '',
    enabled: raw.enabled ?? true,
    source: raw.source ?? 'custom',
    ...(raw.relativePath ? { relativePath: raw.relativePath } : {})
  }
}

export function normalizeAgent(
  raw: Partial<OxePersonalAgentView> & Pick<OxePersonalAgent, 'id' | 'name'>
): OxePersonalAgentView {
  const slug = raw.slug?.trim() || slugFallback(raw.name, raw.id)
  const brief = typeof raw.brief === 'string' ? raw.brief : typeof raw.instructions === 'string' ? raw.instructions : ''
  const face: AgentFaceConfig = resolveAgentFace(raw.face ?? DEFAULT_AGENT_FACE)
  const memory = normalizeMemory(raw.memory)
  const skills = Array.isArray(raw.skills)
    ? raw.skills.map(skill => normalizeSkill(skill))
    : []
  const now = new Date().toISOString()

  return {
    id: raw.id,
    slug,
    name: raw.name,
    role: raw.role ?? '',
    brief,
    instructions: brief,
    face,
    ...(raw.provider ? { provider: raw.provider } : {}),
    ...(raw.accountId ? { accountId: raw.accountId } : {}),
    ...(raw.model ? { model: raw.model } : {}),
    ...(typeof raw.homePath === 'string' && raw.homePath ? { homePath: raw.homePath } : {}),
    mode: raw.mode ?? 'agent',
    workspaceScope: resolveAgentWorkspaceScope(raw.workspaceScope, raw.defaultWorkspaceId),
    ...(raw.defaultWorkspaceId ? { defaultWorkspaceId: raw.defaultWorkspaceId } : {}),
    ...(raw.workspaceIds ? { workspaceIds: raw.workspaceIds } : {}),
    skills,
    memory,
    memoryCount: typeof raw.memoryCount === 'number' ? raw.memoryCount : memory.notes.length,
    skillsCount: typeof raw.skillsCount === 'number' ? raw.skillsCount : skills.length,
    state: raw.state ?? 'idle',
    pinned: raw.pinned ?? false,
    archived: raw.archived ?? false,
    createdAt: raw.createdAt ?? now,
    updatedAt: raw.updatedAt ?? now,
    lastUsedAt: raw.lastUsedAt ?? null
  }
}

function syncAgentMemory(
  agents: OxePersonalAgentView[],
  id: string,
  memory: OxeAgentMemoryDetails
): OxePersonalAgentView[] {
  return agents.map(agent =>
    agent.id === id
      ? { ...agent, memory, memoryCount: memory.notes.length }
      : agent
  )
}

function syncAgentSkills(
  agents: OxePersonalAgentView[],
  id: string,
  skills: OxeAgentSkillDetail[]
): OxePersonalAgentView[] {
  return agents.map(agent =>
    agent.id === id
      ? { ...agent, skills, skillsCount: skills.length }
      : agent
  )
}

export interface OxeAgentsStoreState {
  catalogRevision: number
  listFailed: boolean
  agents: OxePersonalAgentView[]
  loading: boolean
  loaded: boolean
  error: string | null
  selectedId: string | null
  composerAgentId: string
  memoryByAgent: Record<string, OxeAgentMemoryDetails>
  skillsByAgent: Record<string, OxeAgentSkillDetail[]>
  pendingLaunch: OxeAgentOpenRequest | null
  setPendingLaunch: (req: OxeAgentOpenRequest | null) => void
  consumePendingLaunch: () => OxeAgentOpenRequest | null
  setComposerAgentId: (id: string | null) => void
  load: () => Promise<void>
  select: (id: string | null) => void
  create: (input: OxeAgentStoreCreateInput) => Promise<OxePersonalAgentView | null>
  update: (id: string, patch: OxeAgentStoreUpdateInput) => Promise<OxePersonalAgentView | null>
  remove: (id: string) => Promise<boolean>
  loadMemory: (id: string) => Promise<OxeAgentMemoryDetails | null>
  addMemoryNote: (id: string, note: string) => Promise<OxeAgentMemoryDetails | null>
  removeMemoryNote: (id: string, index: number) => Promise<OxeAgentMemoryDetails | null>
  saveMemory: (id: string, data: OxeAgentMemorySaveInput) => Promise<OxeAgentMemoryDetails | null>
  loadSkills: (id: string) => Promise<OxeAgentSkillDetail[]>
  saveSkill: (id: string, skill: OxeAgentSkillSaveInput) => Promise<OxeAgentSkillDetail | null>
  deleteSkill: (id: string, slug: string) => Promise<boolean>
  reset: () => void
}

const INITIAL_STATE = {
  catalogRevision: 0,
  agents: [] as OxePersonalAgentView[],
  loading: false,
  listFailed: false,
  loaded: false,
  error: null as string | null,
  selectedId: null as string | null,
  composerAgentId: '',
  memoryByAgent: {} as Record<string, OxeAgentMemoryDetails>,
  skillsByAgent: {} as Record<string, OxeAgentSkillDetail[]>,
  pendingLaunch: null as OxeAgentOpenRequest | null
}

export const useOxeAgentsStore = create<OxeAgentsStoreState>((set, get) => ({
  ...INITIAL_STATE,

  reset: () => set({ ...INITIAL_STATE }),

  select: id => set({ selectedId: id }),

  setComposerAgentId: id => set({ composerAgentId: id ?? '' }),

  setPendingLaunch: req => set({ pendingLaunch: req }),

  consumePendingLaunch: () => {
    const current = get().pendingLaunch
    if (!current) return null
    set({ pendingLaunch: null })
    return current
  },

  load: async () => {
    const bridge = getOxeAgentsBridge()
    if (!bridge?.list) {
      set({ loading: false, loaded: true, listFailed: true, error: null })
      return
    }
    set({ loading: true, listFailed: false, error: null })
    try {
      const rawList = await bridge.list()
      const agents = Array.isArray(rawList)
        ? rawList.filter(item => !item.archived).map(item => normalizeAgent(item))
        : []
      const memoryByAgent: Record<string, OxeAgentMemoryDetails> = { ...get().memoryByAgent }
      const skillsByAgent: Record<string, OxeAgentSkillDetail[]> = { ...get().skillsByAgent }
      for (const agent of agents) {
        memoryByAgent[agent.id] = agent.memory
        skillsByAgent[agent.id] = agent.skills
      }
      const currentSelected = get().selectedId
      const nextSelected = agents.some(agent => agent.id === currentSelected)
        ? currentSelected
        : (agents[0]?.id ?? null)
      set({
        agents,
        memoryByAgent,
        skillsByAgent,
        selectedId: nextSelected,
        loading: false,
        loaded: true,
        error: null
      })
    } catch (err) {
      set({
        loading: false,
        loaded: true,
        listFailed: true,
        error: err instanceof Error ? err.message : 'Falha ao carregar agentes'
      })
    }
  },

  create: async input => {
    const bridge = getOxeAgentsBridge()
    if (!bridge?.create) return null
    set({ error: null })
    try {
      const created = normalizeAgent(await bridge.create(input))
      set(state => ({
        catalogRevision: state.catalogRevision + 1,
        agents: [created, ...state.agents.filter(agent => agent.id !== created.id)],
        selectedId: created.id,
        memoryByAgent: { ...state.memoryByAgent, [created.id]: created.memory },
        skillsByAgent: { ...state.skillsByAgent, [created.id]: created.skills },
        loaded: true
      }))
      return created
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Falha ao criar agente' })
      return null
    }
  },

  update: async (id, patch) => {
    const bridge = getOxeAgentsBridge()
    if (!bridge?.update) return null
    set({ error: null })
    try {
      const updated = normalizeAgent(await writeAgentDraft(bridge, id, patch, input => bridge.update(id, input)))
      set(state => ({
        catalogRevision: state.catalogRevision + 1,
        agents: state.agents.map(agent => (agent.id === id ? updated : agent)),
        memoryByAgent: { ...state.memoryByAgent, [updated.id]: updated.memory },
        skillsByAgent: { ...state.skillsByAgent, [updated.id]: updated.skills }
      }))
      return updated
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Falha ao salvar agente' })
      return null
    }
  },

  remove: async id => {
    const bridge = getOxeAgentsBridge()
    const removeFn = bridge?.delete ?? bridge?.remove
    if (!removeFn) return false
    set({ error: null })
    try {
      const removed = await removeFn.call(bridge, id)
      if (!removed) return false
      set(state => {
        const remaining = state.agents.filter(agent => agent.id !== id)
        const { [id]: _m, ...nextMemory } = state.memoryByAgent
        const { [id]: _s, ...nextSkills } = state.skillsByAgent
        return {
          catalogRevision: state.catalogRevision + 1,
          agents: remaining,
          memoryByAgent: nextMemory,
          skillsByAgent: nextSkills,
          selectedId: state.selectedId === id ? (remaining[0]?.id ?? null) : state.selectedId
        }
      })
      return true
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Falha ao excluir agente' })
      return false
    }
  },

  loadMemory: async id => {
    const bridge = getOxeAgentsBridge()
    const readFn = bridge?.getMemory ?? bridge?.loadMemory
    if (!readFn) return get().memoryByAgent[id] ?? null
    try {
      const memory = normalizeMemory(await readFn.call(bridge, id))
      set(state => ({
        memoryByAgent: { ...state.memoryByAgent, [id]: memory },
        agents: syncAgentMemory(state.agents, id, memory)
      }))
      return memory
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Falha ao carregar memória' })
      return null
    }
  },

  addMemoryNote: async (id, note) => {
    const trimmed = note.trim()
    if (!trimmed) return null
    const bridge = getOxeAgentsBridge()
    if (!bridge?.addMemoryNote) return null
    set({ error: null })
    try {
      const memory = normalizeMemory(await bridge.addMemoryNote(id, trimmed))
      set(state => ({
        catalogRevision: state.catalogRevision + 1,
        memoryByAgent: { ...state.memoryByAgent, [id]: memory },
        agents: syncAgentMemory(state.agents, id, memory)
      }))
      return memory
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Falha ao adicionar nota' })
      return null
    }
  },

  removeMemoryNote: async (id, index) => {
    const bridge = getOxeAgentsBridge()
    if (!bridge?.removeMemoryNote) return null
    set({ error: null })
    try {
      const memory = normalizeMemory(await bridge.removeMemoryNote(id, index))
      set(state => ({
        catalogRevision: state.catalogRevision + 1,
        memoryByAgent: { ...state.memoryByAgent, [id]: memory },
        agents: syncAgentMemory(state.agents, id, memory)
      }))
      return memory
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Falha ao remover nota' })
      return null
    }
  },

  saveMemory: async (id, data) => {
    const bridge = getOxeAgentsBridge()
    if (!bridge?.saveMemory) return null
    set({ error: null })
    try {
      const memory = normalizeMemory(await bridge.saveMemory(id, data))
      set(state => ({
        catalogRevision: state.catalogRevision + 1,
        memoryByAgent: { ...state.memoryByAgent, [id]: memory },
        agents: syncAgentMemory(state.agents, id, memory)
      }))
      return memory
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Falha ao salvar memória' })
      return null
    }
  },

  loadSkills: async id => {
    const bridge = getOxeAgentsBridge()
    if (!bridge?.listSkills) return get().skillsByAgent[id] ?? []
    try {
      const rawSkills = await bridge.listSkills(id)
      const skills = Array.isArray(rawSkills) ? rawSkills.map(skill => normalizeSkill(skill)) : []
      set(state => ({
        skillsByAgent: { ...state.skillsByAgent, [id]: skills },
        agents: syncAgentSkills(state.agents, id, skills)
      }))
      return skills
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Falha ao carregar skills' })
      return []
    }
  },

  saveSkill: async (id, skill) => {
    const bridge = getOxeAgentsBridge()
    if (!bridge?.saveSkill) return null
    set({ error: null })
    try {
      const saved = normalizeSkill(await writeAgentDraft(bridge, id, skill, input => bridge.saveSkill!(id, input)))
      set(state => {
        const current = state.skillsByAgent[id] ?? []
        const exists = current.some(item => item.slug === saved.slug)
        const nextSkills = exists
          ? current.map(item => (item.slug === saved.slug ? saved : item))
          : [...current, saved].sort((a, b) => a.slug.localeCompare(b.slug))
        return {
          catalogRevision: state.catalogRevision + 1,
          skillsByAgent: { ...state.skillsByAgent, [id]: nextSkills },
          agents: syncAgentSkills(state.agents, id, nextSkills)
        }
      })
      return saved
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Falha ao salvar skill' })
      return null
    }
  },

  deleteSkill: async (id, slug) => {
    const bridge = getOxeAgentsBridge()
    if (!bridge?.deleteSkill) return false
    set({ error: null })
    try {
      const deleted = await bridge.deleteSkill(id, slug)
      if (!deleted) return false
      set(state => {
        const nextSkills = (state.skillsByAgent[id] ?? []).filter(item => item.slug !== slug)
        return {
          catalogRevision: state.catalogRevision + 1,
          skillsByAgent: { ...state.skillsByAgent, [id]: nextSkills },
          agents: syncAgentSkills(state.agents, id, nextSkills)
        }
      })
      return true
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Falha ao remover skill' })
      return false
    }
  }
}))
