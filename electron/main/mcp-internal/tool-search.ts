import type { InternalMcpToolCallResult } from '../../../shared/types/mcp-internal'
import type { McpServer, McpToolDescriptor } from '../../../shared/types/mcp'
import { evaluatePolicy } from '../../../shared/policy'
import { redactSecrets } from '../../../shared/secrets'
import type { ToolContext, ToolEntry } from './tool-registry'
import { createToolCallBlocker } from './tool-policy'
import { mcpServerAllowed, policyStore } from '../services/policy'
import { MCP_TOOL_GROUPS } from '../services/conversation/thread-mcp'

import { DEFAULT_TOOL_SEARCH_LIMIT, MAX_CATEGORY_CHARS, MAX_QUERY_CHARS, MAX_TOOL_SEARCH_LIMIT } from './tool-search-entry'

export { DEFAULT_TOOL_SEARCH_LIMIT, MAX_TOOL_SEARCH_LIMIT }
const MAX_DESCRIPTION_CHARS = 220
const MAX_PROP_DESC_CHARS = 120
const MAX_SCHEMA_PROPS = 12
const MAX_ENUM_VALUES = 12

export interface CompactToolSchemaSummary {
  required?: string[]
  properties: Record<string, { type: string; enum?: string[]; description?: string }>
  truncatedProperties?: number
}

export interface ToolSearchMatch {
  name: string
  server: string
  source: 'internal' | 'external'
  group?: string
  description: string
  inputSchema: CompactToolSchemaSummary
  score: number
}

export interface ToolSearchCandidate {
  name: string
  server: string
  source: 'internal' | 'external'
  group?: string
  description: string
  inputSchema: Record<string, unknown>
}

function clipAndRedact(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return ''
  const compact = redactSecrets(value).replace(/\s+/g, ' ').trim()
  return compact.length > maxChars ? `${compact.slice(0, maxChars - 1)}…` : compact
}

/**
 * Produces a compact, token-efficient summary of a tool's JSON input schema
 * (required keys, property types/enums, brief redacted descriptions, bounded count).
 */
export function summarizeInputSchema(schema: Record<string, unknown> | undefined): CompactToolSchemaSummary {
  if (!schema || typeof schema !== 'object') return { properties: {} }
  const rawProps = schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
    ? (schema.properties as Record<string, unknown>)
    : {}
  const rawRequired = Array.isArray(schema.required)
    ? schema.required.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : []

  const entries = Object.entries(rawProps)
  const limited = entries.slice(0, MAX_SCHEMA_PROPS)
  const properties: CompactToolSchemaSummary['properties'] = {}

  for (const [key, rawDef] of limited) {
    const def = rawDef && typeof rawDef === 'object' && !Array.isArray(rawDef)
      ? (rawDef as Record<string, unknown>)
      : {}
    const typeValue = typeof def.type === 'string'
      ? def.type
      : Array.isArray(def.enum)
        ? 'enum'
        : 'any'
    const enumValues = Array.isArray(def.enum)
      ? def.enum.slice(0, MAX_ENUM_VALUES).map(item => clipAndRedact(String(item), 48)).filter(Boolean)
      : undefined
    const desc = clipAndRedact(def.description, MAX_PROP_DESC_CHARS)
    properties[key] = {
      type: typeValue,
      ...(enumValues && enumValues.length > 0 ? { enum: enumValues } : {}),
      ...(desc ? { description: desc } : {})
    }
  }

  return {
    ...(rawRequired.length > 0 ? { required: rawRequired.slice(0, MAX_SCHEMA_PROPS) } : {}),
    properties,
    ...(entries.length > MAX_SCHEMA_PROPS ? { truncatedProperties: entries.length - MAX_SCHEMA_PROPS } : {})
  }
}

const ignored = new Set('as os de da do das dos um uma por em for the and of to it isso isto at please por favor'.split(' '))
const vocabulary = new Map(Object.entries({
  mostrar: 'show', mostre: 'show', listar: 'list', liste: 'list', exibir: 'show',
  banco: 'db', bancos: 'db', conexoes: 'connections', conexao: 'connections', consulta: 'query',
  diferencas: 'diff', diferenca: 'diff', alteracoes: 'diff', historico: 'history',
  agentes: 'agents', agente: 'agent', tarefas: 'tasks', tarefa: 'task', arquivos: 'files',
  delegacao: 'delegation', estado: 'status', situacao: 'status', saida: 'output', resultado: 'result',
  criar: 'create', crie: 'create', excluir: 'remove', apagar: 'remove', remover: 'remove',
  remova: 'remove', iniciar: 'start', servidor: 'server',
  abrir: 'open', abra: 'open', cancelar: 'cancel', leia: 'read', ler: 'read', projeto: 'project'
}))

function tokenize(text: string): string[] {
  const words = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/)
  return [...new Set(words.filter(word => word.length >= 2 && !ignored.has(word))
    .map(word => vocabulary.get(word) ?? word))]
}

const mutations = new Set(['create', 'new', 'delete', 'remove', 'cancel', 'change', 'start', 'stop', 'update', 'write'])
function needsContext(tokens: string[]) {
  if (['explain', 'explique'].includes(tokens[0]) && tokens.some(t => ['difference', 'diff', 'between', 'entre'].includes(t))) return true
  if (tokens.length === 1 && mutations.has(tokens[0])) return true
  return ['what', 'quando', 'when'].includes(tokens[0]) && tokens.includes('changed') &&
    !tokens.some(t => ['thread', 'git', 'task', 'worktree', 'project', 'files', 'branch'].includes(t))
}

// Internal descriptors are immutable for the lifetime of a registry. Never
// retain external schemas or policy decisions between requests.
const schemaTerms = new WeakMap<object, string>()
function schemaSearchText(candidate: ToolSearchCandidate) {
  const schema = candidate.inputSchema
  if (!schema || candidate.source !== 'internal') return rawSchemaSearchText(schema)
  const cached = schemaTerms.get(schema)
  if (cached !== undefined) return cached
  const terms = rawSchemaSearchText(schema)
  if (typeof schema === 'object') schemaTerms.set(schema, terms)
  return terms
}

function rawSchemaSearchText(schema: Record<string, unknown> | undefined): string {
  if (!schema || typeof schema !== 'object') return ''
  const rawProps = schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
    ? (schema.properties as Record<string, unknown>)
    : null
  if (!rawProps) return ''

  const parts: string[] = []
  let propCount = 0
  for (const key in rawProps) {
    if (!Object.prototype.hasOwnProperty.call(rawProps, key)) continue
    if (propCount >= MAX_SCHEMA_PROPS) break
    propCount += 1
    parts.push(key)
    const rawDef = rawProps[key]
    if (!rawDef || typeof rawDef !== 'object' || Array.isArray(rawDef)) continue
    const def = rawDef as Record<string, unknown>
    if (Array.isArray(def.enum)) {
      const enumLimit = Math.min(def.enum.length, MAX_ENUM_VALUES)
      for (let i = 0; i < enumLimit; i++) {
        const val = String(def.enum[i])
        if (val) parts.push(val.length > 48 ? val.slice(0, 48) : val)
      }
    }
    if (typeof def.description === 'string' && def.description.length > 0) {
      parts.push(def.description.length > MAX_PROP_DESC_CHARS ? def.description.slice(0, MAX_PROP_DESC_CHARS) : def.description)
    }
  }
  return parts.length > 0 ? parts.join(' ').toLowerCase() : ''
}

/**
 * Ranks and filters tool candidates by query keywords and optional category/server filter.
 * Expensive secret redaction and schema compaction (`clipAndRedact` / `summarizeInputSchema`)
 * are deferred strictly to the final top-K winners so 250+ tool catalogs search in < 1 ms.
 */
export function rankToolCandidates(
  candidates: readonly ToolSearchCandidate[],
  options: { query?: string; category?: string; limit?: number } = {}
): { totalMatches: number; items: ToolSearchMatch[]; needsClarification?: boolean } {
  const query = (options.query ?? '').trim().toLowerCase()
  const category = (options.category ?? '').trim().toLowerCase()
  const limit = Math.max(1, Math.min(MAX_TOOL_SEARCH_LIMIT, Math.floor(options.limit ?? DEFAULT_TOOL_SEARCH_LIMIT)))
  const tokens = query ? tokenize(query) : []

  if (query && needsContext(tokens)) return { totalMatches: 0, items: [], needsClarification: true }
  // Rank only tools already allowed for this session. Keep explicit tool and server choices intact.
  const browserTool = !category && query && !query.includes('_') ? preferredPreviewTool(query, tokens) : undefined
  const mutation = tokens.some(t => mutations.has(t))
  const scored: Array<{ candidate: ToolSearchCandidate; score: number }> = []

  for (const candidate of candidates) {
    const nameLower = candidate.name.toLowerCase()
    const serverLower = candidate.server.toLowerCase()
    const groupLower = (candidate.group ?? '').toLowerCase()

    if (category) {
      const catMatch = groupLower === category ||
        serverLower === category ||
        groupLower.includes(category) ||
        serverLower.includes(category) ||
        nameLower.includes(category)
      if (!catMatch) continue
    }

    let score = 0
    if (!query) {
      score = 1
    } else {
      const descLower = typeof candidate.description === 'string' && candidate.description.length > 0
        ? candidate.description.toLowerCase()
        : ''
      const schemaLower = schemaSearchText(candidate)

      if (nameLower === query) score += 120
      else if (nameLower.startsWith(query)) score += 65
      else if (nameLower.includes(query)) score += 45

      if (serverLower === query || groupLower === query) score += 35

      const parts = nameLower.split('_')
      let exact = 0
      for (const token of tokens) {
        if (parts.includes(token)) {
          score += 48
          exact++
        } else if (nameLower.includes(token)) score += 18
        if (serverLower.includes(token) || groupLower.includes(token)) score += 15
        if (descLower.includes(token)) score += 10
        if (schemaLower.includes(token)) score += 6
      }

      if (candidate.source === 'internal' && nameLower === browserTool) score += 160
      if (score === 0) continue
      if (candidate.source === 'internal' && exact) {
        if (parts.includes('change')) score += mutation ? 35 : -25
        if (parts.includes('remove') && tokens.includes('delete')) score += 45
        if (parts.includes('create') && tokens.includes('new')) score += 45
        if (parts.slice(1).every(part => tokens.includes(part))) score += 24
      }
    }

    scored.push({ candidate, score })
  }

  scored.sort((a, b) =>
    b.score - a.score ||
    a.candidate.name.localeCompare(b.candidate.name) ||
    a.candidate.server.localeCompare(b.candidate.server)
  )

  const winners = scored.slice(0, limit)
  const items: ToolSearchMatch[] = winners.map(({ candidate, score }) => ({
    name: candidate.name,
    server: candidate.server,
    source: candidate.source,
    ...(candidate.group ? { group: candidate.group } : {}),
    description: clipAndRedact(candidate.description, MAX_DESCRIPTION_CHARS),
    inputSchema: summarizeInputSchema(candidate.inputSchema),
    score
  }))

  return {
    totalMatches: scored.length,
    items
  }
}

// Only influence discovery, never the policy-filtered set of available tools.
function preferredPreviewTool(query: string, tokens: string[]): string | undefined {
  if (/playwright|selenium|puppeteer|external|extern[oa]/.test(query)) return
  const words = tokens.join(' ')
  const capture = /\b(screenshot|print|captura|capture|capturar)\b/.test(words)
  const navigate = /\b(open|acesse|acessar|visit|navigate|navegue)\b/.test(words)
  if (!/\b(browser|navegador|preview|previa)\b/.test(words)) {
    const webTarget = /\b(site|website|webpage|web page|pagina|localhost)\b/.test(words) || /https?:\/\/|127\.0\.0\.1/.test(query)
    const interact = /\b(click|clique|preencha|fill|formulario|hover|scroll|role|inspect|inspecione)\b/.test(words)
    if (!webTarget || !(capture || navigate || interact)) return
  }
  if (capture) return 'oxespace_capture_web_preview'
  return navigate ? 'oxespace_open_web_preview' : 'oxespace_preview_interact'
}

const INTERNAL_TOOL_GROUP_MAP = (() => {
  const map = new Map<string, string>()
  for (const [group, tools] of Object.entries(MCP_TOOL_GROUPS as Record<string, readonly string[]>)) {
    for (const tool of tools) map.set(tool, group)
  }
  return map
})()

function groupOfInternalTool(name: string): string {
  return INTERNAL_TOOL_GROUP_MAP.get(name) ?? 'discovery'
}

/**
 * Security filter for external MCP servers: only enabled, trusted, non-quarantined,
 * non-internal servers allowed by workspace policy may appear in search results.
 */
export function filterSearchableExternalServers(
  servers: readonly McpServer[],
  rootPath?: string
): McpServer[] {
  const policy = rootPath ? policyStore() : null
  const loadedPolicy = rootPath && policy && typeof policy.load === 'function' ? policy.load(rootPath) : null
  const hasIntegrationRules = loadedPolicy
    ? loadedPolicy.sources.some(source => source.rules.some(rule => rule.action === 'integration.use'))
    : false
  const serverAllowed = (name: string): boolean => {
    if (!rootPath || !policy) return true
    if (loadedPolicy) {
      if (!hasIntegrationRules) return true
      return evaluatePolicy(loadedPolicy, 'integration.use', `mcp:${name}`).allowed
    }
    return mcpServerAllowed(name, rootPath, policy)
  }

  return servers.filter(server => {
    if (!server.enabled || !server.trusted) return false
    if (server.guard?.quarantine) return false
    if (server.name.trim().toLowerCase() === 'oxespace') return false
    if (rootPath) {
      if (!serverAllowed(server.name)) return false
      if (server.key && !serverAllowed(server.key)) return false
    }
    return true
  })
}

function externalCandidates(servers: readonly McpServer[]): ToolSearchCandidate[] {
  const out: ToolSearchCandidate[] = []
  for (const server of servers) {
    const serverLabel = server.key || server.name
    const tools: readonly McpToolDescriptor[] = Array.isArray(server.tools) ? server.tools : []
    for (const tool of tools) {
      if (!tool?.name) continue
      out.push({
        name: tool.name,
        server: serverLabel,
        source: 'external',
        group: serverLabel,
        description: tool.description ?? '',
        inputSchema: (tool.inputSchema ?? {}) as Record<string, unknown>
      })
    }
  }
  return out
}

function resolveCallerWorkspace(ctx: ToolContext): { workspaceId: string | null; rootPath?: string } {
  let execution: ReturnType<NonNullable<ToolContext['executions']>['authenticate']> | undefined
  try {
    execution = ctx.executions?.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
  } catch { /* Non-execution caller falls back to workspace header / active workspace. */ }

  if (execution) {
    const rootPath = execution.canonicalRoot || execution.cwd
    if (execution.workspaceId.startsWith('thread:')) {
      const norm = (value: string): string => value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
      const matched = ctx.workspaceServ.list().find(ws => norm(ws.rootPath) === norm(rootPath))
      return { workspaceId: matched?.id ?? null, rootPath }
    }
    return { workspaceId: execution.workspaceId, rootPath }
  }

  const explicit = ctx.workspaceId ? ctx.workspaceServ.get(ctx.workspaceId) : null
  const active = ctx.workspaceId ? explicit : ctx.workspaceServ.list().find(ws => ws.isActive === true) ?? null
  return { workspaceId: active?.id ?? null, rootPath: active?.rootPath }
}

/** The entry the registry lists lives in tool-search-entry.ts; its handler loads this module and calls runToolsSearch. */
export { createToolsSearchEntry } from './tool-search-entry'

/** `oxespace_tools_search`: validates the arguments, then ranks internal and trusted external tools. */
export async function runToolsSearch(catalogue: () => ToolEntry[], args: unknown, ctx: ToolContext): Promise<InternalMcpToolCallResult> {
    {
      const reply = (body: Record<string, unknown>, isError = false): InternalMcpToolCallResult => ({
        content: [{ type: 'text', text: JSON.stringify({ schemaVersion: 1, ...body }) }],
        ...(isError ? { isError: true } : {})
      })

      if (args !== undefined && (!args || typeof args !== 'object' || Array.isArray(args))) {
        return reply({ status: 'error', error: { code: 'INVALID_ARGUMENTS', message: 'Arguments must be an object.', retryable: false } }, true)
      }
      const input = (args ?? {}) as Record<string, unknown>
      const allowedKeys = new Set(['query', 'category', 'includeExternal', 'limit'])
      if (Object.keys(input).some(key => !allowedKeys.has(key))) {
        return reply({ status: 'error', error: { code: 'INVALID_ARGUMENTS', message: 'Accepted fields: query, category, includeExternal, limit.', retryable: false } }, true)
      }

      const query = input.query === undefined ? '' : typeof input.query === 'string' ? input.query.trim().slice(0, MAX_QUERY_CHARS) : null
      if (query === null) {
        return reply({ status: 'error', error: { code: 'INVALID_ARGUMENTS', message: '"query" must be a string.', retryable: false } }, true)
      }
      const category = input.category === undefined ? '' : typeof input.category === 'string' ? input.category.trim().slice(0, MAX_CATEGORY_CHARS) : null
      if (category === null) {
        return reply({ status: 'error', error: { code: 'INVALID_ARGUMENTS', message: '"category" must be a string.', retryable: false } }, true)
      }
      if (input.includeExternal !== undefined && typeof input.includeExternal !== 'boolean') {
        return reply({ status: 'error', error: { code: 'INVALID_ARGUMENTS', message: '"includeExternal" must be a boolean.', retryable: false } }, true)
      }
      if (input.limit !== undefined && (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > MAX_TOOL_SEARCH_LIMIT)) {
        return reply({ status: 'error', error: { code: 'INVALID_ARGUMENTS', message: `"limit" must be an integer between 1 and ${MAX_TOOL_SEARCH_LIMIT}.`, retryable: false } }, true)
      }

      const includeExternal = input.includeExternal !== false
      const limit = (input.limit as number | undefined) ?? DEFAULT_TOOL_SEARCH_LIMIT
      const candidates: ToolSearchCandidate[] = []

      // 1. Internal OXESpace tools (respecting project group modes and org policy).
      const isToolBlocked = createToolCallBlocker(ctx, undefined, undefined, { recordIncidents: false })
      for (const entry of catalogue()) {
        const name = entry.descriptor.name
        if (name === 'oxespace_tools_search') continue
        if ((ctx.offered && !ctx.offered.has(name)) || isToolBlocked(name)) continue
        candidates.push({
          name,
          server: 'oxespace',
          source: 'internal',
          group: groupOfInternalTool(name),
          description: entry.descriptor.description,
          inputSchema: entry.descriptor.inputSchema as unknown as Record<string, unknown>
        })
      }

      // 2. Enabled, trusted, non-quarantined external workspace MCP servers.
      if (includeExternal && ctx.app?.mcpServers) {
        const { workspaceId, rootPath } = resolveCallerWorkspace(ctx)
        const allServers = ctx.app.mcpServers.list(workspaceId)
        const safeServers = filterSearchableExternalServers(allServers, rootPath)
        candidates.push(...externalCandidates(safeServers))
      }

      const { totalMatches, items, needsClarification } = rankToolCandidates(candidates, { query, category, limit })
      return reply({
        status: 'ok',
        data: {
          query,
          ...(category ? { category } : {}),
          totalMatches,
          ...(needsClarification ? { needsClarification, hint: 'Specify an operation and its target, or answer without a tool.' } : {}),
          returned: items.length,
          truncated: totalMatches > items.length,
          tools: items.map(({ score: _score, ...rest }) => rest)
        }
      })
    }
}
