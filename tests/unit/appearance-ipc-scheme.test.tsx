// OXE-522 CA-1: the native window frame (background and caption buttons) follows the Obsidian Minimal scheme and surface
// the renderer applied, not two fixed light/dark colors in the main process.
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createWindowColors, DEFAULT_WINDOW_COLORS, readWindowColors } from '../../electron/main/ipc/window-colors'
import { ThemeProvider } from '../../src/components/Theme/ThemeProvider'
import { useSettingsStore } from '../../src/store/settings.store'

const electron = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const window = { setBackgroundColor: vi.fn(), setTitleBarOverlay: vi.fn() }
  const nativeTheme = { themeSource: 'system', shouldUseDarkColors: true, on: vi.fn() }
  return { handlers, window, nativeTheme }
})
vi.mock('electron', () => ({
  app: { getPath: () => '' },
  BrowserWindow: { getAllWindows: () => [electron.window] },
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => { electron.handlers.set(channel, handler) } },
  nativeTheme: electron.nativeTheme
}))
vi.mock('../../electron/main/i18n', () => ({ setMainLanguage: vi.fn() }))

function mockSystem(dark: boolean) {
  const query = { matches: dark, addEventListener: () => {}, removeEventListener: () => {} }
  vi.stubGlobal('matchMedia', vi.fn(() => query))
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  act(() => { useSettingsStore.getState().setAppearance('system'); useSettingsStore.getState().setSurfaceStyle('default'); useSettingsStore.getState().setColorScheme('default') })
  delete (window as { oxe?: unknown }).oxe
  delete document.documentElement.dataset.mode
  delete document.documentElement.dataset.surface
  delete document.documentElement.dataset.scheme
})

describe('OXE-522 · the window frame follows the Minimal scheme', () => {
  test('the window caption follows the scheme and the surface', async () => {
    const { registerAppearanceIpc } = await import('../../electron/main/ipc/appearance.ipc')
    const { IPC_CHANNELS } = await import('../../shared/types/ipc')
    registerAppearanceIpc()
    const setAppearance = electron.handlers.get(IPC_CHANNELS.app.setAppearance)!
    // Nord in dark mode: the frame takes what the asking window resolved.
    const nord = { executeJavaScript: vi.fn(async () => ({ background: '#2E3440', symbols: '#D8DEE9' })) }
    await expect(setAppearance({ sender: nord }, 'dark')).resolves.toBe('dark')
    expect(electron.window.setBackgroundColor).toHaveBeenLastCalledWith('#2e3440')
    if (process.platform !== 'darwin') expect(electron.window.setTitleBarOverlay).toHaveBeenLastCalledWith(expect.objectContaining({ symbolColor: '#d8dee9' }))
    // True Black: the window reports pure black, and the frame follows.
    const pure = { executeJavaScript: vi.fn(async () => ({ background: '#000000', symbols: '#b5b5b5' })) }
    await setAppearance({ sender: pure }, 'dark')
    expect(electron.window.setBackgroundColor).toHaveBeenLastCalledWith('#000000')
    // A window that cannot answer keeps the last colors it reported for that mode.
    const silent = { executeJavaScript: vi.fn(async () => { throw new Error('gone') }) }
    await setAppearance({ sender: silent }, 'dark')
    expect(electron.window.setBackgroundColor).toHaveBeenLastCalledWith('#000000')
  })

  test('falls back to Minimal Default and ignores anything that is not two opaque hex colors', () => {
    const colors = createWindowColors()
    expect(colors.for('dark')).toEqual(DEFAULT_WINDOW_COLORS.dark)
    expect(readWindowColors(undefined)).toBeNull()
    expect(readWindowColors({ background: 'red', symbols: '#ffffff' })).toBeNull()
    expect(readWindowColors({ background: '#ffffff80', symbols: '#ffffff' })).toBeNull()
    expect(readWindowColors({ background: 'url(x)', symbols: 'expression(1)' })).toBeNull()
    colors.report('light', { background: '#fff', symbols: '#000' })
    expect(colors.for('light')).toEqual(DEFAULT_WINDOW_COLORS.light)
    colors.report('dark', { background: '#2e3440', symbols: '#d8dee9' })
    expect(colors.for('light')).toEqual(DEFAULT_WINDOW_COLORS.light)
  })

  test('the renderer asks again when the scheme or the surface changes', async () => {
    mockSystem(true)
    const setAppearance = vi.fn(async () => 'dark' as const)
    ;(window as unknown as { oxe: unknown }).oxe = { app: { setAppearance } }
    act(() => useSettingsStore.getState().setAppearance('dark'))
    render(<ThemeProvider><div /></ThemeProvider>)
    await waitFor(() => expect(setAppearance).toHaveBeenLastCalledWith('dark'))
    const before = setAppearance.mock.calls.length
    act(() => useSettingsStore.getState().setColorScheme('nord'))
    await waitFor(() => expect(setAppearance.mock.calls.length).toBeGreaterThan(before))
    expect(document.documentElement.dataset.scheme).toBe('nord')
    const afterScheme = setAppearance.mock.calls.length
    act(() => useSettingsStore.getState().setSurfaceStyle('pure'))
    await waitFor(() => expect(setAppearance.mock.calls.length).toBeGreaterThan(afterScheme))
  })
})
