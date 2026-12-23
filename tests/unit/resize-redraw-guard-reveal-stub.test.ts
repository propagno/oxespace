import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  createResizeRedrawGuard,
  RESIZE_REDRAW_SETTLE_MS,
  RESIZE_REDRAW_STUB_SETTLE_MS,
  type ResizeViewportAnchor
} from '../../src/components/Terminal/resizeRedrawGuard'

/**
 * OXE-573 · Antigravity on the alternate screen answers a resize by clearing to its old footer alone ("? for
 * shortcuts") and draws its whole frame ~3 s later. The guard flushed that stub at once (alternate screens were all
 * "one viewport, fast"), so a pane revealed at a new size showed one line in an empty pane for ~3 s (latencia.mp4,
 * 27.5 → 30.5 s; Linux probe e2e/acceptance/TUI-reveal-stub.spec.ts: 172 stub-only frames on main).
 */
const FULL_SCREEN: ResizeViewportAnchor = {
  visibleLines: 26,
  bottomAnchors: ['conversation row 24', '? for shortcuts'],
  altScreen: true
}
const STUB = '\x1b[?2026h\x1b[2J\x1b[3J\x1b[H? for shortcuts      auto · Gemini 4 Neon · high\x1b[?2026l'
const frame = (n: number): string => '\x1b[?2026h\x1b[H\x1b[2J' + Array.from({ length: 26 }, (_, i) => `\x1b[${i + 1};1Hconversation row ${i + 1} frame ${n}`).join('') + '\x1b[26;1H? for shortcuts  READY' + n + '\x1b[?2026l'

describe('OXE-573 · a full-screen stub is held until the whole frame arrives', () => {
  afterEach(() => { vi.useRealTimers() })

  test('a full-screen stub is held until the whole frame arrives', () => {
    vi.useFakeTimers()
    const flushed: string[] = []
    const guard = createResizeRedrawGuard({ onFlush: (payload) => flushed.push(payload) })
    guard.notifyPtyResize(120, 26)
    guard.notifyPtyResize(100, 26, FULL_SCREEN)
    expect(guard.ingest(STUB)).toBe(true)
    // ~3 s of the TUI computing its frame: the last good frame stays on screen, nothing is flushed.
    vi.advanceTimersByTime(3_000)
    expect(flushed).toHaveLength(0)
    expect(guard.ingest(frame(2))).toBe(true)
    vi.advanceTimersByTime(RESIZE_REDRAW_SETTLE_MS)
    expect(flushed).toHaveLength(1)
    expect(flushed[0]).toContain('READY2')
    // One atomic write: the stub and the frame that clears it land together, so the stub is never painted alone.
    expect(flushed[0].startsWith('\x1b[?2026h')).toBe(true)
    guard.dispose()
  })

  test('a stub whose frame never comes is flushed after the stub settle, and a real one-line frame at once', () => {
    vi.useFakeTimers()
    const flushed: string[] = []
    const guard = createResizeRedrawGuard({ onFlush: (payload) => flushed.push(payload) })
    guard.notifyPtyResize(120, 26)
    guard.notifyPtyResize(100, 26, FULL_SCREEN)
    guard.ingest(STUB)
    vi.advanceTimersByTime(RESIZE_REDRAW_STUB_SETTLE_MS - 1)
    expect(flushed).toHaveLength(0)
    vi.advanceTimersByTime(1)
    expect(flushed).toHaveLength(1)
    // A full-screen app whose new frame is one line without the old footer is not a stub.
    guard.notifyPtyResize(80, 26, FULL_SCREEN)
    guard.ingest('\x1b[2J\x1b[HPress any key')
    vi.advanceTimersByTime(RESIZE_REDRAW_SETTLE_MS)
    expect(flushed).toHaveLength(2)
    guard.dispose()
  })
})
