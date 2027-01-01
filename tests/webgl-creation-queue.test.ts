// OXE-504 · Panes that ask for a WebGL context in the same task get them one task apart: the first at once, each other
// in a task of its own, so the boot, a workspace's mount and OxeCode's return never build every context in one long
// task. Behavioural: the real controller over a fake addon and terminal.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('../src/components/Terminal/webglAddonLoader', () => {
  class FakeWebglAddon {
    onContextLoss(): void { /* never lost here */ }
    dispose(): void { /* nothing to free */ }
  }
  return { loadedWebglAddon: () => FakeWebglAddon, loadWebglAddon: () => Promise.resolve(), supportsWebgl2: () => true }
})

const { createTerminalWebglController, getActiveWebglContextCount } = await import('../src/components/Terminal/webglPool')
const { returnedToCodeWithin, setShownView } = await import('../src/app/shownView')

interface Pane { name: string; hidden: boolean; disposed: boolean; controller: ReturnType<typeof createTerminalWebglController> }
const panes: Pane[] = []

function pane(name: string): Pane {
  const state = { name, hidden: false, disposed: false } as Pane
  const terminal = { rows: 24, options: {}, refresh: () => undefined, loadAddon: () => undefined }
  state.controller = createTerminalWebglController({
    terminal: terminal as never,
    isDisposed: () => state.disposed,
    isHidden: () => state.hidden
  })
  panes.push(state)
  return state
}

const load = (p: Pane): void => p.controller.load()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  vi.runAllTimers()
  for (const p of panes.splice(0)) p.controller.release()
  vi.useRealTimers()
})

describe('OXE-504 · one WebGL context per task', () => {
  test('os contextos pedidos na mesma tarefa são criados um por tarefa', () => {
    const [a, b, c] = [pane('a'), pane('b'), pane('c')]
    vi.runAllTimers()
    // Three panes shown together ask in the same task.
    load(a); load(b); load(c)
    expect(a.controller.hasAddon()).toBe(true)
    expect(b.controller.hasAddon()).toBe(false)
    expect(c.controller.hasAddon()).toBe(false)
    vi.advanceTimersToNextTimer()
    expect(b.controller.hasAddon()).toBe(true)
    expect(c.controller.hasAddon()).toBe(false)
    vi.advanceTimersToNextTimer()
    expect(c.controller.hasAddon()).toBe(true)
    expect(getActiveWebglContextCount()).toBeGreaterThanOrEqual(3)
    // Asking again while waiting or once created never makes a second addon.
    load(a)
    expect(a.controller.hasAddon()).toBe(true)
  })

  test('um pane escondido ou fechado antes da vez não cria contexto', () => {
    const [a, b, c] = [pane('a'), pane('b'), pane('c')]
    vi.runAllTimers()
    load(a); load(b); load(c)
    b.hidden = true
    c.disposed = true
    vi.runAllTimers()
    expect(a.controller.hasAddon()).toBe(true)
    expect(b.controller.hasAddon()).toBe(false)
    expect(c.controller.hasAddon()).toBe(false)
    // Shown again, the hidden pane gets its context.
    b.hidden = false
    load(b)
    expect(b.controller.hasAddon()).toBe(true)
  })

  test('um pedido sozinho cria o contexto na hora', () => {
    const a = pane('a')
    vi.runAllTimers()
    load(a)
    expect(a.controller.hasAddon()).toBe(true)
  })

  test('de volta ao OxeCode, os panes adiados ganham o contexto cada um num momento ocioso próprio', () => {
    const idle: Array<() => void> = []
    vi.stubGlobal('requestIdleCallback', (cb: () => void) => { idle.push(cb); return idle.length })
    try {
      const [a, b, c] = [pane('a'), pane('b'), pane('c')]
      vi.runAllTimers()
      a.controller.load(true); b.controller.load(true); c.controller.load(true)
      // No context in the task that showed them: each waits for an idle moment of its own (the active pane is not
      // deferred by TerminalView, OXE-504).
      expect([a, b, c].map(p => p.controller.hasAddon())).toEqual([false, false, false])
      expect(idle).toHaveLength(1)
      idle.shift()!()
      expect([a, b, c].map(p => p.controller.hasAddon())).toEqual([true, false, false])
      idle.shift()!()
      expect([a, b, c].map(p => p.controller.hasAddon())).toEqual([true, true, false])
      // A pane hidden again before its turn creates nothing.
      c.hidden = true
      idle.shift()!()
      expect(c.controller.hasAddon()).toBe(false)
      expect(idle).toHaveLength(0)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('returnedToCodeWithin is true only shortly after OxeCode comes back from another view', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(10_000)
    try {
      setShownView('thread')
      expect(returnedToCodeWithin(1_500)).toBe(false)
      setShownView('code')
      expect(returnedToCodeWithin(1_500)).toBe(true)
      now.mockReturnValue(12_000)
      expect(returnedToCodeWithin(1_500)).toBe(false)
    } finally {
      now.mockRestore()
    }
  })

  test('um pane recolhido pelo LRU, mostrado de novo, ganha o WebGL e volta na mesma tarefa, nunca vazio à espera do ocioso', () => {
    const idle: Array<() => void> = []
    vi.stubGlobal('requestIdleCallback', (cb: () => void) => { idle.push(cb); return idle.length })
    try {
      const element = { style: { display: '' } }
      const renderService = { paused: false, _handleIntersectionChange(entry: { isIntersecting: boolean }) { this.paused = !entry.isIntersecting } }
      const state = { hidden: false }
      const shownAgain = vi.fn()
      const controller = createTerminalWebglController({
        terminal: { element, rows: 24, options: {}, refresh: () => undefined, loadAddon: () => undefined, _core: { _renderService: renderService } } as never,
        isDisposed: () => false,
        isHidden: () => state.hidden,
        onShownAgain: shownAgain
      })
      vi.runAllTimers()
      controller.load()
      expect(controller.hasAddon()).toBe(true)
      // Evicted by the LRU inside OxeCode, the hidden pane is collapsed with its renderer paused (OXE-507).
      state.hidden = true
      controller.release({ collapse: true })
      expect([element.style.display, renderService.paused]).toEqual(['none', true])
      // Shown again, even as a non-active pane back from another view: a collapsed pane has nothing on screen, so it
      // does not wait for idle (QA-Code blank frames); it is expanded, gets WebGL and resumes in the same call.
      state.hidden = false
      vi.runAllTimers()
      controller.load(true)
      expect([element.style.display, renderService.paused, controller.hasAddon()]).toEqual(['', false, true])
      expect(idle).toHaveLength(0)
      expect(shownAgain).toHaveBeenCalledTimes(1)
      controller.release()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('saindo do OxeCode o pane escondido pausa o renderer sem recolher; na volta ganha o WebGL na mesma tarefa e só então retoma', () => {
    const idle: Array<() => void> = []
    vi.stubGlobal('requestIdleCallback', (cb: () => void) => { idle.push(cb); return idle.length })
    try {
      const element = { style: { display: '' } }
      const draw = vi.fn()
      const dom = { _widthCache: {}, renderRows: draw }
      const renderService = { _renderer: { value: dom }, _needsFullRefresh: false, paused: false, _handleIntersectionChange(entry: { isIntersecting: boolean }) { this.paused = !entry.isIntersecting } }
      const pausedAtLoad: boolean[] = []
      const state = { hidden: false }
      const shownAgain = vi.fn()
      const terminal = { element, rows: 24, options: {}, refresh: () => undefined, loadAddon: () => { pausedAtLoad.push(renderService.paused) }, _core: { _renderService: renderService } }
      const controller = createTerminalWebglController({ terminal: terminal as never, isDisposed: () => false, isHidden: () => state.hidden, onShownAgain: shownAgain })
      vi.runAllTimers()
      controller.load()
      expect(controller.hasAddon()).toBe(true)

      // Leaving OxeCode: the idle GPU-only release pauses the renderer and leaves the element in place.
      state.hidden = true
      controller.release({ pause: true })
      expect([element.style.display, renderService.paused, controller.isCollapsed(), controller.isRendererPaused()]).toEqual(['', true, false, true])

      // A queued selection redraw bypasses the paused service in xterm 6.
      dom.renderRows(0, 23)
      expect(draw).not.toHaveBeenCalled()
      expect(renderService._needsFullRefresh).toBe(true)

      // Shown again as a non-active pane: paused, it has nothing on screen, so it does not wait for idle.
      state.hidden = false
      vi.runAllTimers()
      controller.load(true)
      expect(dom.renderRows).toBe(draw)
      expect(idle).toHaveLength(0)
      // WebGL went in while still paused; the renderer resumed after it, once.
      expect(pausedAtLoad.at(-1)).toBe(true)
      expect([renderService.paused, controller.hasAddon(), controller.isRendererPaused()]).toEqual([false, true, false])
      expect(shownAgain).toHaveBeenCalledTimes(1)

      // The active pane, shown again at once, resumes in the same call, also after its WebGL.
      state.hidden = true
      controller.release({ pause: true })
      state.hidden = false
      vi.runAllTimers()
      controller.load()
      expect(pausedAtLoad.at(-1)).toBe(true)
      expect([renderService.paused, controller.hasAddon()]).toEqual([false, true])
      // A plain release (a visible pane) neither collapses nor pauses.
      controller.release()
      expect([element.style.display, renderService.paused]).toEqual(['', false])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
