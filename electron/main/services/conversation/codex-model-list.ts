import type { ThreadModelCatalog } from '../../../../shared/types/thread'
import type { AgentRpcPeer } from './rpc-peer'

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}

/** The only operation borrowed by discovery from a live, idle conversation. */
export async function listCodexModels(rpc: Pick<AgentRpcPeer, 'request'>): Promise<ThreadModelCatalog> {
  const models: ThreadModelCatalog['models'] = []
  let cursor: string | undefined
  const cursors = new Set<string>()
  do {
    const response = object(await rpc.request('model/list', { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) }, 8000))
    for (const item of Array.isArray(response.data) ? response.data : []) {
      if (models.length >= 500) break
      const value = object(item), id = String(value.model || value.id || '')
      if (!/^[a-z0-9][a-z0-9._:/-]*$/i.test(id) || value.hidden || models.some(model => model.id === id)) continue
      models.push({ id, label: String(value.displayName || id).slice(0, 120), description: String(value.description || '').slice(0, 500),
        efforts: (Array.isArray(value.supportedReasoningEfforts) ? value.supportedReasoningEfforts : []).map(entry => object(entry).reasoningEffort).filter((effort): effort is string => typeof effort === 'string' && /^[a-z0-9_-]+$/i.test(effort)),
        defaultEffort: typeof value.defaultReasoningEffort === 'string' ? value.defaultReasoningEffort : undefined, isDefault: value.isDefault === true })
    }
    cursor = typeof response.nextCursor === 'string' ? response.nextCursor : undefined
    if (cursor && cursors.has(cursor)) throw Error('Invalid model catalog pagination')
    if (cursor) cursors.add(cursor)
  } while (cursor && models.length < 500 && cursors.size < 10)
  const defaultModel = models.find(model => model.isDefault)
  return { models, defaultModel: defaultModel?.id, defaultEffort: defaultModel?.defaultEffort }
}
