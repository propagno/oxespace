import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { AppMenuBar } from '../../src/components/Navigation/AppMenuBar'
import { SettingsCenter } from '../../src/components/Settings/SettingsCenter'
import { changeLanguage } from '../../src/i18n'

// jsdom does not lay out portals. Keep Radix keyboard and focus handling and
// expose the requested placement so we can replay the measured window sizes.
vi.mock('radix-ui', async importOriginal => {
  const radix = await importOriginal<typeof import('radix-ui')>()
  const Sub = radix.DropdownMenu.SubContent
  return { ...radix, DropdownMenu: { ...radix.DropdownMenu,
    SubContent: (props: ComponentProps<typeof Sub>) =>
      <Sub {...props} data-offset={props.sideOffset} data-padding={props.collisionPadding} />
  } }
})

const previousMode = document.documentElement.dataset.mode
afterEach(async () => {
  cleanup()
  if (previousMode === undefined) delete document.documentElement.dataset.mode
  else document.documentElement.dataset.mode = previousMode
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await changeLanguage('en')
})

const languages = [
  { lang: 'pt-BR', menu: 'Menu do aplicativo', view: 'Exibir', window: 'Janela',
    label: 'Buscar nas configurações', short: 'Buscar', full: 'Encontrar uma configuração', width: 385 },
  { lang: 'en', menu: 'Application menu', view: 'View', window: 'Window',
    label: 'Search settings', short: 'Search', full: 'Find a setting', width: 309 }
] as const
const cases = languages.flatMap(locale => ['light', 'dark'].map(mode => ({ ...locale, mode })))

async function openMenu(locale: typeof cases[number], name: string) {
  document.documentElement.dataset.mode = locale.mode
  await changeLanguage(locale.lang)
  const setApplicationView = vi.fn()
  render(<AppMenuBar context={{ applicationView: 'code', setApplicationView, actions: [],
    openSettings: vi.fn(), addThreadProject: vi.fn(), openCommandMenu: vi.fn() }} />)
  screen.getByRole('button', { name: locale.menu }).focus()
  await userEvent.keyboard('{Enter}')
  const trigger = await screen.findByRole('menuitem', { name })
  trigger.focus()
  await userEvent.keyboard('{ArrowRight}')
  const menu = await screen.findByRole('menu', { name })
  return { trigger, menu, setApplicationView }
}

test.each(cases)('GAP-UX-020 · $lang · $mode · fit the open Window submenu on resize', async locale => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-offset') ? locale.width : 0
  })
  const { trigger, menu } = await openMenu(locale, locale.window)
  vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(41, 120, 210, 30))
  for (const width of [680, 630, 620, 610, 601, 600, 640, 720]) {
    vi.stubGlobal('innerWidth', width)
    fireEvent.resize(window)
    const x = 251 + Number(menu.dataset.offset)
    expect(menu.dataset.padding).toBe('4')
    expect(x).toBeGreaterThanOrEqual(4)
    expect(x + locale.width).toBeLessThanOrEqual(width - 4)
    if (width >= 650) expect(x).toBe(255)
  }
  await userEvent.keyboard('{ArrowLeft}')
  await waitFor(() => expect(trigger).toHaveFocus())
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.getByRole('button', { name: locale.menu })).toHaveFocus())
})

test.each(cases)('GAP-UX-021 · $lang · $mode · one active view and keyboard selection', async locale => {
  const { menu, setApplicationView } = await openMenu(locale, locale.view)
  const items = within(menu).getAllByRole('menuitemradio')
  expect(items).toHaveLength(4)
  expect(items[3]).toHaveAccessibleName(/^Agent/)
  expect(within(menu).queryByRole('menuitemcheckbox')).toBeNull()
  expect(items.map(item => item.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false'])
  items[0].focus()
  await userEvent.keyboard('{ArrowDown}')
  await waitFor(() => expect(items[1]).toHaveFocus())
  await userEvent.keyboard('{Enter}')
  expect(setApplicationView).toHaveBeenCalledExactlyOnceWith('thread')
})

test.each(cases)('GAP-UX-022 · $lang · $mode · resize keeps the full name, focus and query', async locale => {
  document.documentElement.dataset.mode = locale.mode
  await changeLanguage(locale.lang)
  const observers = new Map<Element, ResizeObserverCallback>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(element: Element) { observers.set(element, this.callback) }
    unobserve(element: Element) { observers.delete(element) }
    disconnect() {}
  })
  render(<SettingsCenter workspaces={[]} shellProfiles={[]} onSave={vi.fn()} onClose={vi.fn()}
    agentProfiles={[]} agentReadiness={[]} isDiscoveringAgents={false} onDiscoverAgents={vi.fn()}
    onConfigureAgent={vi.fn()} onNewCustomAgent={vi.fn()} />)
  const input = await screen.findByRole('searchbox', { name: locale.label })
  input.style.fontSize = '12px'
  const resize = (width: number) => act(() => observers.get(input)!([
    { target: input, contentRect: new DOMRect(0, 0, width, 30) } as ResizeObserverEntry
  ], {} as ResizeObserver))
  resize(100)
  expect(input).toHaveAttribute('placeholder', locale.short)
  fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
  expect(input).toHaveFocus()
  fireEvent.change(input, { target: { value: 'terminal' } })
  resize(260)
  expect(input).toHaveAttribute('placeholder', locale.full)
  expect(input).toHaveAccessibleName(locale.label)
  expect(input).toHaveFocus()
  expect(input).toHaveValue('terminal')
})
