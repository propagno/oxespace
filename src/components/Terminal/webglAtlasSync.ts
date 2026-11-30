import { safeClearTextureAtlas } from './terminalSmoothScroll'

/**
 * OXE-P · Glyph atlas coherence across WebGL terminals.
 *
 * @xterm/addon-webgl shares one TextureAtlas between every terminal whose atlas config matches (same font, theme,
 * cell size and DPR: CharAtlasCache.acquireTextureAtlas), while each addon keeps its own GL textures and a render model
 * whose cells hold texture coordinates into that atlas. `terminal.clearTextureAtlas()` wipes and repacks the SHARED
 * atlas, but only clears the render model of the terminal it was called on (WebglRenderer.clearTextureAtlas). Every
 * other live addon re-uploads the repacked pages (their version changed) yet keeps drawing its unchanged cells with the
 * old coordinates (WebglRenderer._updateModel skips cells whose code/fg/bg/ext did not change): the layout and colours
 * stay right, the glyphs are someone else's, and it lasts until those cells change. 1.6.3 cleared the atlas on every
 * WebGL creation (warm-pool reveal, return to OxeCode, LRU reclaim), so workspace switches scrambled the other panes.
 *
 * The rule here: a clear is never local. Clearing one terminal's atlas clears the render model of every terminal that
 * holds a live WebGL renderer, so all of them rebuild their cells against the repacked atlas on their next frame
 * (hidden ones on reveal: xterm queues a full refresh for a paused renderer).
 */
export interface AtlasClearable {
  clearTextureAtlas?: () => void
}

const liveWebglTerminals = new Set<AtlasClearable>()

/** Marks a terminal as holding (true) or no longer holding (false) a live WebGL renderer. */
export function trackWebglTerminal(terminal: AtlasClearable, live: boolean): void {
  if (live) liveWebglTerminals.add(terminal)
  else liveWebglTerminals.delete(terminal)
}

export function liveWebglTerminalCount(): number {
  return liveWebglTerminals.size
}

/**
 * Clears `origin`'s glyph atlas and, when it holds a live WebGL renderer (whose atlas may be shared), the render
 * model of every other live WebGL terminal. Returns how many terminals were cleared.
 */
export function clearSharedTextureAtlas(origin: AtlasClearable | null | undefined): number {
  let cleared = safeClearTextureAtlas(origin) ? 1 : 0
  // A DOM-rendered terminal has no WebGL atlas, so its clear touches nobody else's.
  if (!origin || !liveWebglTerminals.has(origin)) return cleared
  for (const terminal of [...liveWebglTerminals]) {
    if (terminal === origin) continue
    // The atlas is already blank, so xterm skips the wipe and only drops this terminal's stale cells and redraws.
    if (safeClearTextureAtlas(terminal)) cleared++
  }
  return cleared
}
