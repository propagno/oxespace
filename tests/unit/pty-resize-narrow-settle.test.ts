import { afterEach, describe, expect, test, vi } from 'vitest'
import { createPtyResizeDebouncer, PTY_NARROW_SETTLE_MS, PTY_RESIZE_DEBOUNCE_MS } from '../../src/components/Terminal/resizeDebounce'

/**
 * OXE-540 (residual) · 8 panes in a 1024 px window: a pane restored from maximized is 19 columns wide. The debouncer
 * dropped every grid under 20 columns as a layout transient, so the program in that pane kept drawing for the 93
 * columns it had while maximized (QA-Code run 46297696689, 038-light-narrow_J5-echo8-restored.png).
 */
describe('OXE-540 · a narrow grid that stays is the pane\'s real size', () => {
  afterEach(() => { vi.useRealTimers() })

  test('a pane restored to 19 columns tells its program after the settle time', () => {
    vi.useFakeTimers()
    const onEmit = vi.fn()
    const debouncer = createPtyResizeDebouncer({ onEmit })
    expect(debouncer.report(93, 30)).toBe('immediate')
    onEmit.mockClear()
    expect(debouncer.report(19, 30)).toBe('ignored')
    vi.advanceTimersByTime(PTY_NARROW_SETTLE_MS - 1)
    expect(onEmit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onEmit).toHaveBeenCalledTimes(1)
    expect(onEmit).toHaveBeenLastCalledWith(19, 30)
    expect(debouncer.lastEmitted()).toEqual({ cols: 19, rows: 30 })
    // The same size again changes nothing.
    expect(debouncer.report(19, 30)).toBe('ignored')
    vi.advanceTimersByTime(PTY_NARROW_SETTLE_MS * 2)
    expect(onEmit).toHaveBeenCalledTimes(1)
    debouncer.dispose()
  })

  test('a narrow strip during a layout change never reaches the program', () => {
    vi.useFakeTimers()
    const onEmit = vi.fn()
    const debouncer = createPtyResizeDebouncer({ onEmit })
    debouncer.report(120, 32)
    onEmit.mockClear()
    debouncer.report(12, 32)
    vi.advanceTimersByTime(40)
    debouncer.report(64, 32)
    vi.advanceTimersByTime(PTY_RESIZE_DEBOUNCE_MS + PTY_NARROW_SETTLE_MS)
    expect(onEmit).toHaveBeenCalledTimes(1)
    expect(onEmit).toHaveBeenLastCalledWith(64, 32)
    debouncer.dispose()
  })

  test('cancel (the pane hides) and dispose drop a narrow grid still settling', () => {
    vi.useFakeTimers()
    const onEmit = vi.fn()
    const debouncer = createPtyResizeDebouncer({ onEmit })
    debouncer.report(80, 24)
    onEmit.mockClear()
    debouncer.report(18, 24)
    debouncer.cancel()
    vi.advanceTimersByTime(PTY_NARROW_SETTLE_MS * 2)
    expect(onEmit).not.toHaveBeenCalled()
    debouncer.report(18, 24)
    debouncer.dispose()
    vi.advanceTimersByTime(PTY_NARROW_SETTLE_MS * 2)
    expect(onEmit).not.toHaveBeenCalled()
    expect(PTY_NARROW_SETTLE_MS).toBeGreaterThan(PTY_RESIZE_DEBOUNCE_MS)
  })
})

describe('OXE-582 · a hidden pane never sends a narrow grid', () => {
  afterEach(() => { vi.useRealTimers() })

  test('a grid under the minimums measured while the pane is hidden is not sent; shown, the same report is', () => {
    vi.useFakeTimers()
    const onEmit = vi.fn()
    let hidden = false
    const debouncer = createPtyResizeDebouncer({ onEmit, canSettleNarrow: () => !hidden })
    debouncer.report(120, 32)
    onEmit.mockClear()
    // The workspace goes behind OxeChat: its host collapses and the fit measures a sliver.
    hidden = true
    expect(debouncer.report(2, 1)).toBe('ignored')
    vi.advanceTimersByTime(PTY_NARROW_SETTLE_MS * 4)
    expect(onEmit, 'the program is not told a collapsed host is its size').not.toHaveBeenCalled()
    expect(debouncer.lastEmitted()).toEqual({ cols: 120, rows: 32 })
    // Visible and really narrow: OXE-540 still holds.
    hidden = false
    expect(debouncer.report(19, 30)).toBe('ignored')
    vi.advanceTimersByTime(PTY_NARROW_SETTLE_MS)
    expect(onEmit).toHaveBeenLastCalledWith(19, 30)
    debouncer.dispose()
  })
})
