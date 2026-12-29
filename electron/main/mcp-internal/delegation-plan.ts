import type { DelegationInput } from '../../../shared/types/delegation'
import { validateDelegationInput } from '../services/delegation/delegation-helpers'

/** Resolve forward references before starting any work. A dependency outside
 * this batch must be an existing task in the caller's scope. */
export function orderDelegationPlan(raw: Record<string, unknown>[], planKey: string, title: string,
  profile: string, surface: 'thread' | 'terminal') {
  if (!raw.length || raw.length > 12) throw Error('Invalid delegation plan size')
  const keys = new Set<string>()
  const requests = new Set<string>()
  const items = raw.map((item, index) => {
    const key = typeof item?.key === 'string' ? item.key.trim() : ''
    const requestKey = `${planKey}:${key}`.slice(0, 64)
    if (!key || keys.has(key) || requests.has(requestKey)) throw Error('Invalid or duplicate delegation plan key')
    keys.add(key)
    requests.add(requestKey)
    const objective = typeof item.title === 'string' ? item.title.trim() : ''
    const input: DelegationInput = {
      key: requestKey, schemaVersion: 2, surface, objective,
      codeDependencies: item.codeDependencies as string[] | undefined,
      handoff: typeof item.prompt === 'string' ? item.prompt.trim() : '',
      acceptance: `Complete "${objective}" (${title}).`,
      agentProfileId: typeof item.agentProfileId === 'string' && item.agentProfileId.trim() ? item.agentProfileId.trim() : profile
    }
    const deps = item.dependsOn === undefined ? [] : item.dependsOn as string[]
    validateDelegationInput({ ...input, dependsOn: deps })
    return { key, index, input, deps }
  })
  const remaining = new Map(items.map(item => [item.key, item]))
  const ordered: typeof items = []
  while (remaining.size) {
    const next = items.find(item => remaining.has(item.key) && item.deps.every(dep => !remaining.has(dep)))
    if (!next) throw Error('Cyclic delegation dependencies')
    ordered.push(next)
    remaining.delete(next.key)
  }
  return ordered
}
