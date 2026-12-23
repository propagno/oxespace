import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_COLOR_SCHEME, resolveMode, savedAppearance, savedColorScheme } from '../../src/design/mode'
import { useUIStore, watchSidebarFit } from '../../src/store/ui.store'

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  useUIStore.setState(useUIStore.getInitialState(), true)
})

it.each(['dark', 'light'] as const)('starts %s profiles in Mandacaru and honors an explicit Minimal preference', mode => {
  localStorage.removeItem('oxe-settings')
  expect(resolveMode(savedAppearance(), mode)).toBe(mode)
  expect(DEFAULT_COLOR_SCHEME).toBe('mandacaru')
  expect(savedColorScheme()).toBe(DEFAULT_COLOR_SCHEME)
  localStorage.setItem('oxe-settings', JSON.stringify({ state: { colorScheme: 'default' } }))
  expect(savedColorScheme()).toBe('default')
})

it('preserves independent wide layout choices when the sidebar is opened temporarily at high zoom', () => {
  const media = Object.assign(new EventTarget(), { matches: false })
  const matchMedia = vi.fn(() => media)
  vi.stubGlobal('matchMedia', matchMedia)
  const saved = { collapsedSidebars: { code: false, thread: true }, isSidebarCollapsed: false, oxequerySidebarCollapsed: false }
  useUIStore.setState(saved)
  localStorage.setItem('oxe.sidebar.collapsed.code', 'false')
  localStorage.setItem('oxe.sidebar.collapsed.thread', 'true')
  localStorage.setItem('oxe.sidebar.collapsed.data', 'false')
  const stop = watchSidebarFit(280)
  expect(matchMedia).toHaveBeenCalledWith('(max-width: 600px)')
  media.matches = true
  media.dispatchEvent(new Event('change'))
  expect(useUIStore.getState()).toMatchObject({ collapsedSidebars: { code: true, thread: true }, isSidebarCollapsed: true, oxequerySidebarCollapsed: true })
  useUIStore.getState().toggleSidebar('thread')
  useUIStore.getState().toggleSidebar('code')
  useUIStore.getState().toggleOxeQuerySidebar()
  expect(useUIStore.getState().collapsedSidebars).toEqual({ code: false, thread: false })
  expect(localStorage.getItem('oxe.sidebar.collapsed.thread')).toBe('true')
  media.matches = false
  media.dispatchEvent(new Event('change'))
  expect(useUIStore.getState()).toMatchObject(saved)
  stop()
  media.matches = true
  media.dispatchEvent(new Event('change'))
  expect(useUIStore.getState()).toMatchObject(saved)
})
