// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createTerminalWebglController, getActiveWebglContextCount } from '../../src/components/Terminal/webglPool'
import { MAX_WEBGL_CONTEXTS } from '../../src/components/Terminal/webglBudget'

const { FakeWebglAddon } = vi.hoisted(() => {
  class FakeWebglAddon {
    disposed = false
    onContextLoss(): { dispose: () => void } { return { dispose: () => undefined } }
    dispose(): void { this.disposed = true }
  }
  return { FakeWebglAddon }
})

vi.mock('../../src/components/Terminal/webglAddonLoader', () => ({
  loadWebglAddon: () => Promise.resolve(),
  loadedWebglAddon: () => FakeWebglAddon,
  supportsWebgl2: () => true
}))

/** A terminal whose renderer canvas hands out a fake WebGL2 context per getContext call. */
function webglTerminal() {
  const element = document.createElement('div')
  const screen = element.appendChild(document.createElement('div'))
  screen.className = 'xterm-screen'
  // xterm's WebGL renderer appends its 2D link layer before its own canvas: the context must come from the second one.
  const linkLayer = screen.appendChild(document.createElement('canvas'))
  linkLayer.className = 'xterm-link-layer'
  linkLayer.getContext = vi.fn(() => null) as never
  const canvas = screen.appendChild(document.createElement('canvas'))
  type FakeGl = { lost: boolean; canvas: HTMLCanvasElement; isContextLost: () => boolean; getExtension: (name: string) => unknown }
  const loseContext = vi.fn(function (this: FakeGl) { this.lost = true })
  let current: FakeGl | null = null
  // xterm makes a new canvas, so a new context, per addon: each getContext after a loss hands out a fresh one.
  canvas.getContext = vi.fn(() => {
    if (current && !current.lost) return current
    const gl: FakeGl = { lost: false, canvas, isContextLost: () => gl.lost, getExtension: (name: string) => name === 'WEBGL_lose_context' ? { loseContext: () => loseContext.call(gl) } : null }
    current = gl
    return gl
  }) as never
  const handleIntersectionChange = vi.fn()
  const renderRows = vi.fn()
  const terminal = {
    element, rows: 24, options: {} as Record<string, unknown>,
    loadAddon: vi.fn(), refresh: vi.fn(), clearTextureAtlas: vi.fn(),
    _core: { _renderService: { _isPaused: false, _handleIntersectionChange: handleIntersectionChange, _renderRows: renderRows } }
  }
  return { terminal, canvas, loseContext, handleIntersectionChange, renderRows, gl: () => current! }
}

describe('OXE-P2 · a released or lost WebGL context never leaves a pane blank', () => {
  // OXE-504 · Contexts are created one task apart: a test's pending slot release runs before the clock is restored.
  afterEach(() => { if (vi.isFakeTimers()) vi.runAllTimers(); vi.useRealTimers() })

  test('release gives the GL context back at once, so dead contexts do not push Chromium past its cap', () => {
    const t = webglTerminal()
    const controller = createTerminalWebglController({ terminal: t.terminal as never, isDisposed: () => false, isHidden: () => false })
    const base = getActiveWebglContextCount()
    vi.useFakeTimers()
    for (let i = 0; i < 20; i++) { controller.load(); controller.release(); vi.runAllTimers() }
    expect(t.terminal.loadAddon).toHaveBeenCalledTimes(20)
    expect(t.loseContext).toHaveBeenCalledTimes(20)
    expect(getActiveWebglContextCount()).toBe(base)
  })

  test('a context the browser takes from a shown pane falls back to DOM at once and gets WebGL back on the next frame', () => {
    vi.useFakeTimers()
    const t = webglTerminal()
    let hidden = false
    const onContextLost = vi.fn()
    const states: boolean[] = []
    const controller = createTerminalWebglController({
      terminal: t.terminal as never, isDisposed: () => false, isHidden: () => hidden, onContextLost, onWebglStateChange: s => states.push(s)
    })
    controller.load()
    const base = getActiveWebglContextCount()
    const lose = (): void => { t.gl().lost = true; t.canvas.dispatchEvent(new Event('webglcontextlost')); vi.advanceTimersByTime(0) }

    // Chromium: "Too many active WebGL contexts. Oldest context will be lost."
    lose()
    expect(onContextLost).toHaveBeenCalledTimes(1)
    expect(t.terminal.refresh).toHaveBeenCalled()
    expect(controller.hasAddon()).toBe(false)
    // OXE-P3 · WebGL again on the next frame, not xterm's 3 s wait nor a 5 s DOM stretch (dashed box lines).
    vi.advanceTimersByTime(16)
    expect(t.terminal.loadAddon).toHaveBeenCalledTimes(2)
    expect(controller.hasAddon()).toBe(true)
    expect(getActiveWebglContextCount()).toBe(base)
    expect(states).toEqual([true, false, true])

    // Two more quick losses still come back on the next frame; the fourth inside the window waits a second.
    lose(); vi.advanceTimersByTime(16)
    lose(); vi.advanceTimersByTime(16)
    expect(t.terminal.loadAddon).toHaveBeenCalledTimes(4)
    lose(); vi.advanceTimersByTime(16)
    expect(t.terminal.loadAddon).toHaveBeenCalledTimes(4)
    expect(controller.hasAddon()).toBe(false)
    vi.advanceTimersByTime(1_000)
    expect(t.terminal.loadAddon).toHaveBeenCalledTimes(5)
    expect(controller.hasAddon()).toBe(true)

    // A hidden pane is not recreated: its reveal loads WebGL as usual.
    hidden = true
    lose(); vi.advanceTimersByTime(2_000)
    expect(t.terminal.loadAddon).toHaveBeenCalledTimes(5)
    expect(controller.hasAddon()).toBe(false)
  })

  test('a shown pane on DOM because of the context cap retries until a slot frees', () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const base = getActiveWebglContextCount()
    // Fill the budget, one creation per task (OXE-504's queue).
    const full = Array.from({ length: MAX_WEBGL_CONTEXTS - base }, () => {
      const c = createTerminalWebglController({ terminal: webglTerminal().terminal as never, isDisposed: () => false, isHidden: () => false })
      c.load()
      vi.advanceTimersByTime(0)
      return c
    })
    expect(getActiveWebglContextCount()).toBe(MAX_WEBGL_CONTEXTS)
    const t = webglTerminal()
    const controller = createTerminalWebglController({ terminal: t.terminal as never, isDisposed: () => false, isHidden: () => false })
    controller.load()
    vi.advanceTimersByTime(0)
    expect(controller.hasAddon()).toBe(false)
    // A slot frees (another pane hidden and released): the shown DOM pane takes it within a frame or two.
    full[0].release()
    vi.advanceTimersByTime(40)
    expect(controller.hasAddon()).toBe(true)
    for (const c of full) c.release()
    controller.release()
    expect(getActiveWebglContextCount()).toBe(base)
  })

  test('reveal resumes any paused renderer in the same task, and a new WebGL renderer draws at once', () => {
    const t = webglTerminal()
    let hidden = true
    const controller = createTerminalWebglController({ terminal: t.terminal as never, isDisposed: () => false, isHidden: () => hidden })
    // Released while hidden: the DOM renderer never drew. The reveal resumes it before the first frame.
    expect(controller.resumeOnReveal()).toBe(false)
    expect(t.handleIntersectionChange).toHaveBeenCalledWith({ isIntersecting: true, intersectionRatio: 1 })
    // A WebGL renderer created for a hidden pane does not draw; for a shown one it draws in this task.
    controller.load()
    expect(t.renderRows).not.toHaveBeenCalled()
    controller.release()
    hidden = false
    controller.load()
    expect(t.renderRows).toHaveBeenCalledWith(0, 23)
    expect(controller.resumeOnReveal()).toBe(true)
    controller.release()
  })
})
