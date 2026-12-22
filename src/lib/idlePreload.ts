/**
 * Warms up, while the window is idle after its first paint, only what the next click is most likely to need:
 * Settings, the status bar's usage chip and the overlays a key opens (small, always) and the chunks of the view the person used most recently. The view is preloaded only on a
 * machine that reports at least 8 GB (`navigator.deviceMemory`; when it is missing, the view is not preloaded), is not
 * on battery, and whose renderer heap is at most 70% used; each of those APIs may be missing or throw.
 *
 * Loaded on its own (src/components/Navigation/ModeViews.tsx imports it at idle, or when the person switches views),
 * so none of it is in the boot bundle. The chunks it loads are the ones the views render from (src/lib/chunk.ts), so
 * a preloaded view opens without suspending.
 */
import { memoryPressure } from './memoryPressure'
import { windowWork } from './windowWork'
import type { Chunk } from './chunk'
import { scheduleIdle } from './preloadSchedule'
import { readThreadListCache } from '../store/threadListCache'

export type PreloadTarget = 'thread' | 'data' | 'settings'
export type ViewSkip = 'no-recent-view' | 'device-memory-unknown' | 'low-device-memory' | 'high-memory-use' | 'on-battery' | 'code-session'

interface BatteryLike { charging?: boolean }
export interface PreloadEnvironment {
  navigator?: { deviceMemory?: number; getBattery?: () => Promise<BatteryLike> }
  performance?: { memory?: { usedJSHeapSize?: number; jsHeapSizeLimit?: number } }
}

const RECENT_VIEW = 'oxe.recent-view'
const PRELOAD = 'oxe.preload'

/** Remembers the view the person just opened, so the next start can warm its chunk up. */
export function rememberView(view: string): void {
  try { localStorage.setItem(RECENT_VIEW, view) } catch { /* storage blocked: nothing preloaded next time */ }
}

export function recentView(): string | null {
  try { return localStorage.getItem(RECENT_VIEW) } catch { return null }
}

/** `localStorage['oxe.preload'] = 'off'` turns the idle preload off (measuring its memory cost, a slow machine). */
export function preloadDisabled(): boolean {
  try { return localStorage.getItem(PRELOAD) === 'off' } catch { return false }
}

/** `navigator.deviceMemory` is rounded and capped at 8 GB: only its top value preloads a view. */
export const VIEW_PRELOAD_MIN_MEMORY_GB = 8
/** Share of the renderer's heap limit above which the preload would only add pressure. */
export const HIGH_HEAP_USE = 0.7

const LOADERS: Record<PreloadTarget, (cancelled: () => boolean) => Promise<unknown>> = {
  thread: () => import('../components/Navigation/ModeViews').then(m => m.VIEW_CHUNKS.thread.load()),
  data: () => import('../components/Navigation/ModeViews').then(m => m.VIEW_CHUNKS.data.load()),
  // With Settings, the usage chip OxeChat's status bar shows: loaded at its first switch it cost the cold first
  // content ~40 ms (F7.3); loaded here it renders at once (lazyFrom). And the overlays a key opens (OXE-498).
  settings: async cancelled => {
    // Preserve the first-use path. Only the speculative work is staggered.
    const stages = [
      () => import('../components/Settings/SettingsHost').then(m => m.preloadSettings()),
      () => import('../components/Workspace/usageChunk').then(m => m.USAGE_CHUNK.load())
    ]
    for (const load of stages) {
      if (cancelled() || memoryPressure() !== 'normal') return
      await windowWork.schedule('idle', async () => cancelled() ? undefined : load()).catch(() => undefined)
    }
    if (cancelled() || memoryPressure() !== 'normal') return
    const { OVERLAY_CHUNKS } = await import('../app/overlayChunks')
    await preloadOverlays(Object.values(OVERLAY_CHUNKS), undefined, cancelled)
  }
}

/**
 * OXE-498 · Loads the overlays' chunks (command bar, command menu, Usage & limits) one per idle slot, so their first
 * opening renders at once and a heavy window never loads them all in one task. A chunk that fails is left to load on
 * first use (chunk() lets it try again).
 */
export async function preloadOverlays(sources: ReadonlyArray<Chunk<unknown>>, idle: (task: () => void) => void = task => { scheduleIdle(task, 1_000) }, cancelled: () => boolean = () => false): Promise<void> {
  for (const source of sources) {
    await new Promise<void>(resolve => idle(resolve))
    if (cancelled() || memoryPressure() !== 'normal') return
    await source.load().catch(() => undefined)
  }
}

/** The most recent view, when it is one that loads lazily (Code is in the boot bundle). */
export function lazyView(recent: string | null): Exclude<PreloadTarget, 'settings'> | null {
  // A fresh profile (no view stored yet) warms OxeChat's Thread view, the one a first start most likely opens
  // (OXE-58 T2'); the machine checks still apply to it.
  if (recent === null || recent === 'agents') return 'thread'
  return recent === 'thread' || recent === 'data' ? recent : null
}

/** Why the most recent view's chunks should not be preloaded on this machine right now, or null when they may. */
export async function viewSkipReason(env: PreloadEnvironment): Promise<Exclude<ViewSkip, 'no-recent-view'> | null> {
  try {
    const memory = env.navigator?.deviceMemory
    if (typeof memory !== 'number') return 'device-memory-unknown'
    if (memory < VIEW_PRELOAD_MIN_MEMORY_GB) return 'low-device-memory'
  } catch { return 'device-memory-unknown' }
  try {
    const heap = env.performance?.memory
    if (heap?.usedJSHeapSize && heap.jsHeapSizeLimit && heap.usedJSHeapSize / heap.jsHeapSizeLimit > HIGH_HEAP_USE) return 'high-memory-use'
  } catch { /* not readable */ }
  try {
    if (typeof env.navigator?.getBattery === 'function') {
      const battery = await env.navigator.getBattery()
      if (battery?.charging === false) return 'on-battery'
    }
  } catch { /* no battery API or refused */ }
  return null
}

/**
 * OXE-551: someone who keeps conversations opens OxeChat from OxeCode, often first thing after the app opens. With OxeCode
 * the most recent view, nothing warmed OxeChat, and that first switch loaded and compiled its chunks in the click. The
 * paint-only list copy (src/store/threadListCache.ts) says whether there are conversations without asking main.
 */
export function keepsConversations(storage?: Storage | null): boolean {
  return (readThreadListCache(storage)?.threads.length ?? 0) > 0
}

/** What to preload: Settings, and the most recent view first when this machine allows it. */
export async function preloadTargets(recent: string | null, env: PreloadEnvironment, storage?: Storage | null): Promise<{ targets: PreloadTarget[]; viewSkipped: ViewSkip | null }> {
  const view = lazyView(recent) ?? (recent === 'code' && keepsConversations(storage) ? 'thread' : null)
  const viewSkipped = view ? await viewSkipReason(env) : 'no-recent-view'
  return { targets: view && !viewSkipped ? [view, 'settings'] : ['settings'], viewSkipped }
}

const mark = (name: string): void => { try { performance.mark(name) } catch { /* timeline unavailable */ } }

/**
 * Unless switched off, loads the targets one after another, checking `cancelled` before each, and leaves marks on the
 * timeline: `oxe:preload:<what loaded>`, and `oxe:preload:view-skipped:<why>` when the view was left out.
 */
export async function runIdlePreload(cancelled: () => boolean, options: {
  recent?: string | null; env?: PreloadEnvironment; loaders?: Partial<Record<PreloadTarget, () => Promise<unknown>>>
  /** A workspace is open in OxeCode at idle (default: read from the workspace store). */
  codeSession?: boolean
} = {}): Promise<PreloadTarget[]> {
  // The performance journal's window half starts here, at idle after the first screen, and not from the boot bundle
  // (OXE-56): its observers read the start's frames back (buffered), and its import costs the entry nothing. It starts
  // even when the preload is switched off.
  void import('./perfJournal').then(module => module.startPerfJournal()).catch(() => undefined)
  if (preloadDisabled()) { mark('oxe:preload:off'); return [] }
  const recent = options.recent === undefined ? recentView() : options.recent
  const env = options.env ?? { navigator: navigator as PreloadEnvironment['navigator'], performance: performance as PreloadEnvironment['performance'] }
  // OXE-572: a profile with no view stored warms OxeChat for a first start (OXE-58 T2'); a session that opened with a
  // workspace in OxeCode is not one. There the Thread chunk cost ~7 MB of renderer memory for a view nobody had asked
  // for (memory-footprint "code only", Windows, CI 46324191807), so it loads when OxeChat is first opened instead.
  const codeSession = recent === null && (options.codeSession ?? await hasOpenWorkspace())
  const { targets, viewSkipped } = codeSession ? { targets: ['settings'] as PreloadTarget[], viewSkipped: 'code-session' as ViewSkip } : await preloadTargets(recent, env)
  if (viewSkipped) mark(`oxe:preload:view-skipped:${viewSkipped}`)
  const loaded: PreloadTarget[] = []
  for (const target of targets) {
    if (cancelled()) break
    if (memoryPressure() !== 'normal') { mark('oxe:preload:memory-pressure'); break }
    await (options.loaders?.[target] ?? LOADERS[target])(cancelled).catch(() => undefined)
    loaded.push(target)
  }
  mark(`oxe:preload:${loaded.join(',') || 'none'}`)
  return loaded
}

const WORKSPACES_WAIT_MS = 5_000

/**
 * OXE-572: whether the session opened with a workspace with panes (OxeCode in use), read lazily so the boot path
 * carries no store. Only what the start-up read from disk counts: a workspace the first-run wizard created meanwhile
 * is a first start, which still warms OxeChat (the release gate's Linux cold OxeChat, CI 46338199401).
 */
async function hasOpenWorkspace(): Promise<boolean> {
  try {
    const { useWorkspaceStore, workspacesLoadedFromDisk } = await import('../store/workspace.store')
    // The saved workspaces may still be on their way at idle: wait for them (bounded) rather than guess from none.
    if (useWorkspaceStore.getState().isLoading) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => { stop(); resolve() }, WORKSPACES_WAIT_MS)
        const stop = useWorkspaceStore.subscribe(state => { if (!state.isLoading) { clearTimeout(timer); stop(); resolve() } })
      })
    }
    return (workspacesLoadedFromDisk() ?? []).some(workspace => workspace.panes.length > 0)
  } catch {
    return false
  }
}
