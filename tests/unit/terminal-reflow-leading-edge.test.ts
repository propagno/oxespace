/**
 * OXE-508 · A lone cols resize reflows at once; a drag still reflows once more, 100 ms after its last event.
 * The 100 ms drag debounce itself stays pinned by tests/unit/oxe484-perf-terminal-a2.test.ts.
 */
import { describe, expect, test, vi } from 'vitest'
import type { FitAddon } from '@xterm/addon-fit'
import type { Terminal } from '@xterm/xterm'
import {
  COLS_REFLOW_DEBOUNCE_MS,
  createTerminalFitController,
  createTerminalReflowDebouncer
} from '../../src/components/Terminal/terminalReflowDebouncer'
import { createPtyResizeDebouncer } from '../../src/components/Terminal/resizeDebounce'

function clock() {
  let now = 0
  const timers: Array<{ at: number; fn: () => void; id: number }> = []
  let nextId = 1
  return {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => { const id = nextId++; timers.push({ at: now + ms, fn, id }); return id as unknown as ReturnType<typeof setTimeout> },
    clearTimer: (id: ReturnType<typeof setTimeout>) => { const i = timers.findIndex(t => t.id === (id as unknown as number)); if (i >= 0) timers.splice(i, 1) },
    advance(ms: number) {
      const until = now + ms
      for (;;) {
        timers.sort((a, b) => a.at - b.at)
        const next = timers[0]
        if (!next || next.at > until) break
        timers.shift()
        now = next.at
        next.fn()
      }
      now = until
    }
  }
}

function debouncerOn(c: ReturnType<typeof clock>, bufferLines = 500) {
  let size = { cols: 120, rows: 32 }
  const applyRows = vi.fn((rows: number) => { size = { ...size, rows } })
  const applyColsAndRows = vi.fn((cols: number, rows: number) => { size = { cols, rows } })
  const debouncer = createTerminalReflowDebouncer({
    getBufferLength: () => bufferLines,
    getCurrentSize: () => size,
    applyRows,
    applyColsAndRows,
    now: c.now,
    setTimer: c.setTimer,
    clearTimer: c.clearTimer
  })
  return { debouncer, applyRows, applyColsAndRows, size: () => size }
}

describe('OXE-508 · leading-edge cols reflow', () => {
  test('resize isolado de colunas aplica o reflow na hora', () => {
    const c = clock()
    const { debouncer, applyColsAndRows } = debouncerOn(c)
    // A window that widens once (maximize, restore, setSize) on a full scrollback.
    expect(debouncer.resize(160, 32)).toBe('leading-cols')
    expect(applyColsAndRows).toHaveBeenCalledTimes(1)
    expect(applyColsAndRows).toHaveBeenLastCalledWith(160, 32, false)
    expect(debouncer.hasPending()).toBe(false)
    // Nothing more lands later: no trailing reflow for a lone resize.
    c.advance(COLS_REFLOW_DEBOUNCE_MS * 3)
    expect(applyColsAndRows).toHaveBeenCalledTimes(1)
    // Two seconds later the window narrows once: again at once.
    c.advance(2_000)
    expect(debouncer.resize(110, 32)).toBe('leading-cols')
    expect(applyColsAndRows).toHaveBeenCalledTimes(2)
    expect(applyColsAndRows).toHaveBeenLastCalledWith(110, 32, false)
    debouncer.dispose()
  })

  test('um arrasto reflowa no primeiro evento e uma vez no fim, com o tamanho final exato', () => {
    const c = clock()
    const { debouncer, applyColsAndRows } = debouncerOn(c)
    const outcomes: string[] = []
    for (const cols of [124, 130, 137, 145, 152, 160]) {
      outcomes.push(debouncer.resize(cols, 32))
      c.advance(16)
    }
    expect(outcomes).toEqual(['leading-cols', 'debounced-cols', 'debounced-cols', 'debounced-cols', 'debounced-cols', 'debounced-cols'])
    expect(applyColsAndRows).toHaveBeenCalledTimes(1)
    // 16 ms already passed since the last event; the trailing reflow lands 100 ms after it.
    c.advance(COLS_REFLOW_DEBOUNCE_MS - 16 - 1)
    expect(applyColsAndRows).toHaveBeenCalledTimes(1)
    c.advance(1)
    expect(applyColsAndRows).toHaveBeenCalledTimes(2)
    expect(applyColsAndRows).toHaveBeenLastCalledWith(160, 32, true)
    debouncer.dispose()
  })

  test('um resize logo depois de outro (rows ou mesmo tamanho) continua no debounce', () => {
    const c = clock()
    const { debouncer, applyColsAndRows, applyRows } = debouncerOn(c)
    expect(debouncer.resize(120, 40)).toBe('immediate-rows')
    expect(applyRows).toHaveBeenCalledWith(40, { deferPty: false })
    c.advance(30)
    expect(debouncer.resize(100, 40)).toBe('debounced-cols')
    expect(applyColsAndRows).not.toHaveBeenCalled()
    c.advance(COLS_REFLOW_DEBOUNCE_MS)
    expect(applyColsAndRows).toHaveBeenCalledTimes(1)
    // A same-size request is part of the drag too.
    c.advance(500)
    expect(debouncer.resize(100, 40)).toBe('unchanged')
    c.advance(20)
    expect(debouncer.resize(90, 40)).toBe('debounced-cols')
    // After a quiet window it is a lone resize again.
    c.advance(COLS_REFLOW_DEBOUNCE_MS)
    expect(applyColsAndRows).toHaveBeenCalledTimes(2)
    c.advance(COLS_REFLOW_DEBOUNCE_MS)
    expect(debouncer.resize(130, 40)).toBe('leading-cols')
    expect(applyColsAndRows).toHaveBeenCalledTimes(3)
    debouncer.dispose()
  })

  test('leadingQuietMs 0 keeps the plain 100 ms debounce, and small buffers stay immediate', () => {
    const c = clock()
    let size = { cols: 120, rows: 32 }
    const applyColsAndRows = vi.fn((cols: number, rows: number) => { size = { cols, rows } })
    const off = createTerminalReflowDebouncer({ getBufferLength: () => 500, getCurrentSize: () => size, applyRows: vi.fn(), applyColsAndRows, leadingQuietMs: 0, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer })
    expect(off.resize(160, 32)).toBe('debounced-cols')
    c.advance(COLS_REFLOW_DEBOUNCE_MS)
    expect(applyColsAndRows).toHaveBeenCalledWith(160, 32, true)
    const small = debouncerOn(c, 40)
    expect(small.debouncer.resize(150, 32)).toBe('immediate-full')
  })

  test('o fit controller reflowa um alargamento isolado no mesmo fit e informa o PTY', () => {
    const c = clock()
    const proposed = { cols: 120, rows: 32 }
    const terminal = {
      cols: 120,
      rows: 32,
      buffer: { active: { type: 'normal', viewportY: 400, baseY: 400, length: 500 }, normal: { length: 500 } },
      resize: vi.fn((cols: number, rows: number) => { terminal.cols = cols; terminal.rows = rows }),
      refresh: vi.fn(),
      scrollToBottom: vi.fn(),
      scrollToLine: vi.fn()
    }
    const fitAddon = {
      proposeDimensions: vi.fn(() => ({ ...proposed })),
      fit: vi.fn(() => { terminal.cols = proposed.cols; terminal.rows = proposed.rows })
    }
    const emitted: Array<[number, number]> = []
    const resizeDebouncer = createPtyResizeDebouncer({ onEmit: (cols, rows) => emitted.push([cols, rows]), setTimer: c.setTimer, clearTimer: c.clearTimer })
    const notified = { cols: 0, rows: 0 }
    const controller = createTerminalFitController({
      terminal: terminal as unknown as Terminal,
      fitAddon: fitAddon as unknown as FitAddon,
      notified,
      resizeDebouncer,
      getFixedSize: () => null,
      isHidden: () => false,
      isDisposed: () => false,
      reportResize: (cols, rows) => { resizeDebouncer.report(cols, rows) }
    })
    controller.fit()
    expect(emitted).toEqual([[120, 32]])
    fitAddon.fit.mockClear()
    // Two seconds later the window widens once.
    c.advance(2_000)
    proposed.cols = 160
    controller.fit()
    expect(fitAddon.fit).toHaveBeenCalledTimes(1)
    expect(terminal.cols).toBe(160)
    expect(terminal.refresh).toHaveBeenCalled()
    c.advance(COLS_REFLOW_DEBOUNCE_MS * 3)
    expect(fitAddon.fit).toHaveBeenCalledTimes(1)
    expect(emitted[emitted.length - 1]).toEqual([160, 32])
    controller.dispose()
  })
})
