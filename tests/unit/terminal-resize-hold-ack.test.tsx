import { act, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { FLOW_CONTROL_HIGH_WATERMARK, PtyFlowControl } from '../../electron/main/workers/ptyFlowControl'
import { PTY_RESIZE_DEBOUNCE_MS } from '../../src/components/Terminal/resizeDebounce'
import { RESIZE_REDRAW_SETTLE_MS } from '../../src/components/Terminal/resizeRedrawGuard'
import { TerminalView } from '../../src/components/Terminal/TerminalView'
import { TERMINAL_PREFS_DEFAULTS } from '../../src/store/terminal-prefs.store'
import { useTerminalStore } from '../../src/store/terminal.store'

/**
 * OXE-540 · After a width change, an agent CLI on the normal buffer (Antigravity, Gemini, Claude Code: Ink) clears the
 * screen and redraws its whole history at the new width. The resize guard (OXE-471/473) holds that redraw off screen
 * and writes it once. It did not acknowledge what it held, so flow control (OXE-483) paused the PTY at 100k unacked
 * chars: the redraw stalled half way and the guard waited out its 3.5–14 s quiet windows with the old width on screen
 * (the PO's cli.mp4, f24–f33 and f36–f38). Held bytes are now acknowledged as they arrive, and once only.
 */

const mockState = {
  nextCols: 120,
  nextRows: 32,
  activeTerminal: null as { cols: number; rows: number } | null,
  resizeCallback: null as (() => void) | null,
  onDataHandler: null as ((event: { paneId: string; data: string }) => void) | null,
  writeSpy: vi.fn((_data: string, cb?: () => void) => cb?.())
}

/** The pane before the resize: a long conversation at 120 columns with the agent's prompt and footer at the bottom. */
const VIEWPORT = [
  ...Array.from({ length: 30 }, (_, i) => `history entry ${i} W120| the agent wrapped this turn at the old width`),
  '> Type your message or @path/to/file',
  '? for shortcuts      auto · Gemini 4 Neon · high'
]

vi.mock('@xterm/xterm', () => ({
  Terminal: vi.fn().mockImplementation(function () {
    const instance = {
      cols: 120,
      rows: 32,
      options: {},
      loadAddon: vi.fn(),
      registerLinkProvider: vi.fn(() => ({ dispose: vi.fn() })),
      open: vi.fn(),
      write: mockState.writeSpy,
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
      buffer: {
        active: {
          type: 'normal', baseY: 0, viewportY: 0, cursorY: 0, length: 0,
          getLine: vi.fn((y: number) => (VIEWPORT[y] === undefined ? null : { translateToString: () => VIEWPORT[y] }))
        }
      },
      onData: vi.fn(() => ({ dispose: vi.fn() }))
    }
    mockState.activeTerminal = instance
    return instance
  })
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: vi.fn().mockImplementation(function () {
    return {
      fit: vi.fn(() => {
        if (mockState.activeTerminal) {
          mockState.activeTerminal.cols = mockState.nextCols
          mockState.activeTerminal.rows = mockState.nextRows
        }
      }),
      proposeDimensions: vi.fn(() => ({ cols: mockState.nextCols, rows: mockState.nextRows }))
    }
  })
}))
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

const PANE = 'pane-agent-540'
const ackSink: { current: ((chars: number) => void) | null } = { current: null }
const STUB = '\x1b[?2026h\x1b[2J\x1b[3J\x1b[H? for shortcuts\x1b[?2026l'
const HISTORY_CHUNK = 'history entry W60| the agent wraps this turn again\r\n'.repeat(400) // ~21 KB, a pty-host batch well under the 100k high watermark
const PROMPT = '> Type your message or @path/to/file\r\n? for shortcuts      auto · Gemini 4 Neon · high'

/** The PTY side: pty-host's own flow controller, fed what the "agent" prints and acked by the view, as in production. */
function createPtySide(): { fc: PtyFlowControl; pauses: () => number; acked: () => number; delivered: () => number; print: (data: string) => boolean } {
  let pauses = 0, acked = 0, delivered = 0
  const fc = new PtyFlowControl({ pause: () => { pauses++ }, resume: () => undefined }, { attached: true, watchdogMs: 0 })
  // The view took `terminal.ack` at mount; it forwards to whatever side is plugged in now.
  ackSink.current = (chars) => { acked += chars; fc.ack(chars) }
  return {
    fc,
    pauses: () => pauses,
    acked: () => acked,
    delivered: () => delivered,
    // A paused PTY is not read: the agent's write blocks and nothing reaches the view.
    print: (data) => {
      if (fc.isPaused) return false
      fc.onData(data.length)
      delivered += data.length
      act(() => { mockState.onDataHandler?.({ paneId: PANE, data }) })
      return true
    }
  }
}

describe('OXE-540 · a held resize redraw never stalls the agent behind flow control', () => {
  beforeEach(() => {
    mockState.nextCols = 120
    mockState.nextRows = 32
    mockState.activeTerminal = null
    mockState.resizeCallback = null
    mockState.onDataHandler = null
    mockState.writeSpy.mockReset().mockImplementation((_data: string, cb?: () => void) => cb?.())
    ackSink.current = null
    global.ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {
        mockState.resizeCallback = () => this.callback([], this as unknown as ResizeObserver)
      }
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
        onData: vi.fn((_paneId: string, cb: (event: { paneId: string; data: string }) => void) => {
          mockState.onDataHandler = cb
          return vi.fn()
        }),
        onExit: vi.fn(() => vi.fn()),
        onActivity: vi.fn(() => vi.fn()),
        ack: vi.fn((_paneId: string, chars: number) => { ackSink.current?.(chars) })
      },
      clipboard: { saveImageToTemp: vi.fn().mockResolvedValue(null), readText: vi.fn().mockResolvedValue(''), writeText: vi.fn().mockResolvedValue(true) }
    } as unknown as typeof window.oxe
  })
  afterEach(() => {
    useTerminalStore.setState({ panes: {}, pendingCommands: {}, activePaneId: null })
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  /** Mounts the view at 120×32, then narrows the pane to 60 columns (a split) and lets the PTY resize go out. */
  async function mountAndSplit(): Promise<{ onResize: ReturnType<typeof vi.fn>; unmount: () => void }> {
    const onResize = vi.fn()
    const host = document.body.appendChild(document.createElement('div'))
    host.className = 'workspace-host'
    const view = render(createElement(TerminalView, { paneId: PANE, workspaceId: 'ws-540', isRunning: true, themeId: 'dracula', prefs: TERMINAL_PREFS_DEFAULTS, onInput: vi.fn(), onResize }), { container: host })
    await flushMicrotasks()
    act(() => { vi.advanceTimersByTime(300) })
    expect(onResize).toHaveBeenCalledWith(120, 32)
    mockState.nextCols = 60
    act(() => { mockState.resizeCallback?.(); vi.advanceTimersByTime(20) })
    act(() => { vi.advanceTimersByTime(PTY_RESIZE_DEBOUNCE_MS) })
    expect(onResize).toHaveBeenLastCalledWith(60, 32)
    mockState.writeSpy.mockClear()
    return { onResize, unmount: () => view.unmount() }
  }

  test('held redraw bytes are acknowledged as they arrive', async () => {
    vi.useFakeTimers()
    const { unmount } = await mountAndSplit()
    const pty = createPtySide()
    expect(pty.print(STUB)).toBe(true)
    act(() => { vi.advanceTimersByTime(200) })
    for (let i = 0; i < 10; i++) expect(pty.print(HISTORY_CHUNK)).toBe(true)
    // Still held off screen (no write yet), but already consumed as far as flow control is concerned.
    expect(mockState.writeSpy).not.toHaveBeenCalled()
    expect(pty.acked()).toBeGreaterThanOrEqual(pty.delivered() - 5_000)
    expect(pty.fc.unacknowledgedChars).toBeLessThan(FLOW_CONTROL_HIGH_WATERMARK)
    unmount()
  })

  test('a held 600 KB redraw never pauses the PTY', async () => {
    vi.useFakeTimers()
    const { unmount } = await mountAndSplit()
    const pty = createPtySide()
    expect(pty.print(STUB)).toBe(true)
    act(() => { vi.advanceTimersByTime(200) })
    // Thirty history batches, six times the 100k high watermark, then the prompt and footer.
    for (let i = 0; i < 30; i++) {
      expect(pty.print(HISTORY_CHUNK), `history batch ${i + 1} reaches the view`).toBe(true)
      if (i % 5 === 4) act(() => { vi.advanceTimersByTime(30) })
    }
    expect(pty.print(PROMPT), 'the final prompt reaches the view while the guard holds').toBe(true)
    expect(pty.pauses()).toBe(0)
    expect(mockState.writeSpy).not.toHaveBeenCalled()
    // The bottom anchor is back: one atomic write, a short settle after the prompt, not a multi-second quiet window.
    act(() => { vi.advanceTimersByTime(RESIZE_REDRAW_SETTLE_MS) })
    expect(mockState.writeSpy).toHaveBeenCalledTimes(1)
    const [payload] = mockState.writeSpy.mock.calls[0] as [string]
    expect(payload.startsWith('\x1b[?2026h')).toBe(true)
    expect(payload).toContain('? for shortcuts      auto')
    expect(payload.length).toBeGreaterThan(600 * 1024)
    unmount()
  })

  test('the atomic flush is not acknowledged twice', async () => {
    vi.useFakeTimers()
    const { unmount } = await mountAndSplit()
    const pty = createPtySide()
    pty.print(STUB)
    act(() => { vi.advanceTimersByTime(200) })
    for (let i = 0; i < 10; i++) pty.print(HISTORY_CHUNK)
    pty.print(PROMPT)
    act(() => { vi.advanceTimersByTime(RESIZE_REDRAW_SETTLE_MS) })
    expect(mockState.writeSpy).toHaveBeenCalledTimes(1)
    // Unmount flushes the ack batcher: every char the PTY sent is acknowledged exactly once.
    unmount()
    expect(pty.acked()).toBe(pty.delivered())
    expect(pty.fc.unacknowledgedChars).toBe(0)
  })
})
