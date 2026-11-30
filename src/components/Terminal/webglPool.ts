import type { Terminal } from '@xterm/xterm'
import type { WebglAddon } from '@xterm/addon-webgl'
import { safeClearTextureAtlas } from './terminalSmoothScroll'
import { trackWebglTerminal } from './webglAtlasSync'
import { loseWebglContext, renderTerminalNow, resumeTerminalRenderer, terminalWebglContext, watchWebglContextLoss, WEBGL_RECOVERY_WINDOW_MS } from './webglContextGuard'

export { clearSharedTextureAtlas } from './webglAtlasSync'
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

function defaultRequestIdle(fn: () => void, timeoutMs: number): () => void {
  const idle = globalThis as { requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void }
  if (typeof idle.requestIdleCallback === 'function') {
    const id = idle.requestIdleCallback(() => fn(), { timeout: timeoutMs })
    return () => idle.cancelIdleCallback?.(id)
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
  load(): void
  release(): void
  hasAddon(): boolean
  /** OXE-P2/P3 · On reveal: the renderer resumes and repaints in this frame. Returns whether a WebGL renderer is live. */
  resumeOnReveal(): boolean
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
  // OXE-P2 · The live addon's GL context (to give it back on release) and its loss watcher.
  let webglContext: WebGL2RenderingContext | null = null
  let unwatchLoss: () => void = () => undefined
  // OXE-P3 · A shown pane left on the DOM renderer (lost context, context cap) gets WebGL back on the next frame.
  const recentRetries: number[] = []
  let retryFrame: number | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  const cancelRetry = (): void => {
    if (retryFrame !== null) { if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(retryFrame); retryFrame = null }
    if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null }
  }

  const release = (): void => {
    cancelRetry()
    const addon = webglAddon
    const gl = webglContext
    webglAddon = null
    webglContext = null
    unwatchLoss()
    unwatchLoss = () => undefined
    if (addon) trackWebglTerminal(options.terminal, false)
    try { addon?.dispose() } catch { /* already torn down */ }
    // OXE-P2 · xterm's dispose leaves the context alive until GC; dead contexts made Chromium drop live ones.
    loseWebglContext(gl)
    if (webglContextCounted) {
      activeWebglContexts--
      webglContextCounted = false
    }
    if (addon) options.onWebglStateChange?.(false)
  }

  /** The DOM renderer takes over at once and repaints (xterm's own fallback only comes 3 s after a loss). */
  const repaintOnDom = (): void => {
    try {
      if (!options.isDisposed()) {
        options.terminal.options.theme = { ...(options.terminal.options.theme ?? {}) }
        safeClearTextureAtlas(options.terminal)
        options.terminal.refresh(0, options.terminal.rows - 1)
      }
    } catch { /* ignore if already unmounted */ }
  }

  const load = (): void => {
    if (webglAddon) return
    while (activeWebglContexts >= MAX_WEBGL_CONTEXTS && options.warmPool?.evictOldestHidden()) {
      // Reclaim a GPU context slot from the oldest hidden warm pane before degrading to DOM.
    }
    if (activeWebglContexts >= MAX_WEBGL_CONTEXTS) {
      console.warn(`[OXESpace] WebGL context limit reached (${MAX_WEBGL_CONTEXTS}), using DOM renderer`)
      options.onWebglStateChange?.(false)
      retryWhileShown()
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
    try {
      const WebglAddonClass = loadedWebglAddon()!
      const addon = new WebglAddonClass()
      addon.onContextLoss(() => {
        try { addon.dispose() } catch { /* already torn down */ }
        if (webglAddon === addon) {
          trackWebglTerminal(options.terminal, false)
          webglAddon = null
          if (webglContextCounted) {
            activeWebglContexts--
            webglContextCounted = false
          }
          webglContext = null
          unwatchLoss()
          unwatchLoss = () => undefined
          options.onWebglStateChange?.(false)
          options.onContextLost?.()
          setTimeout(repaintOnDom, 50)
        }
      })
      options.terminal.loadAddon(addon)
      webglAddon = addon
      activeWebglContexts++
      webglContextCounted = true
      webglContext = terminalWebglContext(options.terminal)
      unwatchLoss = watchWebglContextLoss(webglContext, () => handleUnexpectedLoss(addon))
      // OXE-P · No atlas clear here: the new renderer uploads every page of the (possibly shared) atlas on its first
      // frame (GlyphRenderer.setAtlas resets its texture versions). Clearing it wiped the atlas under every other live
      // WebGL terminal, which kept drawing stale glyph coordinates (webglAtlasSync.ts).
      trackWebglTerminal(options.terminal, true)
      options.onWebglStateChange?.(true)
      // OXE-P3 · The DOM rows went with the old renderer: a shown pane gets its first WebGL frame now, not a frame later.
      if (!options.isHidden()) { resumeTerminalRenderer(options.terminal); renderTerminalNow(options.terminal) }
    } catch (err) {
      console.warn('[OXESpace] WebGL renderer unavailable, using DOM renderer', err)
      webglAddon = null
      options.onWebglStateChange?.(false)
    }
  }

  /**
   * OXE-P3 · Retries WebGL for a pane that is shown on the DOM renderer: on the next frame, and after 3 tries inside
   * WEBGL_RECOVERY_WINDOW_MS once a second, while the pane stays shown (a GPU that keeps losing contexts).
   */
  function retryWhileShown(): void {
    if (retryFrame !== null || retryTimer !== null || webglAddon || options.isDisposed() || options.isHidden()) return
    const now = Date.now()
    while (recentRetries.length > 0 && now - recentRetries[0] > WEBGL_RECOVERY_WINDOW_MS) recentRetries.shift()
    const run = (): void => {
      retryFrame = null
      retryTimer = null
      if (webglAddon || options.isDisposed() || options.isHidden()) return
      recentRetries.push(Date.now())
      load()
    }
    if (recentRetries.length < 3 && typeof requestAnimationFrame === 'function') retryFrame = requestAnimationFrame(run)
    else retryTimer = setTimeout(run, recentRetries.length < 3 ? 16 : 1_000)
  }

  /** OXE-P2 · The browser took a live pane's context (context cap, GPU reset): DOM now, WebGL again on the next frame. */
  const handleUnexpectedLoss = (addon: WebglAddon): void => {
    if (webglAddon !== addon || options.isDisposed()) return
    release()
    options.onContextLost?.()
    repaintOnDom()
    console.warn('[OXESpace] WebGL context lost on a live pane; it draws with the DOM renderer until WebGL is back')
    retryWhileShown()
  }

  return {
    load,
    release,
    hasAddon: () => webglAddon !== null,
    // OXE-P3 · Any renderer resumes on reveal: a pane released while hidden has a DOM renderer that never drew, and
    // until xterm's own observer reported it showed nothing.
    resumeOnReveal: () => {
      resumeTerminalRenderer(options.terminal)
      return webglAddon !== null
    }
  }
}
