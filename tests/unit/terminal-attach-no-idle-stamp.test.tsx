import { act, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { TerminalView } from '../../src/components/Terminal/TerminalView'
import { TERMINAL_PREFS_DEFAULTS } from '../../src/store/terminal-prefs.store'

/**
 * OXE-567 · On restart every pane showed "Idle" (fixed English) on the first line of its terminal, and a shell kept it in
 * its scrollback above the prompt (QA-Code run 46297696689, 002-restart-J6-after-500ms.png). The view wrote it when
 * the attach found no session yet. Nothing of the app's own goes into the terminal now; the status is in the chrome.
 */
const written: string[] = []

vi.mock('@xterm/xterm', () => ({
  Terminal: vi.fn().mockImplementation(function () {
    return {
      cols: 120, rows: 32, options: {},
      loadAddon: vi.fn(), registerLinkProvider: vi.fn(() => ({ dispose: vi.fn() })), open: vi.fn(),
      write: vi.fn((data: string, cb?: () => void) => { written.push(data); cb?.() }),
      focus: vi.fn(), dispose: vi.fn(), paste: vi.fn(), input: vi.fn(),
      modes: { bracketedPasteMode: true, mouseTrackingMode: 'none' },
      refresh: vi.fn(), clear: vi.fn(), reset: vi.fn(), scrollLines: vi.fn(), unicode: { activeVersion: '6' },
      scrollToBottom: vi.fn(), scrollToLine: vi.fn(), attachCustomKeyEventHandler: vi.fn(), attachCustomWheelEventHandler: vi.fn(),
      parser: { registerOscHandler: vi.fn(() => ({ dispose: vi.fn() })) },
      getSelection: vi.fn(() => ''), clearSelection: vi.fn(), onSelectionChange: vi.fn(() => ({ dispose: vi.fn() })),
      buffer: { active: { type: 'normal', baseY: 0, viewportY: 0, cursorY: 0, length: 0, getLine: vi.fn(() => null) } },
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

describe('OXE-567 · the terminal holds only what the program printed', () => {
  beforeEach(() => {
    written.length = 0
    global.ResizeObserver = class { observe(): void {} disconnect(): void {} unobserve(): void {} takeRecords(): ResizeObserverEntry[] { return [] } }
    window.oxe = {
      app: { version: '1.6.3', platform: 'win32' },
      workspace: {} as typeof window.oxe.workspace,
      terminal: {
        start: vi.fn(), write: vi.fn(), resize: vi.fn(), stop: vi.fn(), restart: vi.fn(),
        // The app has just reopened: main has no session for the pane yet (it starts right after).
        attach: vi.fn().mockResolvedValue({ running: false, seq: 0, prologue: '', replay: '', truncated: false, altScreen: false }),
        detach: vi.fn().mockResolvedValue({ seq: 0 }),
        status: vi.fn().mockResolvedValue({ running: false, seq: 0, altScreen: false }),
        onData: vi.fn(() => vi.fn()), onExit: vi.fn(() => vi.fn()), onActivity: vi.fn(() => vi.fn())
      },
      clipboard: { saveImageToTemp: vi.fn().mockResolvedValue(null), readText: vi.fn().mockResolvedValue(''), writeText: vi.fn().mockResolvedValue(true) }
    } as unknown as typeof window.oxe
  })
  afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = '' })

  test('attach sem sessão não escreve Idle no terminal', async () => {
    const host = document.body.appendChild(document.createElement('div'))
    host.className = 'workspace-host'
    const view = render(createElement(TerminalView, { paneId: 'pane-567', workspaceId: 'ws-567', isRunning: false, themeId: 'dracula', prefs: TERMINAL_PREFS_DEFAULTS, onInput: vi.fn(), onResize: vi.fn() }), { container: host })
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    expect(window.oxe.terminal.attach).toHaveBeenCalled()
    expect(written.filter(chunk => chunk.length > 0)).toEqual([])
    expect(written.join('')).not.toMatch(/Idle/i)
    view.unmount()
  })
})
