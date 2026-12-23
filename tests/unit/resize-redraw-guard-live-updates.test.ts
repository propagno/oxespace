import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  createResizeRedrawGuard,
  RESIZE_REDRAW_MAX_HOLD_MS,
  RESIZE_REDRAW_SETTLE_MS,
  type ResizeViewportAnchor
} from '../../src/components/Terminal/resizeRedrawGuard'

/**
 * OXE-540 · A busy TUI keeps printing after it redrew for the new width: a spinner, a clock, a counter every 80–100 ms.
 * Each of those chunks restarted the guard's 140 ms settle, so the pane stayed on the OLD width until the 3.2 s hard
 * hold (measured on Linux CI with a full-screen stand-in: 3.3–3.6 s for split, close, reveal and window resize, on main
 * and v1.6.3 alike). Once the new frame is whole, live updates ride along and the flush comes 140 ms after the frame.
 */

const AGENT_ANCHOR: ResizeViewportAnchor = {
  visibleLines: 24,
  bottomAnchors: ['> Type your message', '? for shortcuts'],
  altScreen: false
}

describe('OXE-540 · live updates after the new frame do not hold the old width', () => {
  afterEach(() => { vi.useRealTimers() })

  test('a full-screen TUI with a 100 ms spinner shows its new frame 140 ms after the repaint', () => {
    vi.useFakeTimers()
    const flushed: string[] = []
    const guard = createResizeRedrawGuard({ onFlush: (payload) => flushed.push(payload) })
    guard.notifyPtyResize(120, 30)
    guard.notifyPtyResize(60, 30, { visibleLines: 30, bottomAnchors: ['TUI-FRAME 1 FOOT'], altScreen: true })
    expect(guard.ingest('\x1b[?25l\x1b[H\x1b[2J\x1b[1;1HTUI-FRAME 2 HEAD 60x30\x1b[30;1HTUI-FRAME 2 FOOT')).toBe(true)
    for (let t = 0; t < 120; t += 40) {
      vi.advanceTimersByTime(40)
      guard.ingest('\x1b[2;1H| tick\x1b[K')
    }
    expect(flushed).toHaveLength(0)
    vi.advanceTimersByTime(RESIZE_REDRAW_SETTLE_MS - 120)
    expect(flushed).toHaveLength(1)
    expect(flushed[0]).toContain('TUI-FRAME 2 HEAD 60x30')
    expect(flushed[0]).toContain('| tick')
    // The hold is over: the next spinner chunk goes straight to the screen.
    expect(guard.ingest('\x1b[2;1H/ tick\x1b[K')).toBe(false)
    guard.dispose()
  })

  test('a busy agent on the normal buffer flushes 140 ms after its prompt is back, not after its spinner stops', () => {
    vi.useFakeTimers()
    const flushed: string[] = []
    const guard = createResizeRedrawGuard({ onFlush: (payload) => flushed.push(payload) })
    guard.notifyPtyResize(120, 30)
    guard.notifyPtyResize(60, 30, AGENT_ANCHOR)
    expect(guard.ingest('\x1b[?2026h\x1b[2J\x1b[3J\x1b[H? for shortcuts\x1b[?2026l')).toBe(true)
    vi.advanceTimersByTime(200)
    guard.ingest(Array.from({ length: 40 }, (_, i) => `turn ${i} at the new width`).join('\r\n') + '\r\n')
    expect(flushed).toHaveLength(0)
    guard.ingest('> Type your message\r\n? for shortcuts      auto · high')
    // The agent is working: its spinner line repaints every 80 ms for the next 3 s.
    for (let t = 0; t < 3_000 && flushed.length === 0; t += 80) {
      vi.advanceTimersByTime(80)
      if (flushed.length === 0) guard.ingest('\x1b[2K\x1b[1A\x1b[2K\r⠋ Thinking… (esc to cancel)\r\n')
    }
    expect(flushed).toHaveLength(1)
    expect(flushed[0]).toContain('turn 39 at the new width')
    guard.dispose()
  })

  test('a new width during a finished hold waits for the next frame again', () => {
    vi.useFakeTimers()
    const flushed: string[] = []
    const guard = createResizeRedrawGuard({ onFlush: (payload) => flushed.push(payload) })
    guard.notifyPtyResize(120, 30)
    guard.notifyPtyResize(60, 30, { visibleLines: 30, bottomAnchors: ['FOOT'], altScreen: true })
    guard.ingest('\x1b[H\x1b[2JFRAME 60 FOOT')
    vi.advanceTimersByTime(100)
    guard.notifyPtyResize(90, 30, { visibleLines: 30, bottomAnchors: ['FOOT'], altScreen: true })
    // The frame for 90 columns comes in two writes 100 ms apart, inside one settle window: both are in the flush.
    vi.advanceTimersByTime(100)
    guard.ingest('\x1b[H\x1b[2JFRAME 90 ')
    vi.advanceTimersByTime(100)
    expect(flushed).toHaveLength(0)
    guard.ingest('FOOT')
    vi.advanceTimersByTime(RESIZE_REDRAW_SETTLE_MS)
    expect(flushed).toHaveLength(1)
    expect(flushed[0]).toContain('FRAME 90 FOOT')
    expect(RESIZE_REDRAW_MAX_HOLD_MS).toBeGreaterThan(RESIZE_REDRAW_SETTLE_MS)
    guard.dispose()
  })
})
