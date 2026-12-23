// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest'
import { clearSharedTextureAtlas, createTerminalWebglController, getActiveWebglContextCount } from '../../src/components/Terminal/webglPool'
import { liveWebglTerminalCount, trackWebglTerminal } from '../../src/components/Terminal/webglAtlasSync'

/**
 * OXE-P · @xterm/addon-webgl shares one glyph atlas between terminals with the same atlas config, and
 * `clearTextureAtlas()` only resets the cell cache of the terminal it is called on. So no WebGL creation may clear the
 * atlas, and any clear must reach every live WebGL terminal (src/components/Terminal/webglAtlasSync.ts).
 */
const { contextLoss, FakeWebglAddon } = vi.hoisted(() => {
  const contextLoss: Array<() => void> = []
  class FakeWebglAddon {
    disposed = false
    onContextLoss(handler: () => void): { dispose: () => void } { contextLoss.push(handler); return { dispose: () => undefined } }
    dispose(): void { this.disposed = true }
  }
  return { contextLoss, FakeWebglAddon }
})

vi.mock('../../src/components/Terminal/webglAddonLoader', () => ({
  loadWebglAddon: () => Promise.resolve(),
  loadedWebglAddon: () => FakeWebglAddon,
  supportsWebgl2: () => true
}))

function fakeTerminal(): { clearTextureAtlas: ReturnType<typeof vi.fn>; loadAddon: ReturnType<typeof vi.fn>; refresh: ReturnType<typeof vi.fn>; rows: number; options: Record<string, unknown> } {
  return { clearTextureAtlas: vi.fn(), loadAddon: vi.fn(), refresh: vi.fn(), rows: 24, options: {} }
}

describe('OXE-P · one WebGL terminal never leaves the others with a stale glyph atlas', () => {
  afterEach(() => { contextLoss.length = 0 })

  test('a clear from a live WebGL terminal reaches every live WebGL terminal; a DOM terminal clears only itself', () => {
    const a = fakeTerminal(), b = fakeTerminal(), c = fakeTerminal(), dom = fakeTerminal()
    for (const t of [a, b, c]) trackWebglTerminal(t, true)
    try {
      expect(clearSharedTextureAtlas(a)).toBe(3)
      for (const t of [a, b, c]) expect(t.clearTextureAtlas).toHaveBeenCalledTimes(1)

      expect(clearSharedTextureAtlas(dom)).toBe(1)
      expect(dom.clearTextureAtlas).toHaveBeenCalledTimes(1)
      for (const t of [a, b, c]) expect(t.clearTextureAtlas).toHaveBeenCalledTimes(1)

      // A terminal whose renderer throws (torn down) does not stop the others.
      b.clearTextureAtlas.mockImplementation(() => { throw new Error('disposed') })
      expect(clearSharedTextureAtlas(c)).toBe(2)
      expect(a.clearTextureAtlas).toHaveBeenCalledTimes(2)
    } finally {
      for (const t of [a, b, c]) trackWebglTerminal(t, false)
    }
    expect(liveWebglTerminalCount()).toBe(0)
  })

  test('creating, reloading and releasing WebGL renderers never clears the shared atlas; release and context loss untrack', () => {
    vi.useFakeTimers()
    try {
      const a = fakeTerminal(), b = fakeTerminal()
      const make = (terminal: ReturnType<typeof fakeTerminal>) => createTerminalWebglController({
        terminal: terminal as never, isDisposed: () => false, isHidden: () => false
      })
      const ca = make(a), cb = make(b)
      const contexts = getActiveWebglContextCount()

      ca.load()
      cb.load()
      // OXE-504 · Contexts asked for in one task are created one task apart: let the queued one run.
      vi.runAllTimers()
      expect(a.loadAddon).toHaveBeenCalledTimes(1)
      expect(b.loadAddon).toHaveBeenCalledTimes(1)
      expect(liveWebglTerminalCount()).toBe(2)
      expect(getActiveWebglContextCount()).toBe(contexts + 2)

      // Warm-pool eviction then reveal, again and again (workspace switches, OxeCode ↔ OxeChat).
      for (let i = 0; i < 5; i++) { cb.release(); cb.load(); vi.runAllTimers() }
      expect(a.clearTextureAtlas).not.toHaveBeenCalled()
      expect(b.clearTextureAtlas).not.toHaveBeenCalled()
      expect(liveWebglTerminalCount()).toBe(2)

      cb.release()
      expect(liveWebglTerminalCount()).toBe(1)
      expect(clearSharedTextureAtlas(a)).toBe(1)
      expect(b.clearTextureAtlas).not.toHaveBeenCalled()

      // A lost context (Chromium's limit, a GPU reset) takes the terminal out of the shared set at once.
      contextLoss[0]()
      expect(ca.hasAddon()).toBe(false)
      expect(liveWebglTerminalCount()).toBe(0)
      vi.advanceTimersByTime(100)
      expect(getActiveWebglContextCount()).toBe(contexts)
    } finally {
      vi.useRealTimers()
    }
  })
})
