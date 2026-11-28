import { act, render, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createWarmWebglPool } from '../../src/components/Terminal/webglPool'
import { MAX_BUFFERED_BYTES } from '../../src/components/Terminal/terminalWriteScheduler'
import { TerminalView } from '../../src/components/Terminal/TerminalView'
import { TERMINAL_PREFS_DEFAULTS } from '../../src/store/terminal-prefs.store'

/**
 * OXE-496 · A hidden pane keeps its output paused, up to MAX_BUFFERED_BYTES. Past that cap only the tail survives and
 * the view clears its screen before writing it. A full-screen TUI (Claude Code, Codex) only redraws the cells that
 * change, so the pane came back blank or half drawn until a real resize. Now the view asks for a whole frame with a
 * real size bounce (one row shorter, then back); a shell on the normal screen is left alone.
 */

const dataHandlers = new Map<string, (event: { paneId: string; data: string }) => void>()
const buffer = { active: { type: 'normal' as 'normal' | 'alternate', baseY: 0, viewportY: 0, cursorY: 0, length: 0, getLine: vi.fn(() => null) } }
const written: string[] = []

vi.mock('@xterm/xterm', () => ({
  Terminal: vi.fn().mockImplementation(function () {
    return {
      cols: 120,
      rows: 32,
      options: {},
      loadAddon: vi.fn(),
      registerLinkProvider: vi.fn(() => ({ dispose: vi.fn() })),
      open: vi.fn(),
      write: vi.fn((data: string, cb?: () => void) => { written.push(data); cb?.() }),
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
      buffer,
      _core: { viewport: { syncScrollArea: vi.fn() } },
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

describe('OXE-496 · a cleared full-screen TUI is asked to repaint when its pane is shown again', () => {
  beforeEach(() => {
    dataHandlers.clear()
    written.length = 0
    buffer.active.type = 'normal'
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
        onData: vi.fn((paneId: string, cb: (event: { paneId: string; data: string }) => void) => {
          dataHandlers.set(paneId, cb)
          return vi.fn(() => { dataHandlers.delete(paneId) })
        }),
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

  async function hideFloodAndReveal(screen: 'alternate' | 'normal'): Promise<ReturnType<typeof vi.fn>> {
    const onResize = vi.fn()
    const pool = createWarmWebglPool({ maxWarm: 8, idleMs: 60_000 })
    const hostA = document.body.appendChild(document.createElement('div'))
    const hostB = document.body.appendChild(document.createElement('div'))
    hostA.className = 'workspace-host'
    hostB.className = 'workspace-host workspace-host-hidden'
    render(createElement(TerminalView, { paneId: 'pane-tui', workspaceId: 'ws-a', isRunning: true, themeId: 'dracula', prefs: TERMINAL_PREFS_DEFAULTS, warmPool: pool, onInput: vi.fn(), onResize }), { container: hostA })
    await flushMicrotasks()
    buffer.active.type = screen

    // Another workspace is shown: the pane stays warm (inside OxeCode) and its writes pause.
    hostA.classList.add('workspace-host-hidden')
    hostB.classList.remove('workspace-host-hidden')
    await flushMicrotasks()
    // A busy TUI keeps redrawing a spinner cell while it is hidden, past the paused cap.
    const delta = '\x1b[2;1H' + 'spinner '.repeat(64)
    for (let sent = 0; sent <= MAX_BUFFERED_BYTES + 4096; sent += delta.length) dataHandlers.get('pane-tui')?.({ paneId: 'pane-tui', data: delta })
    onResize.mockClear()

    // Back to the workspace.
    hostB.classList.add('workspace-host-hidden')
    hostA.classList.remove('workspace-host-hidden')
    await flushMicrotasks()
    await waitFor(() => expect(written.some(chunk => chunk.startsWith('\x1b[2J\x1b[H'))).toBe(true))
    return onResize
  }

  test('a hidden full-screen TUI whose buffer overflowed gets a real size bounce on reveal, ending at the view size', async () => {
    const onResize = await hideFloodAndReveal('alternate')
    await waitFor(() => expect(onResize).toHaveBeenCalledWith(120, 31))
    await waitFor(() => expect(onResize).toHaveBeenLastCalledWith(120, 32))
    // One request per reveal, not one per flushed slice.
    expect(onResize.mock.calls.filter(([, rows]) => rows === 31)).toHaveLength(1)
  })

  test('a shell on the normal screen is not nudged when its pane is shown again', async () => {
    const onResize = await hideFloodAndReveal('normal')
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(onResize.mock.calls.filter(([, rows]) => rows === 31)).toHaveLength(0)
  })
})
