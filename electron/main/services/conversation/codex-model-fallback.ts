import type { ThreadEvent } from '../../../../shared/types/thread'
import { ThreadAgentError } from './thread-failure'

/** One model of the account's catalog, as the app-server's `model/list` names it. */
export interface CodexCatalogModel { id: string; isDefault: boolean; efforts: string[]; defaultEffort?: string }

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const MODEL_ID = /^[a-z0-9][a-z0-9._:/-]*$/i

/**
 * The account's model catalog, read over the session's own app-server (OXE-519). `null` when it cannot be read within
 * `timeoutMs`: the configured model is then kept, as before. It runs beside `thread/start`, so it adds no round trip.
 */
export async function readCodexCatalog(rpc: { request(method: string, params: unknown, timeoutMs?: number): Promise<unknown> }, timeoutMs = 3_000): Promise<CodexCatalogModel[] | null> {
  const read = async (): Promise<CodexCatalogModel[]> => {
    const models: CodexCatalogModel[] = []
    let cursor: string | undefined
    for (let page = 0; page < 5; page++) {
      const response = record(await rpc.request('model/list', { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) }, timeoutMs))
      for (const item of Array.isArray(response.data) ? response.data : []) {
        const value = record(item), id = String(value.model || value.id || '')
        if (!MODEL_ID.test(id) || value.hidden || models.some(model => model.id === id)) continue
        const efforts = (Array.isArray(value.supportedReasoningEfforts) ? value.supportedReasoningEfforts : []).map(entry => record(entry).reasoningEffort).filter((effort): effort is string => typeof effort === 'string')
        models.push({ id, isDefault: value.isDefault === true, efforts, ...(typeof value.defaultReasoningEffort === 'string' ? { defaultEffort: value.defaultReasoningEffort } : {}) })
      }
      cursor = typeof response.nextCursor === 'string' && response.nextCursor ? response.nextCursor : undefined
      if (!cursor) break
    }
    return models
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([read(), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), timeoutMs) })])
  } catch { return null } finally { clearTimeout(timer) }
}

/**
 * The model to use instead of `model`, or null to keep it. A model the catalog lists is kept, unless the server just
 * refused it (`refused`); otherwise the catalog's default, else its first model. No catalog, or no model at all
 * (the CLI then picks its own), keeps what there is.
 */
export function fallbackModel(model: string, catalog: CodexCatalogModel[] | null, refused = false): CodexCatalogModel | null {
  if (!model || !catalog?.length) return null
  if (!refused && catalog.some(entry => entry.id === model)) return null
  const others = catalog.filter(entry => entry.id !== model)
  return others.find(entry => entry.isDefault) ?? others[0] ?? null
}

/** Whether a refused `turn/start` says its model cannot be used by this account. */
export function refusedForModel(error: unknown): boolean {
  const words = [error instanceof Error ? error.message : String(error), ...(error instanceof ThreadAgentError ? [error.failure.message, error.failure.detail ?? ''] : [])].join(' ')
  return /\bmodel\b[^\n]{0,120}\b(?:not (?:found|supported|available)|does not exist|unavailable|not have access|no access)\b|\b(?:unknown|invalid|unsupported) model\b/i.test(words)
}

/** The one line the conversation shows when its model changed for this reason; it never blocks the turn. */
export function modelFallbackNotice(from: string, to: string, now = Date.now()): Extract<ThreadEvent, { type: 'tool' }> {
  return { type: 'tool', id: `model-fallback:${now}`, name: 'modelFallback', state: 'completed', detail: `${from} is not available on this account; using ${to}`,
    output: `The model ${from} is not in this account's Codex catalog, so this conversation uses ${to}. Pick another model in the model menu.`, startedAt: now, completedAt: now }
}
