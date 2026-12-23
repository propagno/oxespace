import type { ConversationThread, ThreadProvider } from '../../../../shared/types/thread'
import type { AgentAccountContext } from '../../../../shared/types/agentAuth'

/**
 * OXE-517: a new conversation waited on the CLI for its models (3.8 s), commands (3.8 s) and account (3.1 s). Shortly
 * after the app opens, each agent's latest conversation reads them once, so the caches (thread-models.ts,
 * thread-commands.ts, native-account.service.ts) already hold them; they then refresh in the background on their own.
 */
export interface CatalogWarmHost {
  list(): Pick<ConversationThread, 'id' | 'provider' | 'workspaceId' | 'updatedAt' | 'archived'>[]
  account(context: AgentAccountContext): Promise<unknown>
  models(id: string): Promise<unknown>
  commands(id: string): Promise<unknown>
}

/** After the app opens, before the person reaches for a new conversation; agents already running are not waited on. */
export const CATALOG_WARM_DELAY_MS = 5_000

/** Reads account, models and commands for the latest conversation of each agent, one agent at a time. */
export async function warmCatalogs(host: CatalogWarmHost, stopped: () => boolean = () => false): Promise<ThreadProvider[]> {
  const latest = new Map<ThreadProvider, { id: string; workspaceId: string; updatedAt: number }>()
  for (const thread of host.list()) {
    if (thread.archived) continue
    const known = latest.get(thread.provider)
    if (!known || thread.updatedAt > known.updatedAt) latest.set(thread.provider, thread)
  }
  const warmed: ThreadProvider[] = []
  for (const [provider, thread] of [...latest].sort(([, a], [, b]) => b.updatedAt - a.updatedAt)) {
    if (stopped()) break
    // Each read keeps its own failure; a CLI that is not installed only skips its agent.
    await Promise.allSettled([host.account({ provider, workspaceId: thread.workspaceId, threadId: thread.id }), host.models(thread.id), host.commands(thread.id)])
    warmed.push(provider)
  }
  return warmed
}

/** Schedules the warm-up once; `cancel` stops it before it starts and between agents. */
export function scheduleCatalogWarm(host: CatalogWarmHost, delayMs = CATALOG_WARM_DELAY_MS): { cancel(): void; done: Promise<ThreadProvider[]> } {
  let cancelled = false, timer: ReturnType<typeof setTimeout> | undefined
  const done = new Promise<ThreadProvider[]>(resolve => {
    timer = setTimeout(() => { void warmCatalogs(host, () => cancelled).catch(() => []).then(resolve) }, delayMs)
    timer.unref?.()
  })
  return { cancel: () => { cancelled = true; clearTimeout(timer) }, done }
}
