import { executionPolicy } from './execution-policy'
import { createHash } from 'node:crypto'
import { MCP_COVERAGE, type McpLevel } from '../../../shared/mcp-coverage'
import type { InternalMcpToolDescriptor } from '../../../shared/types/mcp-internal'
import type { ToolEntry } from './tool-registry'

type Schema = InternalMcpToolDescriptor['inputSchema']
export const resultSchema = {
  type: 'object' as const, properties: { operationId: { type: 'string' }, data: {}, truncated: { type: 'boolean' } },
  required: ['data']
}

const ownership = new Map<string, { domain: string; level: McpLevel }>()
for (const [domain, capability] of Object.entries(MCP_COVERAGE)) {
  if (!('tools' in capability)) continue
  for (const [id, level] of Object.entries(capability.tools)) {
    if (ownership.has(id)) throw new Error('Duplicate capability ' + id)
    ownership.set(id, { domain, level })
  }
}

export interface Route {
  id: string
  domain: string
  level: McpLevel
  input: Schema
  policy: ReturnType<typeof executionPolicy>
  version: number
  event: string
}

export function routesFor(entry: ToolEntry): Route[] {
  const { name, inputSchema } = entry.descriptor
  const keys = entry.actions ? Object.keys(entry.actions) : ['']
  return keys.map(key => {
    const id = key ? name + '#' + key : name
    const action = key ? entry.actions?.[key] : undefined
    const owner = ownership.get(id)
    if (!owner || (action && owner.level !== action.level)) throw new Error('Missing or inconsistent capability ' + id)
    const input: Schema = action ? {
      type: 'object', additionalProperties: false, required: ['action', ...(action.required ?? [])],
      // Existing actions share fields declared by sibling actions. Keep the public
      // union for optional legacy arguments, narrowing the selected action last.
      properties: { ...inputSchema.properties, ...action.properties, action: { type: 'string', enum: [key] } }
    } : inputSchema
    return { id, ...owner, input, policy: executionPolicy(name, owner.domain, owner.level), version: 1, event: 'mcp.' + id.replace('oxespace_', '').replace('#', '.') }
  })
}

export function capabilityRegistry(entries: readonly ToolEntry[]) {
  const routes = new Map<string, Route>()
  const variants = new Map<string, Route>()
  const externalReads = new Set<string>()
  const retryable = new Set<string>()
  for (const entry of entries) {
    const name = entry.descriptor.name
    const group = routesFor(entry)
    for (const route of group) {
      if (routes.has(route.id)) throw new Error('Duplicate tool route ' + route.id)
      routes.set(route.id, route)
      if (route.policy.external) externalReads.add(name)
      // Older single-handler tools multiplex a finite enum. Keep the parent
      // binding for omitted defaults and validate explicit verbs separately.
      const verbs = (route.input.properties.action as { enum?: unknown[] } | undefined)?.enum
      if (!entry.actions && verbs) for (const verb of verbs) {
        if (typeof verb !== 'string') throw new Error('Invalid action in ' + name)
        const id = name + '#' + verb
        if (variants.has(id)) throw new Error('Duplicate action ' + id)
        variants.set(id, {
          ...route, id, event: route.event + '.' + verb,
          input: { ...route.input, required: [...new Set([...(route.input.required ?? []), 'action'])],
            properties: { ...route.input.properties, action: { type: 'string', enum: [verb] } } }
        })
      }
    }
    // Reads that advance a cursor, wait, request consent or consume a message are not replay-safe.
    if (group.every(route => route.policy.replay)) retryable.add(name)
  }
  const revision = createHash('sha256').update(JSON.stringify(entries.map(t => t.descriptor))).digest('hex')
  return {
    revision, routes, variants, retryable, externalReads,
    resolve(entry: ToolEntry, input: unknown) {
      const action = (input as { action?: unknown } | null)?.action
      const name = entry.descriptor.name
      if (typeof action === 'string' && variants.has(name + '#' + action)) return variants.get(name + '#' + action)
      return routes.get(entry.actions ? name + '#' + (typeof action === 'string' ? action : '') : name)
    },
    list(names: ReadonlySet<string> | undefined, allowed: (name: string) => boolean, ifNoneMatch?: string) {
      const tools = entries.filter(({ descriptor: d }) => (!names || names.has(d.name)) && allowed(d.name)).map(t => t.descriptor)
      const keys = tools.map(t => t.name)
      const etag = createHash('sha256').update(revision).update(JSON.stringify(keys)).digest('hex')
      const result = etag === ifNoneMatch ? { etag, notModified: true } : { etag, tools, retryable: keys.filter(k => retryable.has(k)) }
      return { count: keys.length, result }
    }
  }
}
