// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createTerminalWebglController, getActiveWebglContextCount } from '../../src/components/Terminal/webglPool'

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
  const terminal = {
    element, rows: 24, options: {} as Record<string, unknown>,
    loadAddon: vi.fn(), refresh: vi.fn(), clearTextureAtlas: vi.fn(),
    _core: { _renderService: { _handleIntersectionChange: handleIntersectionChange } }
  }
  return { terminal, canvas, loseContext, handleIntersectionChange, gl: () => current! }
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

  test('a context the browser takes from a shown pane falls back to DOM at once and gets one new context', () => {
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

    // Chromium: "Too many active WebGL contexts. Oldest context will be lost."
    t.gl().lost = true
    t.canvas.dispatchEvent(new Event('webglcontextlost'))
    vi.advanceTimersByTime(0)
    expect(onContextLost).toHaveBeenCalledTimes(1)
    expect(t.terminal.refresh).toHaveBeenCalled()
    // A new context right away, not xterm's 3 s wait on a blank canvas.
    expect(t.terminal.loadAddon).toHaveBeenCalledTimes(2)
    expect(controller.hasAddon()).toBe(true)
    expect(getActiveWebglContextCount()).toBe(base)
    expect(states).toEqual([true, false, true])

    // A second loss inside the recovery window stays on the DOM renderer (no loss/create loop).
    t.gl().lost = true
    t.canvas.dispatchEvent(new Event('webglcontextlost'))
    vi.advanceTimersByTime(0)
    expect(t.terminal.loadAddon).toHaveBeenCalledTimes(2)
    expect(controller.hasAddon()).toBe(false)
    expect(getActiveWebglContextCount()).toBe(base - 1)

    // A hidden pane is not recreated: its reveal loads WebGL as usual.
    vi.advanceTimersByTime(10_000)
    t.gl().lost = false
    controller.load()
    hidden = true
    t.gl().lost = true
    t.canvas.dispatchEvent(new Event('webglcontextlost'))
    vi.advanceTimersByTime(0)
    expect(t.terminal.loadAddon).toHaveBeenCalledTimes(3)
    expect(controller.hasAddon()).toBe(false)
  })

  test('a warm reveal resumes the paused renderer in the same task, before the first frame', () => {
    const t = webglTerminal()
    const controller = createTerminalWebglController({ terminal: t.terminal as never, isDisposed: () => false, isHidden: () => false })
    expect(controller.resumeOnReveal()).toBe(false)
    expect(t.handleIntersectionChange).not.toHaveBeenCalled()
    controller.load()
    expect(controller.resumeOnReveal()).toBe(true)
    expect(t.handleIntersectionChange).toHaveBeenCalledWith({ isIntersecting: true, intersectionRatio: 1 })
    controller.release()
  })
})
