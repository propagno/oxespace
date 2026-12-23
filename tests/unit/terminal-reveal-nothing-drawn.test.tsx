import { act, render, waitFor } from '@testing-library/react'
import { WebglAddon } from '@xterm/addon-webgl'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createWarmWebglPool } from '../../src/components/Terminal/webglPool'
import { TerminalView } from '../../src/components/Terminal/TerminalView'
import { TERMINAL_PREFS_DEFAULTS } from '../../src/store/terminal-prefs.store'

/**
 * OXE-504 · QA-Code (run 46297690232): a pane the warm pool evicted inside OxeCode is collapsed with its renderer
 * paused, so it has nothing on screen. Shown again, it waited for the two reveal frames (OXE-443) before its WebGL,
 * and every switch showed it empty for two frames. Now it gets WebGL and its display back in the task that shows it;
 * only the fit waits for the frames.
 */

interface FakeTerminal { element: HTMLElement; paused: boolean }
const terminals: FakeTerminal[] = []

vi.mock('@xterm/xterm', () => ({
  Terminal: vi.fn().mockImplementation(function () {
    const element = document.createElement('div')
    const renderService = { _handleIntersectionChange(entry: { isIntersecting: boolean }) { state.paused = !entry.isIntersecting } }
    const state: FakeTerminal = { element, paused: false }
    terminals.push(state)
    return {
      cols: 120,
      rows: 32,
      options: {},
      element,
      loadAddon: vi.fn(),
      registerLinkProvider: vi.fn(() => ({ dispose: vi.fn() })),
      open: vi.fn(),
      write: vi.fn((_data: string, cb?: () => void) => cb?.()),
      focus: vi.fn(),
      dispose: vi.fn(),
      paste: vi.fn(),
      input: vi.fn(),
      modes: { bracketedPasteMode: true, mouseTrackingMode: 'none' },
      refresh: vi.fn(),
      clear: vi.fn(),
      reset: vi.fn(),
      scrollLines: vi.fn(),
      unicode: { activeVersion: '6' },
      scrollToBottom: vi.fn(),
      scrollToLine: vi.fn(),
      attachCustomKeyEventHandler: vi.fn(),
      attachCustomWheelEventHandler: vi.fn(),
      parser: { registerOscHandler: vi.fn(() => ({ dispose: vi.fn() })) },
      getSelection: vi.fn(() => ''),
      clearSelection: vi.fn(),
      onSelectionChange: vi.fn(() => ({ dispose: vi.fn() })),
      buffer: { active: { type: 'normal', baseY: 0, viewportY: 0, cursorY: 0, length: 0, getLine: vi.fn(() => null) } },
      _core: { viewport: { syncScrollArea: vi.fn() }, _renderService: renderService },
      onData: vi.fn(() => ({ dispose: vi.fn() }))
    }
  })
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: vi.fn().mockImplementation(function () { return { fit: vi.fn() } }) }))
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: vi.fn() }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: vi.fn() }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: vi.fn().mockImplementation(function () { return { onContextLoss: vi.fn(), dispose: vi.fn() } }) }))
vi.mock('@xterm/addon-search', () => ({
  SearchAddon: vi.fn().mockImplementation(function () {
    return { findNext: vi.fn(), findPrevious: vi.fn(), clearDecorations: vi.fn(), onDidChangeResults: vi.fn(() => ({ dispose: vi.fn() })), dispose: vi.fn() }
  })
}))

const flushMicrotasks = async (): Promise<void> => {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
}

describe('OXE-504 · a pane with nothing drawn is never shown empty while it waits', () => {
  beforeEach(() => {
    terminals.length = 0
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) =>
      type === 'webgl2' ? ({ getExtension: () => null } as unknown as WebGL2RenderingContext) : null
    ) as unknown as typeof HTMLCanvasElement.prototype.getContext)
    global.ResizeObserver = class {
      observe(): void {}
      disconnect(): void {}
      unobserve(): void {}
      takeRecords(): ResizeObserverEntry[] { return [] }
    }
    window.oxe = {
      app: { version: '1.6.3', platform: 'win32' },
      workspace: {} as typeof window.oxe.workspace,
      terminal: {
        start: vi.fn(), write: vi.fn(), resize: vi.fn(), stop: vi.fn(), restart: vi.fn(),
        attach: vi.fn().mockResolvedValue({ running: true, seq: 1, prologue: '', replay: '', truncated: false, altScreen: false }),
        detach: vi.fn().mockResolvedValue({ seq: 1 }),
        status: vi.fn().mockResolvedValue({ running: true, seq: 1, altScreen: false }),
        onData: vi.fn(() => vi.fn()),
        onExit: vi.fn(() => vi.fn()),
        onActivity: vi.fn(() => vi.fn())
      },
      clipboard: { saveImageToTemp: vi.fn().mockResolvedValue(null), readText: vi.fn().mockResolvedValue(''), writeText: vi.fn().mockResolvedValue(true) }
    } as unknown as typeof window.oxe
  })
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  test('evicted by the LRU inside OxeCode it is collapsed; shown again it gets WebGL and its display before any frame', async () => {
    const pool = createWarmWebglPool({ maxWarm: 1, idleMs: 60_000 })
    const hostA = document.body.appendChild(document.createElement('div'))
    const hostB = document.body.appendChild(document.createElement('div'))
    hostA.className = 'workspace-host'
    hostB.className = 'workspace-host workspace-host-hidden'
    const view = (paneId: string, workspaceId: string) => createElement(TerminalView, { paneId, workspaceId, isRunning: true, themeId: 'dracula', prefs: TERMINAL_PREFS_DEFAULTS, warmPool: pool, onInput: vi.fn(), onResize: vi.fn() })
    render(view('pane-a', 'ws-a'), { container: hostA })
    await flushMicrotasks()
    await waitFor(() => expect(WebglAddon).toHaveBeenCalledTimes(1))
    const [a] = terminals

    // Workspace B is shown and its pane takes the only warm slot: pane A, hidden inside OxeCode, is collapsed.
    hostA.classList.add('workspace-host-hidden')
    hostB.classList.remove('workspace-host-hidden')
    render(view('pane-b', 'ws-b'), { container: hostB })
    await flushMicrotasks()
    await waitFor(() => expect(WebglAddon).toHaveBeenCalledTimes(2))
    expect([a.element.style.display, a.paused]).toEqual(['none', true])

    // Back to A with no animation frame running: WebGL, display and renderer come back in the showing task.
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
    hostB.classList.add('workspace-host-hidden')
    hostA.classList.remove('workspace-host-hidden')
    await flushMicrotasks()
    expect(WebglAddon).toHaveBeenCalledTimes(3)
    expect([a.element.style.display, a.paused]).toEqual(['', false])
    pool.dispose()
  })
})
