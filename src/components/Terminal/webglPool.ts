import type { Terminal } from '@xterm/xterm'
import type { WebglAddon } from '@xterm/addon-webgl'
import { safeClearTextureAtlas } from './terminalSmoothScroll'
import { loadWebglAddon, loadedWebglAddon, supportsWebgl2 } from './webglAddonLoader'
import { MAX_WEBGL_CONTEXTS } from './webglBudget'

/**
 * OXE-451 · Maximum number of recently used terminal panes kept warm with live
 * WebGL2 contexts and unparked IPC sessions across workspace switches.
 * Strictly below MAX_WEBGL_CONTEXTS (14) so Chromium never drops active contexts.
 */
export const WARM_WEBGL_POOL_SIZE = 8

/**
 * OXE-451 · Idle TTL before a hidden warm pane releases its WebGL2 context and
 * parks its IPC subscription to reclaim GPU memory.
 */
export const WARM_HIDDEN_IDLE_MS = 60_000

// Browsers cap WebGL contexts per tab (Chrome: 16). Track active contexts across
// all mounted TerminalViews so we never exceed MAX_WEBGL_CONTEXTS (14).
let activeWebglContexts = 0

export function getActiveWebglContextCount(): number {
  return activeWebglContexts
}

export interface WarmWebglPoolOptions {
  maxWarm?: number
  idleMs?: number
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void
}

export interface WarmWebglPool {
  touchVisible(paneId: string, onEvict: () => void): void
  markHidden(paneId: string, onEvict: () => void): boolean
  evictOldestHidden(): boolean
  /** OXE-494 · Releases every hidden warm pane (leaving OxeCode); visible panes stay. Returns how many were evicted. */
  evictAllHidden(): number
  remove(paneId: string): void
  has(paneId: string): boolean
  size(): number
  dispose(): void
}

interface PoolEntry {
  paneId: string
  visible: boolean
  onEvict: () => void
  idleTimer: ReturnType<typeof setTimeout> | null
}

export function createWarmWebglPool(options: WarmWebglPoolOptions = {}): WarmWebglPool {
  const maxWarm = Math.max(0, options.maxWarm ?? WARM_WEBGL_POOL_SIZE)
  const idleMs = options.idleMs ?? WARM_HIDDEN_IDLE_MS
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer = options.clearTimer ?? ((id: ReturnType<typeof setTimeout>) => clearTimeout(id))

  // Map preserves insertion order: LRU at the front, MRU at the back.
  const entries = new Map<string, PoolEntry>()

  const clearIdle = (entry: PoolEntry): void => {
    if (entry.idleTimer !== null) {
      clearTimer(entry.idleTimer)
      entry.idleTimer = null
    }
  }

  const evictEntry = (paneId: string): boolean => {
    const entry = entries.get(paneId)
    if (!entry) return false
    clearIdle(entry)
    entries.delete(paneId)
    entry.onEvict()
    return true
  }

  const evictOldestHidden = (): boolean => {
    for (const entry of entries.values()) {
      if (!entry.visible) {
        return evictEntry(entry.paneId)
      }
    }
    return false
  }

  const evictAllHidden = (): number => {
    const hidden = [...entries.values()].filter(entry => !entry.visible).map(entry => entry.paneId)
    let evicted = 0
    for (const paneId of hidden) if (evictEntry(paneId)) evicted++
    return evicted
  }

  const evictToBudget = (): void => {
    while (entries.size > maxWarm) {
      if (!evictOldestHidden()) break
    }
  }

  const touchVisible = (paneId: string, onEvict: () => void): void => {
    const existing = entries.get(paneId)
    if (existing) {
      clearIdle(existing)
      entries.delete(paneId)
    }
    entries.set(paneId, { paneId, visible: true, onEvict, idleTimer: null })
    evictToBudget()
  }

  const markHidden = (paneId: string, onEvict: () => void): boolean => {
    if (maxWarm <= 0) {
      remove(paneId)
      return false
    }
    let entry = entries.get(paneId)
    if (entry) {
      clearIdle(entry)
      entry.visible = false
      entry.onEvict = onEvict
    } else {
      entry = { paneId, visible: false, onEvict, idleTimer: null }
      entries.set(paneId, entry)
    }
    evictToBudget()
    // If evicting to budget already evicted this entry, its onEvict() callback ran.
    if (!entries.has(paneId)) return true
    if (idleMs > 0 && Number.isFinite(idleMs)) {
      entry.idleTimer = setTimer(() => {
        if (entry) entry.idleTimer = null
        evictEntry(paneId)
      }, idleMs)
    }
    return true
  }

  const remove = (paneId: string): void => {
    const entry = entries.get(paneId)
    if (!entry) return
    clearIdle(entry)
    entries.delete(paneId)
  }

  const dispose = (): void => {
    for (const entry of entries.values()) clearIdle(entry)
    entries.clear()
  }

  return {
    touchVisible,
    markHidden,
    evictOldestHidden,
    evictAllHidden,
    remove,
    has: (paneId: string) => entries.has(paneId),
    size: () => entries.size,
    dispose
  }
}

/**
 * OXE-504 · One WebGL context is created per task. A context costs getContext, the shaders and the glyph atlas: tens of
 * ms each on a software GL (CI). The panes that ask together (a workspace's panes when the addon's chunk arrives at
 * boot, when they mount, or when OxeCode shows them again) used to create every context in one task: 136–197 ms long
 * tasks. The first request of a task runs at once; each other one runs in a task of its own after it, so input and
 * frames go between them. A slot left taken by a timer that never ran (a test's fake clock) frees itself after 1 s.
 */
const creationQueue: Array<() => void> = []
let slotTakenAt: number | null = null
const SLOT_STALE_MS = 1_000

function releaseCreationSlot(): void {
  slotTakenAt = null
  const next = creationQueue.shift()
  if (next) runWebglCreation(next)
}

export function runWebglCreation(create: () => void): void {
  if (slotTakenAt !== null && performance.now() - slotTakenAt < SLOT_STALE_MS) {
    creationQueue.push(create)
    return
  }
  slotTakenAt = performance.now()
  setTimeout(releaseCreationSlot, 0)
  create()
}

/**
 * OXE-504 · Contexts asked for when OxeCode comes back from another view: the panes show xterm's DOM renderer at once,
 * and each one upgrades to WebGL at an idle moment of its own (requestIdleCallback, 500 ms at the latest), so the switch
 * paints first and no frame carries more than one context.
 */
const idleCreationQueue: Array<() => void> = []
let idleDrainScheduled = false

function drainIdleCreation(): void {
  idleDrainScheduled = false
  const next = idleCreationQueue.shift()
  if (next) next()
  if (idleCreationQueue.length > 0) scheduleIdleCreation()
}

function scheduleIdleCreation(first = false): void {
  if (idleDrainScheduled) return
  idleDrainScheduled = true
  const idle = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback
  const ask = (): void => { if (idle) idle(drainIdleCreation, { timeout: 500 }); else setTimeout(drainIdleCreation, 16) }
  // The first one also lets the switch paint its first frames (an idle period can come between them).
  if (first) setTimeout(ask, SWITCH_SETTLE_MS)
  else ask()
}

export function runWebglCreationAtIdle(create: () => void): void {
  idleCreationQueue.push(create)
  scheduleIdleCreation(idleCreationQueue.length === 1)
}

/**
 * OXE-494 · Leaving OxeCode releases the hidden panes' WebGL contexts, but not inside the switch itself: disposing
 * four contexts and parking their sessions in the visibility callback competed with the first paint of OxeChat
 * (perceived-perf "OxeChat warm first content" rose from ~21 to 56–59 ms against a 50 ms limit). The release runs once
 * the renderer is idle (or after LEAVE_CODE_RELEASE_MAX_MS), and only if the user is still outside OxeCode.
 */
export const LEAVE_CODE_RELEASE_MAX_MS = 1_500

const pendingLeaveRelease = new WeakMap<WarmWebglPool, () => void>()

export interface LeaveCodeReleaseOptions {
  requestIdle?: (fn: () => void, timeoutMs: number) => () => void
}

/** OXE-504 · The release, like the return's contexts, waits until the switch has painted its first frames. */
const SWITCH_SETTLE_MS = 250

function defaultRequestIdle(fn: () => void, timeoutMs: number): () => void {
  const idle = globalThis as { requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void }
  if (typeof idle.requestIdleCallback === 'function') {
    let id: number | null = null
    const settle = setTimeout(() => { id = idle.requestIdleCallback!(() => fn(), { timeout: Math.max(0, timeoutMs - SWITCH_SETTLE_MS) }) }, SWITCH_SETTLE_MS)
    return () => { clearTimeout(settle); if (id !== null) idle.cancelIdleCallback?.(id) }
  }
  const id = setTimeout(fn, Math.min(timeoutMs, 300))
  return () => clearTimeout(id)
}

export function scheduleReleaseOutsideCode(pool: WarmWebglPool, isCodeShown: () => boolean, options: LeaveCodeReleaseOptions = {}): void {
  if (pendingLeaveRelease.has(pool)) return
  const requestIdle = options.requestIdle ?? defaultRequestIdle
  const cancel = requestIdle(() => {
    pendingLeaveRelease.delete(pool)
    if (!isCodeShown()) pool.evictAllHidden()
  }, LEAVE_CODE_RELEASE_MAX_MS)
  pendingLeaveRelease.set(pool, cancel)
}

/** Shared application-wide warm WebGL2 LRU pool used by production TerminalPane hosts. */
export const sharedWarmWebglPool = createWarmWebglPool()

export interface TerminalWebglControllerOptions {
  terminal: Terminal
  isDisposed: () => boolean
  isHidden: () => boolean
  warmPool?: WarmWebglPool
  onContextLost?: () => void
  /** OXE-484 · Notified when the WebGL renderer activates (true) or falls back/releases to DOM (false). */
  onWebglStateChange?: (active: boolean) => void
}

export interface TerminalWebglController {
  /** `afterPaint`: the context waits for the window to be idle, one per idle moment (OXE-504, back in OxeCode). */
  load(afterPaint?: boolean): void
  release(): void
  hasAddon(): boolean
}

/**
 * Manages the per-pane @xterm/addon-webgl lifecycle, preflighting WebGL2,
 * tracking global activeWebglContexts <= MAX_WEBGL_CONTEXTS, reclaiming slots
 * from hidden warm panes before falling back to DOM, and recovering from async
 * WebGL context loss.
 */
export function createTerminalWebglController(options: TerminalWebglControllerOptions): TerminalWebglController {
  let webglAddon: WebglAddon | null = null
  let webglContextCounted = false
  /** A creation is waiting for its task (runWebglCreation). */
  let queued = false

  const release = (): void => {
    const addon = webglAddon
    webglAddon = null
    try { addon?.dispose() } catch { /* already torn down */ }
    if (webglContextCounted) {
      activeWebglContexts--
      webglContextCounted = false
    }
    if (addon) options.onWebglStateChange?.(false)
  }

  /** Creates the addon now; its context counts against MAX_WEBGL_CONTEXTS from here. */
  const create = (): void => {
    queued = false
    if (webglAddon || options.isDisposed() || options.isHidden()) return
    while (activeWebglContexts >= MAX_WEBGL_CONTEXTS && options.warmPool?.evictOldestHidden()) {
      // Reclaim a GPU context slot from the oldest hidden warm pane before degrading to DOM.
    }
    if (activeWebglContexts >= MAX_WEBGL_CONTEXTS) {
      console.warn(`[OXESpace] WebGL context limit reached (${MAX_WEBGL_CONTEXTS}), using DOM renderer`)
      options.onWebglStateChange?.(false)
      return
    }
    try {
      const WebglAddonClass = loadedWebglAddon()!
      const addon = new WebglAddonClass()
      addon.onContextLoss(() => {
        try { addon.dispose() } catch { /* already torn down */ }
        if (webglAddon === addon) {
          webglAddon = null
          if (webglContextCounted) {
            activeWebglContexts--
            webglContextCounted = false
          }
          options.onWebglStateChange?.(false)
          options.onContextLost?.()
          setTimeout(() => {
            try {
              if (!options.isDisposed()) {
                options.terminal.options.theme = { ...(options.terminal.options.theme ?? {}) }
                safeClearTextureAtlas(options.terminal)
                options.terminal.refresh(0, options.terminal.rows - 1)
              }
            } catch { /* ignore if already unmounted */ }
          }, 50)
        }
      })
      options.terminal.loadAddon(addon)
      webglAddon = addon
      activeWebglContexts++
      webglContextCounted = true
      safeClearTextureAtlas(options.terminal)
      options.onWebglStateChange?.(true)
    } catch (err) {
      console.warn('[OXESpace] WebGL renderer unavailable, using DOM renderer', err)
      webglAddon = null
      options.onWebglStateChange?.(false)
    }
  }

  const load = (afterPaint = false): void => {
    if (webglAddon || queued) return
    while (activeWebglContexts >= MAX_WEBGL_CONTEXTS && options.warmPool?.evictOldestHidden()) {
      // Reclaim a GPU context slot from the oldest hidden warm pane before degrading to DOM.
    }
    if (activeWebglContexts >= MAX_WEBGL_CONTEXTS) {
      console.warn(`[OXESpace] WebGL context limit reached (${MAX_WEBGL_CONTEXTS}), using DOM renderer`)
      options.onWebglStateChange?.(false)
      return
    }
    if (supportsWebgl2() && !loadedWebglAddon()) {
      loadWebglAddon()
        .then(() => {
          if (options.isDisposed() || options.isHidden() || webglAddon) return
          load()
          try { options.terminal.refresh(0, options.terminal.rows - 1) } catch { /* disposed */ }
        })
        .catch((err: unknown) => {
          console.warn('[OXESpace] WebGL renderer did not load, using DOM renderer', err)
          options.onWebglStateChange?.(false)
        })
      return
    }
    if (!supportsWebgl2()) {
      console.warn('[OXESpace] WebGL2 not available, using DOM renderer')
      options.onWebglStateChange?.(false)
      return
    }
    queued = true
    if (afterPaint) runWebglCreationAtIdle(create)
    else runWebglCreation(create)
  }

  return {
    load,
    release,
    hasAddon: () => webglAddon !== null
  }
}
