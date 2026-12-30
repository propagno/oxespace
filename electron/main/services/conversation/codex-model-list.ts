import type { ThreadModelCatalog } from '../../../../shared/types/thread'
import type { AgentRpcPeer } from './rpc-peer'

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}

export async function* codexCatalogPages(
  rpc: Pick<AgentRpcPeer, 'request'>, method: string, params: Record<string, unknown>,
  timeoutMs: number, active: () => boolean
) {
  const seen = new Set<string>()
  const deadline = Date.now() + timeoutMs
  let cursor: string | undefined
  let total = 0
  do {
    const remaining = deadline - Date.now()
    if (!active() || remaining <= 0 || seen.size >= 32) throw Error('Catalog discovery incomplete')
    const response = object(await rpc.request(method, { ...params, ...(cursor ? { cursor } : {}) }, remaining))
    if (!active() || !Array.isArray(response.data)) throw Error('Invalid provider catalog')
    total += response.data.length
    if (total > 3200) throw Error('Provider catalog exceeds limit')
    if (response.nextCursor != null && typeof response.nextCursor !== 'string') throw Error('Invalid catalog pagination')
    cursor = typeof response.nextCursor === 'string' ? response.nextCursor : undefined
    if (cursor && (seen.has(cursor) || cursor.length > 8192)) throw Error('Invalid catalog pagination')
    if (cursor) seen.add(cursor)
    yield response.data
  } while (cursor)
}

// Never make a fallback or eligibility decision from only the first page.
export async function codexModelPages(rpc: Pick<AgentRpcPeer, 'request'>, timeoutMs = 8000, active = () => true) {
  const models: Record<string, unknown>[] = []
  for await (const page of codexCatalogPages(rpc, 'model/list', { limit: 100, includeHidden: false }, timeoutMs, active)) {
    for (const item of page) {
      const value = object(item)
      if (!value.hidden) models.push(value)
    }
  }
  return models
}

/** The only operation borrowed by discovery from a live, idle conversation. */
export async function listCodexModels(rpc: Pick<AgentRpcPeer, 'request'>): Promise<ThreadModelCatalog> {
  const models: ThreadModelCatalog['models'] = []
  for (const item of await codexModelPages(rpc)) {
    if (models.length >= 500) break
    const value = object(item), id = String(value.model || value.id || '')
    if (!/^[a-z0-9][a-z0-9._:/-]*$/i.test(id) || value.hidden || models.some(model => model.id === id)) continue
    models.push({ id, label: String(value.displayName || id).slice(0, 120), description: String(value.description || '').slice(0, 500),
      efforts: (Array.isArray(value.supportedReasoningEfforts) ? value.supportedReasoningEfforts : []).map(entry => object(entry).reasoningEffort).filter((effort): effort is string => typeof effort === 'string' && /^[a-z0-9_-]+$/i.test(effort)),
      defaultEffort: typeof value.defaultReasoningEffort === 'string' ? value.defaultReasoningEffort : undefined, isDefault: value.isDefault === true })
  }
  const defaultModel = models.find(model => model.isDefault)
  return { models, defaultModel: defaultModel?.id, defaultEffort: defaultModel?.defaultEffort }
}
