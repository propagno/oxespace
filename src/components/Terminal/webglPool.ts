import { memoryPressure, onMemoryPressure } from '../../lib/memoryPressure'
import type { Terminal } from '@xterm/xterm'
import type { WebglAddon } from '@xterm/addon-webgl'
import { safeClearTextureAtlas } from './terminalSmoothScroll'
import { trackWebglTerminal } from './webglAtlasSync'
import { loseWebglContext, renderTerminalNow, resumeTerminalRenderer, terminalWebglContext, watchWebglContextLoss, WEBGL_RECOVERY_WINDOW_MS } from './webglContextGuard'

export { clearSharedTextureAtlas } from './webglAtlasSync'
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

// Reclaim the GPU slot immediately. Keep the bounded, paused writer attached briefly
// during workspace switches to avoid detach/replay churn when the user returns.
export function createParkDelay(park: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  function cancel(): void {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  function schedule(): void {
    cancel()
    if (memoryPressure() !== 'normal') return park()
    timer = setTimeout(() => { timer = undefined; park() }, 300)
  }
  return { cancel, schedule }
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
    if (maxWarm <= 0 || memoryPressure() === 'critical') {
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
const creationQueue: Array<() => boolean> = []
let slotTakenAt: number | null = null
let releaseScheduled = false
const SLOT_STALE_MS = 1_000

function releaseCreationSlot(): void {
  releaseScheduled = false
  slotTakenAt = null
  while (creationQueue.length > 0 && slotTakenAt === null) runWebglCreation(creationQueue.shift()!)
}

/** `create` returns whether it made a context: one that had nothing to do (a pane hidden again) does not take the slot. */
export function runWebglCreation(create: () => boolean): void {
  // A slot whose release timer never ran (a test's fake clock) is free again after SLOT_STALE_MS.
  if (slotTakenAt !== null && performance.now() - slotTakenAt >= SLOT_STALE_MS) { slotTakenAt = null; releaseScheduled = false }
  if (slotTakenAt !== null) {
    creationQueue.push(create)
    return
  }
  if (!create()) return
  slotTakenAt = performance.now()
  if (!releaseScheduled) { releaseScheduled = true; setTimeout(releaseCreationSlot, 0) }
}

/**
 * OXE-504 · Contexts asked for when OxeCode comes back from another view: the panes show xterm's DOM renderer at once,
 * and each one upgrades to WebGL at an idle moment of its own (requestIdleCallback, 500 ms at the latest), so the switch
 * paints first and no frame carries more than one context.
 */
const idleCreationQueue: Array<() => unknown> = []
const RETURN_SETTLE_MS = 250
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
  if (first) setTimeout(ask, RETURN_SETTLE_MS)
  else ask()
}

// Let the focused pane draw first during a Windows grid restore. Other
// panes keep their DOM renderer until their own idle slot.
export function deferInitialWebgl(platform: string | undefined, active: string | null, pane: string): boolean {
  return platform === 'win32' && !!active && active !== pane
}

export function runWebglCreationAtIdle(create: () => unknown): void {
  idleCreationQueue.push(create)
  scheduleIdleCreation()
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

/**
 * OXE-504 · The release waits until the switch to the other view has painted. Releasing makes each pane's DOM fallback
 * measure its glyphs and lay out its rows once (xterm's own idle task: 123 ms of offsetWidth and 91 ms of renderRows
 * for 4 panes in the Code → Chat profile of run 46216413729, Windows CI), and at 250 ms it still landed in the
 * switch's second frame. The release stays within LEAVE_CODE_RELEASE_MAX_MS.
 */
const SWITCH_SETTLE_MS = 800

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
onMemoryPressure(level => {
  if (level === 'high' || level === 'critical') sharedWarmWebglPool.evictAllHidden()
})

export interface TerminalWebglControllerOptions {
  terminal: Terminal
  isDisposed: () => boolean
  isHidden: () => boolean
  warmPool?: WarmWebglPool
  onContextLost?: () => void
  /** OXE-484 · Notified when the WebGL renderer activates (true) or falls back/releases to DOM (false). */
  onWebglStateChange?: (active: boolean) => void
  /** OXE-504 · A collapsed, paused pane got its display and renderer back (after its WebGL): the view fits it again. */
  onShownAgain?: () => void
}

/** OXE-507 · How a context is given back. */
export interface WebglReleaseOptions {
  /**
   * Collapse the hidden terminal and pause its renderer first, so the DOM fallback renders nothing. Only the LRU
   * eviction inside OxeCode asks for it (panes opened over a hidden warm pool); leaving OxeCode releases the GPU
   * context alone (OXE-494), since collapsing every pane there made Code → Chat 335–407 ms on Windows.
   */
  collapse?: boolean
  /**
   * OXE-504 · Pause the terminal's renderer first, without collapsing its element: leaving OxeCode (the idle GPU-only
   * release, OXE-494) asks for it, so the DOM fallback neither measures nor draws the hidden panes' rows (95 ms of
   * renderRows and 118 ms of offsetWidth in the Code → Chat profile, run 46208210430). It resumes after the WebGL
   * renderer is back.
   */
  pause?: boolean
}

// xterm can deliver an already queued selection redraw after it is paused. A collapsed
// busy pane would measure every glyph as zero and miss the width cache on every cell.
// Both paths release the GPU slot immediately.
export function hiddenPaneRelease(leavingCode: boolean, busy = false, pendingPaint = false): WebglReleaseOptions {
  return leavingCode || busy || pendingPaint ? { pause: true } : { collapse: true }
}

// xterm 6 checks _isPaused when scheduling a refresh, but not when drawing
// an already queued frame. Its selection repaint would get a zero width for
// every cell after display:none. Read only the pending ticket, never cancel
// xterm's frame or its refresh callbacks. Unknown versions retain normal LRU.
export function pendingTerminalPaint(terminal: unknown): boolean {
  const core = (terminal as { _core?: { _renderService?: { _renderDebouncer?: { _animationFrame?: number } } } } | null)?._core
  return typeof core?._renderService?._renderDebouncer?._animationFrame === 'number'
}

export interface TerminalWebglController {
  /** `afterPaint`: the context waits for the window to be idle, one per idle moment (OXE-504, back in OxeCode). */
  load(afterPaint?: boolean): void
  release(options?: WebglReleaseOptions): void
  hasAddon(): boolean
  /** OXE-507 · Whether the terminal element is collapsed (display: none) while its pane is hidden without WebGL. */
  isCollapsed(): boolean
  /** OXE-507 · Whether this controller paused the terminal's renderer while it is collapsed. */
  isRendererPaused(): boolean
  /** OXE-P2/P3 · On reveal: the renderer resumes and repaints in this frame. Returns whether a WebGL renderer is live. */
  resumeOnReveal(): boolean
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
  /** A creation is waiting for its task (runWebglCreation). */
  let queued = false
  let expand: (() => void) | null = null
  let rendererPaused = false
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

  const collapseIfHidden = (): void => {
    if (expand || !options.isHidden()) return
    expand = collapseHiddenTerminal(options.terminal)
    if (expand) rendererPaused = setTerminalRendererPaused(options.terminal, true)
  }

  /**
   * OXE-507 + OXE-504 · A collapsed pane that is shown again gets its display back and its renderer resumed only once
   * its WebGL renderer is in place (or the DOM one is final): until then it shows its background, and the resumed render
   * is the only one. Returns whether it was collapsed.
   */
  const expandIfShown = (): boolean => {
    if (expand === null || options.isHidden()) return false
    const restore = expand
    expand = null
    restore()
    return true
  }
  const resumeIfPaused = (): void => {
    if (!rendererPaused || expand !== null) return
    rendererPaused = false
    setTerminalRendererPaused(options.terminal, false)
    options.onShownAgain?.()
  }

  const release = (releaseOptions: WebglReleaseOptions = {}): void => {
    cancelRetry()
    const addon = webglAddon
    const gl = webglContext
    webglAddon = null
    webglContext = null
    unwatchLoss()
    unwatchLoss = () => undefined
    if (addon) trackWebglTerminal(options.terminal, false)
    if (addon && releaseOptions.collapse) collapseIfHidden()
    else if (addon && releaseOptions.pause && !rendererPaused && options.isHidden()) rendererPaused = setTerminalRendererPaused(options.terminal, true)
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

  /** Creates the addon now; its context counts against MAX_WEBGL_CONTEXTS from here. */
  const create = (): boolean => {
    queued = false
    if (webglAddon || options.isDisposed() || options.isHidden()) return false
    expandIfShown()
    try { createNow() } finally { resumeIfPaused() }
    return webglAddon !== null
  }

  const createNow = (): void => {
    while (activeWebglContexts >= MAX_WEBGL_CONTEXTS && options.warmPool?.evictOldestHidden()) {
      // Reclaim a GPU context slot from the oldest hidden warm pane before degrading to DOM.
    }
    if (activeWebglContexts >= MAX_WEBGL_CONTEXTS) {
      console.warn(`[OXESpace] WebGL context limit reached (${MAX_WEBGL_CONTEXTS}), using DOM renderer`)
      options.onWebglStateChange?.(false)
      retryWhileShown()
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

  const load = (afterPaint = false): void => {
    if (webglAddon || queued) return
    while (activeWebglContexts >= MAX_WEBGL_CONTEXTS && options.warmPool?.evictOldestHidden()) {
      // Reclaim a GPU context slot from the oldest hidden warm pane before degrading to DOM.
    }
    if (activeWebglContexts >= MAX_WEBGL_CONTEXTS) {
      console.warn(`[OXESpace] WebGL context limit reached (${MAX_WEBGL_CONTEXTS}), using DOM renderer`)
      options.onWebglStateChange?.(false)
      expandIfShown(); resumeIfPaused()
      retryWhileShown()
      return
    }
    if (supportsWebgl2() && !loadedWebglAddon()) {
      loadWebglAddon()
        .then(() => {
          if (options.isDisposed() || options.isHidden() || webglAddon) return
          load(afterPaint)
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
      expandIfShown(); resumeIfPaused()
      return
    }
    queued = true
    // A pane with no drawn surface (collapsed by the LRU, or its renderer paused on leaving OxeCode) gets WebGL in the
    // task that shows it: waiting for a later task or for idle showed it empty for 2–6 frames (QA-Code, run
    // 46297690232). Only a pane that still shows its DOM rows waits for its turn.
    if (expand !== null || rendererPaused) create()
    else if (afterPaint) runWebglCreationAtIdle(create)
    else runWebglCreation(create)
  }

  /** OXE-P2/P3 · The browser took a live pane's context (context cap, GPU reset): DOM now, WebGL again on the next frame. */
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
    isCollapsed: () => expand !== null,
    isRendererPaused: () => rendererPaused,
    // OXE-P3 · Any renderer resumes on reveal: a pane released while hidden has a DOM renderer that never drew, and
    // until xterm's own observer reported it showed nothing. A pane OXE-504/507 collapsed or paused is left to load(),
    // which gives it WebGL in the task that shows it and resumes it then.
    resumeOnReveal: () => {
      if (expand === null && !rendererPaused) resumeTerminalRenderer(options.terminal)
      return webglAddon !== null
    }
  }
}
