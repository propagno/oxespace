import type { AgentConversationAdapter, ThreadSnapshot, ThreadContextCategory, ThreadContextReport } from '../../../../shared/types/thread'

const MAX_CATEGORIES = 32
const MAX_NAME = 64
const KINDS = new Set<ThreadContextCategory['kind']>(['used', 'deferred', 'buffer', 'free'])

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** Claude `get_context_usage` response. A report that proves nothing (no window, no usage) is dropped. */
export function normalizeClaudeContext(raw: unknown, now = Date.now()): ThreadContextReport | null {
  const value = record(raw)
  const windowTokens = count(value.rawMaxTokens) ?? count(value.maxTokens)
  const usedTokens = count(value.totalTokens)
  if (!windowTokens || usedTokens === null) return null
  const categories: ThreadContextCategory[] = []
  for (const item of Array.isArray(value.categories) ? value.categories : []) {
    const category = record(item), tokens = count(category.tokens)
    const name = typeof category.name === 'string' ? category.name.trim().slice(0, MAX_NAME) : ''
    if (!name || tokens === null || categories.length >= MAX_CATEGORIES) continue
    const kind = KINDS.has(category.kind as ThreadContextCategory['kind']) ? category.kind as ThreadContextCategory['kind'] : category.isDeferred === true ? 'deferred' : 'used'
    categories.push({ name, tokens, kind })
  }
  const buffer = categories.find(category => category.kind === 'buffer')
  return {
    ...(typeof value.model === 'string' && value.model ? { model: value.model.slice(0, 120) } : {}),
    usedTokens, windowTokens,
    percentage: Math.min(100, Math.round(usedTokens / windowTokens * 100)),
    ...(buffer && buffer.tokens < windowTokens ? { autoCompactAtTokens: windowTokens - buffer.tokens } : {}),
    categories, capturedAt: now, source: 'claude-control'
  }
}

/** Codex `thread/tokenUsage/updated`. `last` is what the next request carries, so it is the context size. */
export function normalizeCodexTokenUsage(raw: unknown, model: string | undefined, now = Date.now()): ThreadContextReport | null {
  const value = record(raw)
  const windowTokens = count(value.modelContextWindow)
  const usedTokens = count(record(value.last).totalTokens)
  if (!windowTokens || usedTokens === null) return null
  return { ...(model ? { model } : {}), usedTokens, windowTokens, percentage: Math.min(100, Math.round(usedTokens / windowTokens * 100)), categories: [], capturedAt: now, source: 'codex-token-usage' }
}

export function persistContext(report: ThreadContextReport, read: () => ThreadSnapshot,
  save: (snapshot: ThreadSnapshot, options: { eventsFrom: number }) => void): void {
  try {
    const snapshot = read()
    snapshot.thread.contextReport = report
    save(snapshot, { eventsFrom: snapshot.events.length })
  } catch { /* Thread may have been deleted while the provider was reporting. */ }
}

type ContextAdapter = Pick<AgentConversationAdapter, 'contextUsage'>
interface ContextHost {
  wait?: Promise<void>
  current(): boolean
  busy(): boolean
  previous(): ThreadContextReport | null
  store(report: ThreadContextReport): void
}

/** A completed turn is visible before its Git checkpoint settles. Join that
 * operation and share the first idle read between the UI and automatic refresh. */
export class ContextReads {
  private readonly pending = new WeakMap<ContextAdapter, Promise<ThreadContextReport | null>>()

  invalidate(adapter?: ContextAdapter): void {
    if (adapter) this.pending.delete(adapter)
  }

  async read(adapter: ContextAdapter | undefined, host: ContextHost): Promise<ThreadContextReport | null> {
    if (adapter?.contextUsage && host.wait) await host.wait
    if (!host.current()) return null
    if (!adapter?.contextUsage || host.busy()) return host.previous()
    const pending = this.pending.get(adapter)
    if (pending) return pending
    const read: Promise<ThreadContextReport | null> = adapter.contextUsage().catch(() => null).then(report => {
      if (this.pending.get(adapter) !== read || !host.current()) return null
      if (!report || host.busy()) return host.previous()
      host.store(report)
      return report
    }).finally(() => {
      if (this.pending.get(adapter) === read) this.pending.delete(adapter)
    })
    this.pending.set(adapter, read)
    return read
  }
}
