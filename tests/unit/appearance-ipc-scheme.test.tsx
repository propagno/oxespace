// OXE-522 CA-1: the native window frame (background and caption buttons) follows the Obsidian Minimal scheme and surface
// the renderer applied, not two fixed light/dark colors in the main process.
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createWindowColors, DEFAULT_WINDOW_COLORS, readWindowColors } from '../../electron/main/ipc/window-colors'
import { ThemeProvider } from '../../src/components/Theme/ThemeProvider'
import { useSettingsStore } from '../../src/store/settings.store'

function mockSystem(dark: boolean) {
  const query = { matches: dark, addEventListener: () => {}, removeEventListener: () => {} }
  vi.stubGlobal('matchMedia', vi.fn(() => query))
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  act(() => { useSettingsStore.getState().setAppearance('system'); useSettingsStore.getState().setSurfaceStyle('default'); useSettingsStore.getState().setColorScheme('default') })
  delete (window as { oxe?: unknown }).oxe
  document.documentElement.style.removeProperty('--surface-canvas')
  document.documentElement.style.removeProperty('--tx-secondary')
  delete document.documentElement.dataset.mode
  delete document.documentElement.dataset.surface
  delete document.documentElement.dataset.scheme
})

describe('OXE-522 · the window frame follows the Minimal scheme', () => {
  test('the window caption follows the scheme and the surface', () => {
    const colors = createWindowColors()
    // Before the renderer reports, Minimal Default for the resolved mode.
    expect(colors.for('dark')).toEqual(DEFAULT_WINDOW_COLORS.dark)
    // Nord in dark mode, then True Black (pure surface): the frame takes what the renderer resolved.
    colors.report('dark', { background: '#2E3440', symbols: '#D8DEE9' })
    expect(colors.for('dark')).toEqual({ background: '#2e3440', symbols: '#d8dee9' })
    colors.report('dark', { background: '#000000', symbols: '#b5b5b5' })
    expect(colors.for('dark')).toEqual({ background: '#000000', symbols: '#b5b5b5' })
    // The other mode keeps its own colors until it is reported.
    expect(colors.for('light')).toEqual(DEFAULT_WINDOW_COLORS.light)
  })

  test('ignores anything that is not two opaque hex colors', () => {
    expect(readWindowColors(undefined)).toBeNull()
    expect(readWindowColors({ background: 'red', symbols: '#ffffff' })).toBeNull()
    expect(readWindowColors({ background: '#ffffff80', symbols: '#ffffff' })).toBeNull()
    expect(readWindowColors({ background: 'url(x)', symbols: 'expression(1)' })).toBeNull()
    const colors = createWindowColors()
    colors.report('light', { background: '#fff', symbols: '#000' })
    expect(colors.for('light')).toEqual(DEFAULT_WINDOW_COLORS.light)
  })

  test('the renderer reports the canvas and secondary text it applied, again when the scheme changes', async () => {
    mockSystem(true)
    const setAppearance = vi.fn(async () => 'dark' as const)
    ;(window as unknown as { oxe: unknown }).oxe = { app: { setAppearance } }
    const root = document.documentElement
    root.style.setProperty('--surface-canvas', '#262626')
    root.style.setProperty('--tx-secondary', '#b8b8b8')
    act(() => useSettingsStore.getState().setAppearance('dark'))
    render(<ThemeProvider><div /></ThemeProvider>)
    await waitFor(() => expect(setAppearance).toHaveBeenLastCalledWith('dark', { background: '#262626', symbols: '#b8b8b8' }))
    root.style.setProperty('--surface-canvas', '#2e3440')
    root.style.setProperty('--tx-secondary', '#d8dee9')
    act(() => useSettingsStore.getState().setColorScheme('nord'))
    await waitFor(() => expect(setAppearance).toHaveBeenLastCalledWith('dark', { background: '#2e3440', symbols: '#d8dee9' }))
  })
})
