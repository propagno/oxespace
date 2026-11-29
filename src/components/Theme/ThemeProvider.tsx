import { useEffect, useLayoutEffect, type ReactElement, type ReactNode } from 'react'
import type { WorkspaceDensity, WorkspaceThemeId } from '../../../shared/types/workspace'
import { UI_SCALE_EVENT } from '../../../shared/uiScale'
import { resolveDensity } from '../../design/density'
import { applyColorScheme, applyMode, applySurfaceStyle, resolveMode } from '../../design/mode'
import { applyMotion, REDUCED_MOTION_QUERY, resolveMotion } from '../../design/motion'
import { useSettingsStore } from '../../store/settings.store'

const HEX = /^#[0-9a-f]{6}$/i

/** The active scheme's canvas and secondary text, for the native window background and caption buttons. */
function windowFrameColors(): { background: string; symbols: string } | undefined {
  const style = getComputedStyle(document.documentElement)
  const background = style.getPropertyValue('--surface-canvas').trim()
  const symbols = style.getPropertyValue('--tx-secondary').trim()
  return HEX.test(background) && HEX.test(symbols) ? { background, symbols } : undefined
}

interface ThemeProviderProps {
  /** Kept for saved workspaces; color themes were replaced by light and dark mode. */
  themeId?: WorkspaceThemeId
  /** The active workspace's density; 'default' or nothing follows the app-wide choice. */
  density?: WorkspaceDensity
  children: ReactNode
}

/**
 * Applies the person's light/dark choice (or the operating system's), the
 * motion, density and interface scale to the document root, and mirrors the mode,
 * the scheme's frame colors and the scale into the native window so the window
 * background, caption buttons, menus and zoom match.
 */
export function ThemeProvider({ children, density }: ThemeProviderProps): ReactElement {
  const appearance = useSettingsStore(state => state.appearance)
  const surfaceStyle = useSettingsStore(state => state.surfaceStyle)
  const colorScheme = useSettingsStore(state => state.colorScheme)
  const appDensity = useSettingsStore(state => state.density)
  const uiScale = useSettingsStore(state => state.uiScale)
  const motion = useSettingsStore(state => state.motion)
  const resolvedDensity = resolveDensity(density, appDensity)

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: dark)')
    const update = () => applyMode(resolveMode(appearance, query?.matches ? 'dark' : 'light'))
    update()
    query?.addEventListener('change', update)
    return () => query?.removeEventListener('change', update)
  }, [appearance])

  useEffect(() => {
    applySurfaceStyle(surfaceStyle)
  }, [surfaceStyle])

  useEffect(() => {
    applyColorScheme(colorScheme)
  }, [colorScheme])

  // After the mode, surface and scheme effects: the window frame takes the colors they resolved to.
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: dark)')
    const report = () => { void window.oxe?.app?.setAppearance?.(appearance, windowFrameColors()).catch(() => {}) }
    report()
    query?.addEventListener('change', report)
    return () => query?.removeEventListener('change', report)
  }, [appearance, surfaceStyle, colorScheme])

  useEffect(() => {
    // System follows prefers-reduced-motion live; Reduced and Full ignore it.
    const query = window.matchMedia?.(REDUCED_MOTION_QUERY)
    const update = () => applyMotion(resolveMotion(motion, query?.matches === true))
    update()
    query?.addEventListener('change', update)
    return () => query?.removeEventListener('change', update)
  }, [motion])

  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.density = resolvedDensity
    return () => { delete root.dataset.density }
  }, [resolvedDensity])

  useEffect(() => {
    const setUiScale = window.oxe?.app?.setUiScale
    if (!setUiScale) return
    let live = true
    // Measured surfaces (the terminal's cell grid) refit once the new zoom is in effect.
    void setUiScale(uiScale).then(() => { if (live) window.dispatchEvent(new Event(UI_SCALE_EVENT)) }).catch(() => {})
    return () => { live = false }
  }, [uiScale])

  return <>{children}</>
}
