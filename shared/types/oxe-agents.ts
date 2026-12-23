/**
 * Shared types for OXESpace Personal Agents (OxeAgents) and their living
 * Sergipe / Nordeste geometric mascot identities.
 */

export const SERGIPE_MASCOT_SHAPES = [
  'mandacaru',
  'chapeu',
  'caranguejo',
  'mangaba',
  'caju',
  'triangulo',
  'renda',
  'velho-chico',
  'pirambu'
] as const

export type SergipeMascotShape = (typeof SERGIPE_MASCOT_SHAPES)[number]

export const MASCOT_EYE_STYLES = ['curious', 'calm', 'focused', 'cheerful'] as const

export type MascotEyeStyle = (typeof MASCOT_EYE_STYLES)[number]

export const MASCOT_STATES = ['idle', 'thinking', 'working', 'needs-you', 'done'] as const

export type MascotState = (typeof MASCOT_STATES)[number]

export const OXE_AGENT_WORKSPACE_SCOPES = ['active', 'fixed', 'personal'] as const

export type OxeAgentWorkspaceScope = (typeof OXE_AGENT_WORKSPACE_SCOPES)[number]

export function resolveAgentWorkspaceScope(
  scope?: OxeAgentWorkspaceScope | string | null,
  defaultWorkspaceId?: string | null
): OxeAgentWorkspaceScope {
  if (scope === 'active' || scope === 'fixed' || scope === 'personal') return scope
  return defaultWorkspaceId?.trim() ? 'fixed' : 'personal'
}

export interface AgentFaceConfig {
  shape: SergipeMascotShape
  /** Vibrant hex color applied to the geometric silhouette (e.g. `#14B88A`). */
  color: string
  eyeStyle: MascotEyeStyle
}

export interface OxeAgentMemoryState {
  /** Rolling summary of recurring context and preferences learned for this agent. */
  summary: string
  /** Concrete pinned facts remembered across runs. */
  facts: string[]
  /** ISO timestamp of the latest memory refresh, or null if not yet populated. */
  updatedAt: string | null
  /** Optional count of stored memory entries. */
  entryCount?: number
}

export interface OxeAgentSkillSummary {
  id: string
  name: string
  description?: string
  enabled: boolean
  source?: 'builtin' | 'project' | 'user' | 'custom'
}

export interface OxePersonalAgent {
  id: string
  name: string
  /** Short daily role or purpose (e.g. "Daily triage & inbox helper"). */
  role: string
  /** Custom instructions governing tone, boundaries, and routines. */
  instructions: string
  /** Customizable Sergipe geometric mascot face. */
  face: AgentFaceConfig
  /** Optional preferred agent provider identifier. */
  provider?: string
  /** Optional preferred model identifier. */
  model?: string
  /** Canonical home directory on disk (~/.oxespace/agents/<slug>). */
  homePath?: string
  /** Execution workspace scope: follow active OxeChat project, pinned workspace, or personal home. */
  workspaceScope?: OxeAgentWorkspaceScope
  /** Optional bound workspace IDs. */
  workspaceIds?: string[]
  /** Skills attached to this personal agent. */
  skills: OxeAgentSkillSummary[]
  /** Persistent memory state carried across conversations. */
  memory: OxeAgentMemoryState
  /** Live runtime expression state for badges and mascot eyes. */
  state?: MascotState
  pinned?: boolean
  archived?: boolean
  createdAt: string
  updatedAt: string
  lastUsedAt?: string | null
}

export interface OxeAgentCreateInput {
  name: string
  role?: string
  instructions?: string
  face?: Partial<AgentFaceConfig>
  provider?: string
  model?: string
  workspaceScope?: OxeAgentWorkspaceScope
  workspaceIds?: string[]
  skills?: OxeAgentSkillSummary[]
  pinned?: boolean
}

export interface OxeAgentUpdateInput {
  name?: string
  role?: string
  instructions?: string
  face?: Partial<AgentFaceConfig>
  provider?: string | null
  model?: string | null
  workspaceScope?: OxeAgentWorkspaceScope
  workspaceIds?: string[]
  skills?: OxeAgentSkillSummary[]
  memory?: Partial<OxeAgentMemoryState>
  pinned?: boolean
  archived?: boolean
}

export interface OxeAgentOpenRequest {
  slug: string
  initialPrompt?: string
  autoSend?: boolean
  openSettings?: boolean
}

export function isSergipeMascotShape(value: unknown): value is SergipeMascotShape {
  return typeof value === 'string' && (SERGIPE_MASCOT_SHAPES as readonly string[]).includes(value)
}

export function isMascotEyeStyle(value: unknown): value is MascotEyeStyle {
  return typeof value === 'string' && (MASCOT_EYE_STYLES as readonly string[]).includes(value)
}
