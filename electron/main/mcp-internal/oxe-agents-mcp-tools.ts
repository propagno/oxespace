import type { CustomAgentMode } from '../../../shared/types/custom-agents'
import {
  isMascotEyeStyle,
  isSergipeMascotShape,
  MASCOT_EYE_STYLES,
  SERGIPE_MASCOT_SHAPES,
  type AgentFaceConfig,
  type OxeAgentOpenRequest
} from '../../../shared/types/oxe-agents'
import {
  isValidOxeAgentSlug,
  MAX_OXE_AGENT_FILE_BYTES,
  MAX_OXE_AGENT_MEMORY_NOTE_CHARS,
  MAX_OXE_AGENT_MEMORY_NOTES,
  MAX_OXE_AGENT_SKILLS,
  type OxeAgentsService,
  type OxeAgentServiceUpdateInput,
  type OxeAgentSkillSaveInput,
  type OxePersonalAgentRecord
} from '../services/conversation/oxe-agents.service'
import type { ToolEntry } from './tool-registry'

const HEX_COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i
const ALLOWED_PROVIDERS = new Set(['claude', 'codex', 'antigravity'])
const ALLOWED_MODES = new Set<CustomAgentMode>(['agent', 'plan', 'ask'])

function assertBoundedString(value: unknown, maxBytes: number, label: string, allowNewlines = true): string {
  if (typeof value !== 'string' || value.includes('\0')) throw new Error(`Invalid ${label}`)
  if (!allowNewlines && /[\r\n]/.test(value)) throw new Error(`Invalid ${label}`)
  if (Buffer.byteLength(value, 'utf8') > maxBytes) throw new Error(`${label} exceeds maximum size`)
  return value
}

function parseProvider(value: unknown): 'claude' | 'codex' | 'antigravity' | undefined {
  if (value === undefined) return undefined
  const text = assertBoundedString(value, 64, 'provider', false).trim().toLowerCase()
  if (!ALLOWED_PROVIDERS.has(text)) throw new Error(`Unsupported provider: ${text}`)
  return text as 'claude' | 'codex' | 'antigravity'
}

function parseMode(value: unknown): CustomAgentMode | undefined {
  if (value === undefined) return undefined
  const text = assertBoundedString(value, 32, 'mode', false).trim().toLowerCase() as CustomAgentMode
  if (!ALLOWED_MODES.has(text)) throw new Error(`Invalid mode: ${text}`)
  return text
}

function parseFace(value: unknown): Partial<AgentFaceConfig> | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid face')
  const record = value as Record<string, unknown>
  const out: Partial<AgentFaceConfig> = {}
  for (const key of Object.keys(record)) {
    if (key !== 'shape' && key !== 'color' && key !== 'eyeStyle') throw new Error(`Unknown face field: ${key}`)
  }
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

function parseNotes(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > MAX_OXE_AGENT_MEMORY_NOTES) throw new Error('Invalid notes')
  return value.map(item => assertBoundedString(item, MAX_OXE_AGENT_MEMORY_NOTE_CHARS * 2, 'note'))
}

function parseSkills(value: unknown): OxeAgentSkillSaveInput[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > MAX_OXE_AGENT_SKILLS) throw new Error('Invalid skills')
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid skill')
    const record = item as Record<string, unknown>
    for (const key of Object.keys(record)) {
      if (!['slug', 'name', 'description', 'body', 'enabled'].includes(key)) {
        throw new Error(`Unknown skill field: ${key}`)
      }
    }
    const name = assertBoundedString(record.name, 160, 'skill name', false).trim()
    if (!name) throw new Error('Skill name is required')
    const slug = record.slug === undefined ? undefined : assertBoundedString(record.slug, 80, 'skill slug', false).trim()
    if (slug !== undefined && slug !== '' && !isValidOxeAgentSlug(slug)) throw new Error(`Invalid skill slug: ${slug}`)
    const description = record.description === undefined ? '' : assertBoundedString(record.description, 600, 'skill description')
    const body = record.body === undefined ? '' : assertBoundedString(record.body, MAX_OXE_AGENT_FILE_BYTES, 'skill body')
    if (record.enabled !== undefined && typeof record.enabled !== 'boolean') throw new Error('Invalid skill enabled flag')
    return {
      ...(slug ? { slug } : {}),
      name,
      description,
      body,
      ...(record.enabled !== undefined ? { enabled: record.enabled } : {})
    }
  })
}

function summarizeOxeAgent(agent: OxePersonalAgentRecord) {
  return {
    id: agent.id,
    slug: agent.slug,
    name: agent.name,
    role: agent.role,
    brief: agent.brief,
    provider: agent.provider,
    model: agent.model,
    accountId: agent.accountId,
    mode: agent.mode,
    defaultWorkspaceId: agent.defaultWorkspaceId,
    homePath: agent.homePath,
    face: agent.face,
    memoryCount: agent.memoryCount,
    skillsCount: agent.skillsCount
  }
}

function findOxeAgent(service: OxeAgentsService, query: string): OxePersonalAgentRecord | null {
  const direct = service.get(query)
  if (direct) return direct
  const needle = query.trim().toLowerCase()
  if (!needle) return null
  return service.list().find(
    agent => agent.slug.toLowerCase() === needle || agent.id.toLowerCase() === needle || agent.name.trim().toLowerCase() === needle
  ) ?? null
}

export const OXE_AGENTS_MCP_TOOLS: ToolEntry[] = [
  {
    descriptor: {
      name: 'oxespace_oxeagents',
      description: 'Inspect personal OxeAgents (~/.oxespace/agents): action "list" lists all agents; "get" with slug or idOrSlug (or name) returns full details including memory and skills.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'get'] },
          slug: { type: 'string', minLength: 1, maxLength: 128 },
          idOrSlug: { type: 'string', minLength: 1, maxLength: 128 }
        },
        required: ['action'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    requiresWorkspace: false,
    handler: async (args, ctx) => {
      const service = ctx.oxeAgents
      if (!service) throw new Error('OxeAgents service is unavailable')
      const a = (args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Record<string, unknown>
      if (a.action === 'list') {
        const list = service.list().map(summarizeOxeAgent)
        return { content: [{ type: 'text', text: JSON.stringify(list) }] }
      }
      if (a.action === 'get') {
        const rawQuery = a.slug ?? a.idOrSlug
        const query = assertBoundedString(rawQuery, 128, 'slug', false).trim()
        if (!query) throw new Error('slug or idOrSlug is required for action "get"')
        const agent = findOxeAgent(service, query)
        if (!agent) throw new Error(`OxeAgent not found: ${query}`)
        return { content: [{ type: 'text', text: JSON.stringify(agent) }] }
      }
      throw new Error('Invalid action: expected "list" or "get"')
    }
  },
  {
    descriptor: {
      name: 'oxespace_oxeagent_open',
      description: 'Open a personal OxeAgent in the OxeAgents tab, optionally creating/updating its config (brief, provider, model, mode, face, notes, aboutYou, skills) and pre-filling or sending initialPrompt.',
      inputSchema: {
        type: 'object',
        properties: {
          slug: { type: 'string', minLength: 1, maxLength: 80 },
          name: { type: 'string', minLength: 1, maxLength: 160 },
          role: { type: 'string', maxLength: 320 },
          brief: { type: 'string', maxLength: MAX_OXE_AGENT_FILE_BYTES },
          provider: { type: 'string', enum: ['claude', 'codex', 'antigravity'] },
          model: { type: 'string', maxLength: 200 },
          accountId: { type: 'string', maxLength: 128 },
          mode: { type: 'string', enum: ['agent', 'plan', 'ask'] },
          defaultWorkspaceId: { type: 'string', maxLength: 128 },
          face: {
            type: 'object',
            additionalProperties: false,
            properties: {
              shape: { type: 'string', enum: [...SERGIPE_MASCOT_SHAPES] },
              color: { type: 'string', maxLength: 16 },
              eyeStyle: { type: 'string', enum: [...MASCOT_EYE_STYLES] }
            }
          },
          notes: { type: 'array', maxItems: MAX_OXE_AGENT_MEMORY_NOTES, items: { type: 'string', maxLength: MAX_OXE_AGENT_MEMORY_NOTE_CHARS * 2 } },
          aboutYou: { type: 'string', maxLength: MAX_OXE_AGENT_FILE_BYTES },
          skills: {
            type: 'array',
            maxItems: MAX_OXE_AGENT_SKILLS,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['name', 'description', 'body'],
              properties: {
                slug: { type: 'string', maxLength: 80 },
                name: { type: 'string', minLength: 1, maxLength: 160 },
                description: { type: 'string', maxLength: 600 },
                body: { type: 'string', maxLength: MAX_OXE_AGENT_FILE_BYTES },
                enabled: { type: 'boolean' }
              }
            }
          },
          createIfMissing: { type: 'boolean' },
          open: { type: 'boolean' },
          openSettings: { type: 'boolean' },
          initialPrompt: { type: 'string', maxLength: 16000 },
          autoSend: { type: 'boolean' }
        },
        additionalProperties: false
      }
    },
    requiresWorkspace: false,
    handler: async (args, ctx) => {
      const service = ctx.oxeAgents
      if (!service) throw new Error('OxeAgents service is unavailable')
      const a = (args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Record<string, unknown>

      const slug = a.slug !== undefined ? assertBoundedString(a.slug, 80, 'slug', false).trim() : undefined
      if (slug !== undefined && slug !== '' && !isValidOxeAgentSlug(slug)) {
        throw new Error(`Invalid personal agent slug: ${slug}`)
      }
      const name = a.name !== undefined ? assertBoundedString(a.name, 160, 'name', false).trim() : undefined
      if (!slug && !name) throw new Error('Provide slug or name to open or configure an OxeAgent')

      const role = a.role !== undefined ? assertBoundedString(a.role, 320, 'role') : undefined
      const brief = a.brief !== undefined ? assertBoundedString(a.brief, MAX_OXE_AGENT_FILE_BYTES, 'brief') : undefined
      const provider = parseProvider(a.provider)
      const model = a.model !== undefined ? assertBoundedString(a.model, 200, 'model', false) : undefined
      const accountId = a.accountId !== undefined ? assertBoundedString(a.accountId, 128, 'accountId', false) : undefined
      const mode = parseMode(a.mode)
      const defaultWorkspaceId = a.defaultWorkspaceId !== undefined ? assertBoundedString(a.defaultWorkspaceId, 128, 'defaultWorkspaceId', false) : undefined
      const face = parseFace(a.face)
      const notes = parseNotes(a.notes)
      const aboutYou = a.aboutYou !== undefined ? assertBoundedString(a.aboutYou, MAX_OXE_AGENT_FILE_BYTES, 'aboutYou') : undefined
      const skills = parseSkills(a.skills)
      if (a.createIfMissing !== undefined && typeof a.createIfMissing !== 'boolean') throw new Error('Invalid createIfMissing flag')
      if (a.open !== undefined && typeof a.open !== 'boolean') throw new Error('Invalid open flag')
      if (a.openSettings !== undefined && typeof a.openSettings !== 'boolean') throw new Error('Invalid openSettings flag')
      if (a.autoSend !== undefined && typeof a.autoSend !== 'boolean') throw new Error('Invalid autoSend flag')
      const initialPrompt = a.initialPrompt !== undefined ? assertBoundedString(a.initialPrompt, 16000, 'initialPrompt') : undefined

      let agent = slug ? findOxeAgent(service, slug) : (name ? findOxeAgent(service, name) : null)
      let created = false
      let updated = false

      if (!agent) {
        const allowCreate = a.createIfMissing ?? Boolean(name)
        if (!allowCreate || !name) {
          throw new Error(`OxeAgent not found: ${slug ?? name}`)
        }
        agent = service.create({
          name,
          ...(slug ? { slug } : {}),
          ...(role !== undefined ? { role } : {}),
          ...(brief !== undefined ? { brief } : {}),
          ...(provider !== undefined ? { provider } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(accountId !== undefined ? { accountId } : {}),
          ...(mode !== undefined ? { mode } : {}),
          ...(defaultWorkspaceId !== undefined ? { defaultWorkspaceId } : {}),
          ...(face !== undefined ? { face } : {}),
          ...(aboutYou !== undefined ? { aboutYou } : {}),
          ...(notes !== undefined ? { notes } : {})
        })
        if (skills?.length) {
          for (const skill of skills) service.saveSkill(agent.slug, skill)
          agent = service.get(agent.slug) ?? agent
        }
        created = true
      } else {
        const patch: OxeAgentServiceUpdateInput = {}
        if (name !== undefined && name) patch.name = name
        if (role !== undefined) patch.role = role
        if (brief !== undefined) patch.brief = brief
        if (provider !== undefined) patch.provider = provider
        if (model !== undefined) patch.model = model
        if (accountId !== undefined) patch.accountId = accountId
        if (mode !== undefined) patch.mode = mode
        if (defaultWorkspaceId !== undefined) patch.defaultWorkspaceId = defaultWorkspaceId
        if (face !== undefined) patch.face = face

        if (Object.keys(patch).length > 0) {
          agent = service.update(agent.id, patch)
          updated = true
        }
        if (aboutYou !== undefined) {
          service.saveMemory(agent.id, { aboutYou })
          updated = true
        }
        if (notes?.length) {
          const existingNotes = new Set(service.getMemory(agent.id).notes)
          for (const rawNote of notes) {
            const cleaned = rawNote.replace(/\r?\n+/g, ' ').trim().slice(0, MAX_OXE_AGENT_MEMORY_NOTE_CHARS)
            if (!cleaned || existingNotes.has(cleaned)) continue
            service.addMemoryNote(agent.id, cleaned)
            existingNotes.add(cleaned)
            updated = true
          }
        }
        if (skills?.length) {
          for (const skill of skills) service.saveSkill(agent.id, skill)
          updated = true
        }
        if (updated) {
          agent = service.get(agent.slug) ?? agent
        }
      }

      const shouldOpen = a.open !== false
      if (shouldOpen) {
        const request: OxeAgentOpenRequest = {
          slug: agent.slug,
          ...(initialPrompt !== undefined ? { initialPrompt } : {}),
          ...(a.autoSend !== undefined ? { autoSend: a.autoSend } : {}),
          ...(a.openSettings !== undefined ? { openSettings: a.openSettings } : {})
        }
        ctx.openOxeAgent?.(request)
      }

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            opened: shouldOpen,
            created,
            updated,
            agent: {
              id: agent.id,
              slug: agent.slug,
              name: agent.name,
              provider: agent.provider,
              model: agent.model,
              mode: agent.mode,
              homePath: agent.homePath,
              brief: agent.brief,
              memoryCount: agent.memoryCount,
              skillsCount: agent.skillsCount
            }
          })
        }]
      }
    }
  }
]
