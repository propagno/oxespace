import Ajv, { type ValidateFunction } from 'ajv'
import { createHash } from 'node:crypto'
import type { FactoryPlan } from '../../../../shared/types/factory'

export const id = { type: 'string', pattern: '^[a-zA-Z0-9_:.@-]{1,128}$' }
const line = { type: 'string', pattern: '\\S', maxLength: 320 }
const list = (items: object, minItems = 0) => ({ type: 'array', items, minItems, maxItems: 32, uniqueItems: true })
const obj = (properties: Record<string, unknown>, optional: string[] = []) => ({
  type: 'object', properties, additionalProperties: false, required: Object.keys(properties).filter(k => !optional.includes(k))
})
const role = obj({
  id, purpose: line, responsibility: line, inputs: list(line), deliverable: line, acceptance: list(line, 1),
  executor: { enum: ['agent', 'deterministic'] }, agentProfileId: id, provider: { enum: ['claude', 'codex', 'antigravity'] },
  model: id, persona: { type: 'string', pattern: '^personal:[a-z0-9_-]{1,80}$' },
  mode: { enum: ['read', 'isolated-write'] }, skills: list(id), permissions: { enum: [[]] },
  rationale: line, maxAttempts: { type: 'integer', minimum: 1, maximum: 4 },
  timeoutSeconds: { type: 'integer', minimum: 1, maximum: 3600 }, alternatives: list(line)
}, ['agentProfileId', 'provider', 'model', 'persona'])
const node = obj({
  id, check: { enum: ['git-diff', 'npm-test'] }, label: line, roleId: id, dependsOn: list(id), codeDependencies: list(id),
  kind: { enum: ['isolate', 'implement', 'integrate', 'check', 'review', 'gate', 'push', 'pr', 'ci', 'merge'] }
}, ['codeDependencies', 'check'])
export const planSchema = obj({
  title: line, baseRef: { type: 'string', pattern: '^[a-zA-Z0-9_][a-zA-Z0-9_/-]{0,100}$' },
  baseSha: { type: 'string', minLength: 40, pattern: '^[a-f0-9]{40}$' }, mergePolicy: { enum: ['human'] },
  roles: list(role, 1), nodes: list(node, 1)
})
// Discovery needs the schema on every boot. Compile it only for an actual
// plan, then reuse it for subsequent validations on this main process.
let validate: ValidateFunction<FactoryPlan> | undefined
export function ensure(ok: unknown, code: string): asserts ok {
  if (!ok) throw new Error(code)
}
export function digest(value: unknown): string {
  const stable = JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]])) : item)
  return createHash('sha256').update(stable).digest('hex')
}
export function validatePlan(raw: unknown, supports: (profile: string, provider: string, model: string) => boolean): FactoryPlan {
  validate ??= new Ajv({ ownProperties: true }).compile<FactoryPlan>(planSchema)
  ensure(validate(raw) && !/\/\/|\/$/.test(raw.baseRef), 'INVALID_PLAN')
  const roles = new Map(raw.roles.map(r => [r.id, r]))
  const nodes = new Map(raw.nodes.map(n => [n.id, n]))
  ensure(roles.size === raw.roles.length && nodes.size === raw.nodes.length, 'DUPLICATE_ID')
  const authors = new Set<string>()
  for (const r of roles.values()) {
    if (r.executor === 'agent') {
      ensure(r.acceptance.join('\n').length <= 2000, 'ACCEPTANCE_TOO_LONG')
      ensure(r.agentProfileId && r.provider && r.model && supports(r.agentProfileId, r.provider, r.model), 'PROFILE_UNAVAILABLE')
      if (r.mode === 'isolated-write') authors.add(r.agentProfileId)
    } else ensure(!r.persona && !r.agentProfileId && !r.provider && !r.model && r.mode === 'read', 'INVALID_EXECUTOR')
  }
  const seen = new Set<string>()
  const path = new Set<string>()
  function visit(key: string) {
    ensure(!path.has(key), 'CYCLE')
    if (seen.has(key)) return
    const n = nodes.get(key)
    ensure(n && n.codeDependencies?.every(d => n.dependsOn.includes(d)) !== false, 'INVALID_EDGE')
    const r = roles.get(n.roleId)
    ensure(r && (n.kind === 'implement') === (r.mode === 'isolated-write'), 'INVALID_ROLE')
    if (n.kind === 'review') ensure(r.agentProfileId && !authors.has(r.agentProfileId), 'INDEPENDENT_REVIEW_REQUIRED')
    ensure(!n.check || n.kind === 'check', 'INVALID_CHECK')
    if (n.kind === 'check') ensure(r.executor === 'deterministic', 'JOB_REQUIRED')
    path.add(key)
    n.dependsOn.forEach(visit)
    path.delete(key)
    seen.add(key)
  }
  const outputs = raw.nodes.filter(n => n.kind === 'merge')
  ensure(outputs.length === 1, 'OUTPUT_REQUIRED')
  visit(outputs[0].id)
  ensure(seen.size === nodes.size, 'UNREACHABLE_OUTPUT')
  for (const kind of ['isolate', 'integrate', 'push', 'pr', 'ci']) {
    ensure(raw.nodes.filter(n => n.kind === kind).length === 1, 'INVALID_PIPELINE')
  }
  const integration = raw.nodes.find(n => n.kind === 'integrate')!
  const writers = raw.nodes.filter(n => n.kind === 'implement')
  for (const writer of writers) {
    const parents = writer.codeDependencies ?? []
    ensure(parents.length <= 1 && parents.every(id => nodes.get(id)?.kind === 'implement'), 'UNSUPPORTED_CODE_BASE')
  }
  ensure(raw.nodes.every(n => n.kind !== 'isolate' || !n.dependsOn.length), 'ISOLATION_MUST_BE_FIRST')
  ensure(writers.length && writers.every(n => integration.codeDependencies?.includes(n.id) &&
    n.dependsOn.some(d => nodes.get(d)?.kind === 'isolate')), 'INTEGRATION_REQUIRED')
  const gates = raw.nodes.filter(n => n.kind === 'gate')
  ensure(gates.length === 1 && gates[0].dependsOn.length, 'GATE_REQUIRED')
  const required = gates[0].dependsOn.map(d => nodes.get(d)?.kind)
  ensure(required.every(k => k === 'check' || k === 'review') && required.includes('check'), 'INVALID_GATE')
  if (authors.size) ensure(required.includes('review'), 'INDEPENDENT_REVIEW_REQUIRED')
  for (const n of nodes.values()) {
    const before = new Map([['merge', 'ci'], ['ci', 'pr'], ['pr', 'push'], ['push', 'gate']]).get(n.kind)
    if (before) ensure(n.dependsOn.some(d => nodes.get(d)?.kind === before), 'DELIVERY_ORDER')
    if (n.kind === 'review' || n.kind === 'check') ensure(gates[0].dependsOn.includes(n.id) && n.codeDependencies?.length === 1 &&
      n.codeDependencies?.some(d => nodes.get(d)?.kind === 'integrate'), 'CANDIDATE_REQUIRED')
  }
  return { ...raw, roles: raw.roles.map(r => ({ ...r, briefingHash: digest(r) })) }
}
