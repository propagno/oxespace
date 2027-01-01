import { ipcMain } from 'electron'
import { catalogReader } from '../services/conversation/oxe-agents-reader'
import type { CustomAgentMode } from '../../../shared/types/custom-agents'
import {
  isMascotEyeStyle,
  isSergipeMascotShape,
  type AgentFaceConfig,
  type OxeAgentMemoryState,
  type OxeAgentSkillSummary
} from '../../../shared/types/oxe-agents'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import {
  isValidOxeAgentSlug,
  MAX_OXE_AGENT_FILE_BYTES,
  MAX_OXE_AGENT_MEMORY_NOTE_CHARS,
  MAX_OXE_AGENT_MEMORY_NOTES,
  MAX_OXE_AGENT_SKILLS,
  OxeAgentsService,
  type OxeAgentMemorySaveInput,
  type OxeAgentServiceCreateInput,
  type OxeAgentServiceUpdateInput,
  type OxeAgentSkillSaveInput
} from '../services/conversation/oxe-agents.service'

const HEX_COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i
const ALLOWED_PROVIDERS = new Set(['claude', 'codex', 'antigravity'])
const ALLOWED_MODES = new Set<CustomAgentMode>(['agent', 'plan', 'ask'])
const CREATE_KEYS = new Set([
  'name', 'slug', 'role', 'instructions', 'brief', 'face', 'provider', 'accountId',
  'model', 'mode', 'workspaceScope', 'defaultWorkspaceId', 'workspaceIds', 'skills', 'pinned', 'aboutYou', 'notes'
])
const UPDATE_KEYS = new Set([
  'name', 'role', 'instructions', 'brief', 'face', 'provider', 'accountId',
  'model', 'mode', 'workspaceScope', 'defaultWorkspaceId', 'workspaceIds', 'skills', 'memory', 'pinned', 'archived', 'lastUsedAt', 'expectedRevision'
])
const FACE_KEYS = new Set(['shape', 'color', 'eyeStyle'])
const MEMORY_PATCH_KEYS = new Set(['summary', 'facts', 'updatedAt', 'entryCount'])
const MEMORY_SAVE_KEYS = new Set(['rawNotes', 'aboutYou'])
const SKILL_SAVE_KEYS = new Set(['slug', 'name', 'description', 'body', 'enabled', 'expectedRevision'])
const REVISION_KEYS = new Set(['agentId', 'updatedAt'])
const SKILL_SUMMARY_KEYS = new Set(['id', 'name', 'description', 'enabled', 'source'])

function assertPlainObject(value: unknown, allowedKeys: ReadonlySet<string>, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label}`)
  }
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) throw new Error(`Unknown ${label} field: ${key}`)
  }
  return record
}

function assertBoundedString(value: unknown, maxLen: number, label: string, allowNewlines = true): string {
  if (typeof value !== 'string' || value.includes('\0')) throw new Error(`Invalid ${label}`)
  if (!allowNewlines && /[\r\n]/.test(value)) throw new Error(`Invalid ${label}`)
  if (Buffer.byteLength(value, 'utf8') > maxLen) throw new Error(`${label} exceeds maximum size`)
  return value
}

function requireAgentIdOrSlug(value: unknown): string {
  const text = assertBoundedString(value, 128, 'agent identifier', false).trim()
  if (!text) throw new Error('Invalid agent identifier')
  return text
}

function parseOptionalString(value: unknown, maxLen: number, label: string, allowNewlines = true): string | undefined {
  if (value === undefined) return undefined
  return assertBoundedString(value, maxLen, label, allowNewlines)
}

function parseNullableString(value: unknown, maxLen: number, label: string, allowNewlines = true): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  return assertBoundedString(value, maxLen, label, allowNewlines)
}

function parseProvider(value: unknown, allowNull = false): string | null | undefined {
  if (value === undefined) return undefined
  if (allowNull && value === null) return null
  const text = assertBoundedString(value, 64, 'provider', false).trim()
  if (!text) return allowNull ? null : undefined
  if (!ALLOWED_PROVIDERS.has(text)) throw new Error(`Unsupported provider: ${text}`)
  return text
}

function parseMode(value: unknown): CustomAgentMode | undefined {
  if (value === undefined) return undefined
  const text = assertBoundedString(value, 32, 'mode', false).trim().toLowerCase() as CustomAgentMode
  if (!ALLOWED_MODES.has(text)) throw new Error(`Invalid agent mode: ${text}`)
  return text
}

function parseFace(value: unknown): Partial<AgentFaceConfig> | undefined {
  if (value === undefined) return undefined
  const record = assertPlainObject(value, FACE_KEYS, 'agent face')
  const out: Partial<AgentFaceConfig> = {}
  if (record.shape !== undefined) {
    if (!isSergipeMascotShape(record.shape)) throw new Error('Invalid mascot shape')
    out.shape = record.shape
  }
  if (record.color !== undefined) {
    const color = assertBoundedString(record.color, 16, 'mascot color', false).trim()
    if (!HEX_COLOR_PATTERN.test(color)) throw new Error('Invalid mascot color')
    out.color = color
  }
  if (record.eyeStyle !== undefined) {
    if (!isMascotEyeStyle(record.eyeStyle)) throw new Error('Invalid mascot eye style')
    out.eyeStyle = record.eyeStyle
  }
  return out
}

function parseStringArray(value: unknown, maxItems: number, maxItemLen: number, label: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > maxItems) throw new Error(`Invalid ${label}`)
  return value.map(item => assertBoundedString(item, maxItemLen, label))
}

function parseSkillSummaries(value: unknown): OxeAgentSkillSummary[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > MAX_OXE_AGENT_SKILLS) throw new Error('Invalid skills list')
  return value.map(item => {
    const record = assertPlainObject(item, SKILL_SUMMARY_KEYS, 'skill summary')
    const id = assertBoundedString(record.id, 80, 'skill id', false).trim()
    const name = assertBoundedString(record.name, 160, 'skill name', false).trim()
    if (!id || !name) throw new Error('Invalid skill summary')
    const description = record.description === undefined ? undefined : assertBoundedString(record.description, 600, 'skill description')
    if (record.enabled !== undefined && typeof record.enabled !== 'boolean') throw new Error('Invalid skill enabled flag')
    const source = record.source === undefined ? undefined : assertBoundedString(record.source, 32, 'skill source', false)
    if (source !== undefined && !['builtin', 'project', 'user', 'custom'].includes(source)) {
      throw new Error('Invalid skill source')
    }
    return {
      id,
      name,
      ...(description !== undefined ? { description } : {}),
      enabled: record.enabled !== false,
      ...(source ? { source: source as OxeAgentSkillSummary['source'] } : {})
    }
  })
}

function parseMemoryPatch(value: unknown): Partial<OxeAgentMemoryState> | undefined {
  if (value === undefined) return undefined
  const record = assertPlainObject(value, MEMORY_PATCH_KEYS, 'memory patch')
  const out: Partial<OxeAgentMemoryState> = {}
  if (record.summary !== undefined) out.summary = assertBoundedString(record.summary, MAX_OXE_AGENT_FILE_BYTES, 'memory summary')
  if (record.facts !== undefined) out.facts = parseStringArray(record.facts, MAX_OXE_AGENT_MEMORY_NOTES, MAX_OXE_AGENT_MEMORY_NOTE_CHARS * 2, 'memory facts')
  if (record.updatedAt !== undefined) out.updatedAt = parseNullableString(record.updatedAt, 64, 'memory updatedAt', false) ?? null
  if (record.entryCount !== undefined) {
    if (typeof record.entryCount !== 'number' || !Number.isSafeInteger(record.entryCount) || record.entryCount < 0) {
      throw new Error('Invalid memory entryCount')
    }
    out.entryCount = record.entryCount
  }
  return out
}

function parseWorkspaceScope(value: unknown): 'active' | 'fixed' | 'personal' {
  if (value === 'active' || value === 'fixed' || value === 'personal') return value
  throw new Error('Invalid agent workspaceScope')
}

function parseCreateInput(raw: unknown): OxeAgentServiceCreateInput {
  const record = assertPlainObject(raw, CREATE_KEYS, 'create agent input')
  const name = assertBoundedString(record.name, 160, 'agent name', false).trim()
  if (!name) throw new Error('Personal agent name is required')
  const slug = parseOptionalString(record.slug, 80, 'agent slug', false)?.trim()
  if (slug !== undefined && slug !== '' && !isValidOxeAgentSlug(slug)) {
    throw new Error(`Invalid personal agent slug: ${slug}`)
  }
  if (record.pinned !== undefined && typeof record.pinned !== 'boolean') throw new Error('Invalid pinned flag')
  const provider = parseProvider(record.provider, false)
  return {
    name,
    ...(slug ? { slug } : {}),
    ...(record.role !== undefined ? { role: assertBoundedString(record.role, 320, 'agent role') } : {}),
    ...(record.instructions !== undefined ? { instructions: assertBoundedString(record.instructions, MAX_OXE_AGENT_FILE_BYTES, 'agent instructions') } : {}),
    ...(record.brief !== undefined ? { brief: assertBoundedString(record.brief, MAX_OXE_AGENT_FILE_BYTES, 'agent brief') } : {}),
    ...(record.face !== undefined ? { face: parseFace(record.face) } : {}),
    ...(typeof provider === 'string' ? { provider } : {}),
    ...(record.accountId !== undefined ? { accountId: parseOptionalString(record.accountId, 128, 'accountId', false) } : {}),
    ...(record.model !== undefined ? { model: parseOptionalString(record.model, 200, 'model', false) } : {}),
    ...(record.mode !== undefined ? { mode: parseMode(record.mode) } : {}),
    ...(record.workspaceScope !== undefined ? { workspaceScope: parseWorkspaceScope(record.workspaceScope) } : {}),
    ...(record.defaultWorkspaceId !== undefined ? { defaultWorkspaceId: parseOptionalString(record.defaultWorkspaceId, 128, 'defaultWorkspaceId', false) } : {}),
    ...(record.workspaceIds !== undefined ? { workspaceIds: parseStringArray(record.workspaceIds, 20, 128, 'workspaceIds') } : {}),
    ...(record.skills !== undefined ? { skills: parseSkillSummaries(record.skills) } : {}),
    ...(record.pinned !== undefined ? { pinned: record.pinned } : {}),
    ...(record.aboutYou !== undefined ? { aboutYou: assertBoundedString(record.aboutYou, MAX_OXE_AGENT_FILE_BYTES, 'aboutYou') } : {}),
    ...(record.notes !== undefined ? { notes: parseStringArray(record.notes, MAX_OXE_AGENT_MEMORY_NOTES, MAX_OXE_AGENT_MEMORY_NOTE_CHARS * 2, 'notes') } : {})
  }
}

function parseRevision(value: unknown) {
  const revision = assertPlainObject(value, REVISION_KEYS, 'agent revision')
  const agentId = requireAgentIdOrSlug(revision.agentId)
  const updatedAt = assertBoundedString(revision.updatedAt, 64, 'agent revision timestamp', false)
  if (!Number.isFinite(Date.parse(updatedAt))) throw new Error('Invalid agent revision timestamp')
  return { agentId, updatedAt }
}

function parseUpdateInput(raw: unknown): OxeAgentServiceUpdateInput {
  const record = assertPlainObject(raw, UPDATE_KEYS, 'update agent input')
  if (record.pinned !== undefined && typeof record.pinned !== 'boolean') throw new Error('Invalid pinned flag')
  if (record.archived !== undefined && typeof record.archived !== 'boolean') throw new Error('Invalid archived flag')
  const out: OxeAgentServiceUpdateInput = {}
  if (record.expectedRevision !== undefined) out.expectedRevision = parseRevision(record.expectedRevision)
  if (record.name !== undefined) out.name = assertBoundedString(record.name, 160, 'agent name', false)
  if (record.role !== undefined) out.role = assertBoundedString(record.role, 320, 'agent role')
  if (record.instructions !== undefined) out.instructions = assertBoundedString(record.instructions, MAX_OXE_AGENT_FILE_BYTES, 'agent instructions')
  if (record.brief !== undefined) out.brief = assertBoundedString(record.brief, MAX_OXE_AGENT_FILE_BYTES, 'agent brief')
  if (record.face !== undefined) out.face = parseFace(record.face)
  if (record.provider !== undefined) out.provider = parseProvider(record.provider, true)
  if (record.accountId !== undefined) out.accountId = parseNullableString(record.accountId, 128, 'accountId', false)
  if (record.model !== undefined) out.model = parseNullableString(record.model, 200, 'model', false)
  if (record.mode !== undefined) out.mode = parseMode(record.mode)
  if (record.workspaceScope !== undefined) out.workspaceScope = parseWorkspaceScope(record.workspaceScope)
  if (record.defaultWorkspaceId !== undefined) out.defaultWorkspaceId = parseNullableString(record.defaultWorkspaceId, 128, 'defaultWorkspaceId', false)
  if (record.workspaceIds !== undefined) out.workspaceIds = parseStringArray(record.workspaceIds, 20, 128, 'workspaceIds')
  if (record.skills !== undefined) out.skills = parseSkillSummaries(record.skills)
  if (record.memory !== undefined) out.memory = parseMemoryPatch(record.memory)
  if (record.pinned !== undefined) out.pinned = record.pinned
  if (record.archived !== undefined) out.archived = record.archived
  if (record.lastUsedAt !== undefined) out.lastUsedAt = parseNullableString(record.lastUsedAt, 64, 'lastUsedAt', false)
  return out
}

function parseMemorySaveInput(raw: unknown): OxeAgentMemorySaveInput {
  const record = assertPlainObject(raw, MEMORY_SAVE_KEYS, 'save memory input')
  const out: OxeAgentMemorySaveInput = {}
  if (record.rawNotes !== undefined) out.rawNotes = assertBoundedString(record.rawNotes, MAX_OXE_AGENT_FILE_BYTES, 'rawNotes')
  if (record.aboutYou !== undefined) out.aboutYou = assertBoundedString(record.aboutYou, MAX_OXE_AGENT_FILE_BYTES, 'aboutYou')
  return out
}

function parseSkillSaveInput(raw: unknown): OxeAgentSkillSaveInput {
  const record = assertPlainObject(raw, SKILL_SAVE_KEYS, 'save skill input')
  const name = assertBoundedString(record.name, 160, 'skill name', false).trim()
  if (!name) throw new Error('Skill name is required')
  const slug = parseOptionalString(record.slug, 80, 'skill slug', false)?.trim()
  if (slug !== undefined && slug !== '' && !isValidOxeAgentSlug(slug)) {
    throw new Error(`Invalid skill slug: ${slug}`)
  }
  const description = record.description === undefined ? '' : assertBoundedString(record.description, 600, 'skill description')
  const body = record.body === undefined ? '' : assertBoundedString(record.body, MAX_OXE_AGENT_FILE_BYTES, 'skill body')
  if (record.enabled !== undefined && typeof record.enabled !== 'boolean') throw new Error('Invalid skill enabled flag')
  return {
    ...(slug ? { slug } : {}),
    ...(record.expectedRevision !== undefined ? { expectedRevision: parseRevision(record.expectedRevision) } : {}),
    name,
    description,
    body,
    ...(record.enabled !== undefined ? { enabled: record.enabled } : {})
  }
}

/** Registers validated IPC handlers for personal OxeAgents (`~/.oxespace/agents/<slug>/`). */
export function registerOxeAgentsIpc(service?: OxeAgentsService): OxeAgentsService {
  const agents = service ?? new OxeAgentsService()

  ipcMain.handle(IPC_CHANNELS.oxeAgents.list, catalogReader(agents))
  ipcMain.handle(IPC_CHANNELS.oxeAgents.get, (_event, idOrSlug: unknown) => agents.get(requireAgentIdOrSlug(idOrSlug)))
  ipcMain.handle(IPC_CHANNELS.oxeAgents.create, (_event, rawInput: unknown) => agents.create(parseCreateInput(rawInput)))
  ipcMain.handle(IPC_CHANNELS.oxeAgents.update, (_event, idOrSlug: unknown, rawPatch: unknown) =>
    agents.update(requireAgentIdOrSlug(idOrSlug), parseUpdateInput(rawPatch)))
  ipcMain.handle(IPC_CHANNELS.oxeAgents.delete, (_event, idOrSlug: unknown) => agents.delete(requireAgentIdOrSlug(idOrSlug)))

  ipcMain.handle(IPC_CHANNELS.oxeAgents.getMemory, (_event, idOrSlug: unknown) => agents.getMemory(requireAgentIdOrSlug(idOrSlug)))
  ipcMain.handle(IPC_CHANNELS.oxeAgents.addMemoryNote, (_event, idOrSlug: unknown, note: unknown) => {
    const cleaned = assertBoundedString(note, MAX_OXE_AGENT_MEMORY_NOTE_CHARS * 4, 'memory note').trim()
    if (!cleaned) throw new Error('Memory note cannot be empty')
    return agents.addMemoryNote(requireAgentIdOrSlug(idOrSlug), cleaned)
  })
  ipcMain.handle(IPC_CHANNELS.oxeAgents.removeMemoryNote, (_event, idOrSlug: unknown, index: unknown) => {
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= MAX_OXE_AGENT_MEMORY_NOTES) {
      throw new Error('Invalid memory note index')
    }
    return agents.removeMemoryNote(requireAgentIdOrSlug(idOrSlug), index)
  })
  ipcMain.handle(IPC_CHANNELS.oxeAgents.saveMemory, (_event, idOrSlug: unknown, rawInput: unknown) =>
    agents.saveMemory(requireAgentIdOrSlug(idOrSlug), parseMemorySaveInput(rawInput)))

  ipcMain.handle(IPC_CHANNELS.oxeAgents.listSkills, (_event, idOrSlug: unknown) => agents.listSkills(requireAgentIdOrSlug(idOrSlug)))
  ipcMain.handle(IPC_CHANNELS.oxeAgents.saveSkill, (_event, idOrSlug: unknown, rawSkill: unknown) =>
    agents.saveSkill(requireAgentIdOrSlug(idOrSlug), parseSkillSaveInput(rawSkill)))
  ipcMain.handle(IPC_CHANNELS.oxeAgents.deleteSkill, (_event, idOrSlug: unknown, skillSlug: unknown) => {
    const slug = assertBoundedString(skillSlug, 80, 'skill slug', false).trim()
    if (!isValidOxeAgentSlug(slug)) throw new Error('Invalid skill slug')
    return agents.deleteSkill(requireAgentIdOrSlug(idOrSlug), slug)
  })

  return agents
}
