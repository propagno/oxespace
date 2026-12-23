/**
 * The native window's background and caption-button colors. The renderer owns the Obsidian Minimal mode, color scheme
 * and surface preset; when it applies them it calls app:set-appearance, and the main process reads the two roles that
 * frame the window (--surface-canvas and --tx-secondary) from that window. Until then a window shows Minimal Default for
 * the mode the operating system resolved.
 */
export type ResolvedMode = 'light' | 'dark'

export interface WindowColors {
  background: string
  symbols: string
}

/** Minimal Default: --surface-canvas and --tx-secondary of src/design/tokens/semantic.ts, before the renderer reports. */
export const DEFAULT_WINDOW_COLORS: Readonly<Record<ResolvedMode, WindowColors>> = {
  light: { background: '#ffffff', symbols: '#4e4e4e' },
  dark: { background: '#050507', symbols: '#b6bac6' }
}

const HEX = /^#[0-9a-f]{6}$/i

/** The colors a renderer sent, or null when the value is not two opaque hex colors (anything else keeps the default). */
export function readWindowColors(value: unknown): WindowColors | null {
  if (!value || typeof value !== 'object') return null
  const { background, symbols } = value as Record<string, unknown>
  return typeof background === 'string' && HEX.test(background) && typeof symbols === 'string' && HEX.test(symbols)
    ? { background: background.toLowerCase(), symbols: symbols.toLowerCase() }
    : null
}

/** Remembers the last colors reported for each mode, so a system light/dark switch keeps the scheme it last saw. */
export function createWindowColors(): { report(mode: ResolvedMode, value: unknown): void; for(mode: ResolvedMode): WindowColors } {
  const reported: Partial<Record<ResolvedMode, WindowColors>> = {}
  return {
    report(mode, value) {
      const colors = readWindowColors(value)
      if (colors) reported[mode] = colors
    },
    for(mode) {
      return reported[mode] ?? DEFAULT_WINDOW_COLORS[mode]
    }
  }
}
