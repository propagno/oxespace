import type { Terminal } from '@xterm/xterm'
import type { WebglAddon } from '@xterm/addon-webgl'
import { safeClearTextureAtlas } from './terminalSmoothScroll'
import { loadWebglAddon, loadedWebglAddon, supportsWebgl2 } from './webglAddonLoader'
import { MAX_WEBGL_CONTEXTS } from './webglBudget'
import { isCodeViewShown } from './terminalVisibility'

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

/** OXE-507 · How a context is given back. */
export interface WebglReleaseOptions {
  /**
   * Collapse the hidden terminal and pause its renderer first, so the DOM fallback renders nothing. Only the LRU
   * eviction inside OxeCode asks for it (panes opened over a hidden warm pool); leaving OxeCode releases the GPU
   * context alone (OXE-494), since collapsing every pane there made Code → Chat 335–407 ms on Windows.
   */
  collapse?: boolean
}

export interface TerminalWebglController {
  load(): void
  release(options?: WebglReleaseOptions): void
  hasAddon(): boolean
  /** OXE-507 · Whether the terminal element is collapsed (display: none) while its pane is hidden without WebGL. */
  isCollapsed(): boolean
  /** OXE-507 · Whether this controller paused the terminal's renderer while it is collapsed. */
  isRendererPaused(): boolean
}

/**
 * OXE-507 · A hidden pane that gives its WebGL context back falls back to xterm's DOM renderer, which at once renders
 * every row and measures each glyph with offsetWidth: about 220 reads per pane, each a forced style/layout update.
 * Opening 8 panes over a hidden 8-pane workspace spent 1.1–1.5 s there (CI profiles 46168647679 and 46183185926), and
 * collapsing the element alone still left 1,744 reads (0.4–1.1 s). So the hidden terminal is collapsed (display: none)
 * and its renderer paused, as xterm's own IntersectionObserver would pause it, before its WebGL goes: the fallback then
 * renders nothing. When the pane is shown it gets its display back, loads WebGL, and its renderer resumes.
 */
export function setTerminalRendererPaused(terminal: Terminal, paused: boolean): boolean {
  try {
    const renderService = (terminal as unknown as { _core?: { _renderService?: { _handleIntersectionChange?: (entry: Partial<IntersectionObserverEntry>) => void } } })._core?._renderService
    const handle = renderService?._handleIntersectionChange
    if (typeof handle !== 'function') return false
    handle.call(renderService, { isIntersecting: !paused, intersectionRatio: paused ? 0 : 1 })
    return true
  } catch {
    return false
  }
}

export function collapseHiddenTerminal(terminal: Terminal): (() => void) | null {
  const element = terminal.element
  if (!element || element.style.display === 'none') return null
  const previous = element.style.display
  element.style.display = 'none'
  return () => { element.style.display = previous }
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
  let expand: (() => void) | null = null
  let rendererPaused = false

  const collapseIfHidden = (): void => {
    if (expand || !options.isHidden()) return
    expand = collapseHiddenTerminal(options.terminal)
    if (expand) rendererPaused = setTerminalRendererPaused(options.terminal, true)
  }

  const release = (releaseOptions: WebglReleaseOptions = {}): void => {
    const addon = webglAddon
    webglAddon = null
    if (addon && releaseOptions.collapse) collapseIfHidden()
    try { addon?.dispose() } catch { /* already torn down */ }
    if (webglContextCounted) {
      activeWebglContexts--
      webglContextCounted = false
    }
    if (addon) options.onWebglStateChange?.(false)
  }

  const load = (): void => {
    const shown = expand !== null && !options.isHidden()
    if (shown) { const restore = expand!; expand = null; restore() }
    try { loadNow() } finally {
      // After the WebGL renderer is in place (or the DOM one stays), so the resumed render is the only one.
      if (shown && rendererPaused) { rendererPaused = false; setTerminalRendererPaused(options.terminal, false) }
    }
  }

  const loadNow = (): void => {
    if (webglAddon) return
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
    try {
      const WebglAddonClass = loadedWebglAddon()!
      const addon = new WebglAddonClass()
      addon.onContextLoss(() => {
        // Collapsed only when the pane is hidden inside OxeCode (the LRU case); outside OxeCode only the context goes.
        if (webglAddon === addon && isCodeViewShown()) collapseIfHidden()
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

  return {
    load,
    release,
    hasAddon: () => webglAddon !== null,
    isCollapsed: () => expand !== null,
    isRendererPaused: () => rendererPaused
  }
}
