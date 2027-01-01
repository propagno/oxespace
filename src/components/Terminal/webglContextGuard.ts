/**
 * OXE-P2 · WebGL context hygiene for terminal panes.
 *
 * Chromium keeps at most 16 WebGL contexts per renderer and, past that, forcibly loses the OLDEST one ("Too many
 * active WebGL contexts. Oldest context will be lost."). @xterm/addon-webgl's dispose() never loses its context: the
 * context stays active until garbage collection. With the warm pool's release/re-create churn (a burst of workspace
 * switches, OxeCode ↔ OxeChat trips) those dead contexts pile up, Chromium kills the oldest live one — a pane created
 * at boot and kept warm — and xterm then waits 3 s for a restore that never comes, drawing nothing: a blank pane.
 *
 * So a released renderer gives its context back at once (WEBGL_lose_context), and a context Chromium takes from a live
 * pane is noticed at once (webglcontextlost), not 3 s later.
 */
export interface TerminalWithElement {
  element?: HTMLElement | null
}

/** The WebGL2 context of the terminal's renderer canvas; read it while the addon is live (dispose removes the canvas). */
export function terminalWebglContext(terminal: TerminalWithElement): WebGL2RenderingContext | null {
  try {
    // The WebGL renderer also puts a 2D link layer canvas (`xterm-link-layer`) in the screen, BEFORE its own: skip the
    // layers. getContext('webgl2') then returns the renderer's existing context and never creates one.
    const canvas = terminal.element?.querySelector?.('.xterm-screen > canvas:not([class*="-layer"])')
    if (!canvas || typeof (canvas as HTMLCanvasElement).getContext !== 'function') return null
    return (canvas as HTMLCanvasElement).getContext('webgl2')
  } catch {
    return null
  }
}

/** Frees the context's slot now instead of at garbage collection. */
export function loseWebglContext(gl: WebGL2RenderingContext | null): boolean {
  try {
    if (!gl || gl.isContextLost()) return false
    const ext = gl.getExtension('WEBGL_lose_context')
    if (!ext) return false
    ext.loseContext()
    return true
  } catch {
    return false
  }
}

/** Calls `onLost` (in a task of its own) when the browser takes the context away. Returns the unsubscribe. */
export function watchWebglContextLoss(gl: WebGL2RenderingContext | null, onLost: () => void): () => void {
  const canvas = gl?.canvas as HTMLCanvasElement | undefined
  if (!canvas || typeof canvas.addEventListener !== 'function') return () => undefined
  // React cleanup is not guaranteed on window teardown. Return the live
  // context without constructing xterm's fallback DOM renderer on the way out.
  const view = canvas.ownerDocument?.defaultView
  let stopped = false
  const handler = (): void => { setTimeout(() => { if (!stopped) onLost() }, 0) }
  const leaving = (event: PageTransitionEvent): void => {
    if (event.persisted) return
    stop()
    loseWebglContext(gl)
  }
  function stop(): void {
    stopped = true
    canvas?.removeEventListener('webglcontextlost', handler)
    view?.removeEventListener('pagehide', leaving)
  }
  canvas.addEventListener('webglcontextlost', handler)
  view?.addEventListener('pagehide', leaving)
  return stop
}

/** OXE-P3 · A shown pane on DOM retries WebGL each frame up to 3 times inside this window, then once a second. */
export const WEBGL_RECOVERY_WINDOW_MS = 5_000

/**
 * OXE-P2 · Resumes xterm's renderer as the pane is shown. A hidden workspace host has `content-visibility: hidden`, so
 * xterm's IntersectionObserver paused the renderer; it only resumes when that observer reports, a frame or two after
 * the reveal, which showed the pane blank for ~2 frames on every switch. Resuming here (the visibility callback runs
 * before the next frame) repaints in the reveal's first frame. If the pane is not really on screen, xterm's observer
 * pauses it again.
 */
export function resumeTerminalRenderer(terminal: unknown): boolean {
  try {
    const renderService = (terminal as { _core?: { _renderService?: { _handleIntersectionChange?: (entry: Partial<IntersectionObserverEntry>) => void } } })._core?._renderService
    const handle = renderService?._handleIntersectionChange
    if (typeof handle !== 'function') return false
    handle.call(renderService, { isIntersecting: true, intersectionRatio: 1 })
    return true
  } catch {
    return false
  }
}

/**
 * OXE-P3 · Draws the terminal now, in this task, instead of on xterm's next animation frame. Called right after a
 * WebGL renderer replaces the DOM one on a shown pane: the DOM rows are gone at once, and until the new canvas's first
 * draw the pane showed nothing for a frame (the 30–50 ms blank flash on reveal, real Windows acceptance).
 */
export function renderTerminalNow(terminal: unknown): boolean {
  try {
    const t = terminal as { rows?: number; _core?: { _renderService?: { _isPaused?: boolean; _renderRows?: (start: number, end: number) => void } } }
    const renderService = t._core?._renderService
    if (!renderService || renderService._isPaused || typeof renderService._renderRows !== 'function' || !t.rows) return false
    renderService._renderRows(0, t.rows - 1)
    return true
  } catch {
    return false
  }
}

/**
 * xterm 6 can call the new DOM renderer directly on blur or selection even
 * after its render service was paused. A collapsed terminal measures zero
 * for each cell. Even without collapse, measuring a hidden pane on switching
 * to Chat forces synchronous layout for each new glyph. Defer only row
 * painting on that disposable DOM instance. The buffer, selection state
 * and refresh callbacks stay live. Restore before showing the terminal.
 */
export function suspendHiddenRows(terminal: unknown): (() => void) | undefined {
  type DomRenderer = { _widthCache?: unknown; renderRows(start: number, end: number): void }
  type Service = { _renderer?: { value?: DomRenderer }; _needsFullRefresh?: boolean }
  try {
    const service = (terminal as { _core?: { _renderService?: Service } })._core?._renderService
    const dom = service?._renderer?.value
    if (!service || typeof service._needsFullRefresh !== 'boolean' || !dom?._widthCache || typeof dom.renderRows !== 'function') return
    const original = dom.renderRows
    const defer = (): void => { service._needsFullRefresh = true }
    dom.renderRows = defer
    return () => { if (dom.renderRows === defer) dom.renderRows = original }
  } catch {
    // An unfamiliar or read-only xterm implementation keeps its normal rendering.
    return
  }
}
