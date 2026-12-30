// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ThreadTerminalTab, type ThreadPaneEntry } from '../../src/components/Threads/ThreadTerminalTab'
import { KeyboardSettings } from '../../src/components/Settings/KeyboardSettings'
import { useSettingsStore } from '../../src/store/settings.store'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useSettingsStore.setState({ keybindingOverrides: {} })
})

it('ignores out-of-order terminal lists and never opens the replaced workspace', async () => {
  const pending: ((panes: ThreadPaneEntry[]) => void)[] = []
  let refresh!: () => void
  const api = {
    panes: () => new Promise<ThreadPaneEntry[]>(resolve => { pending.push(resolve) }),
    onPlacesChanged: (fn: () => void) => { refresh = fn; return () => {} }
  }
  vi.stubGlobal('oxe', { ...window.oxe, thread: api })
  const opened = vi.fn()
  window.addEventListener('oxe:open-pane', opened)
  const pane = (id: string): ThreadPaneEntry => ({ paneId: id, title: id, workspaceId: 'repo-' + id, placeId: id, via: '', group: 'agent' })
  try {
    const view = render(<ThreadTerminalTab threadId="one" />)
    refresh()
    await act(async () => pending[1]([pane('latest')]))
    await act(async () => pending[0]([pane('stale')]))
    expect(screen.queryByText('stale')).toBeNull()
    expect(opened).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('latest'))
    expect(opened).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ detail: { paneId: 'latest', workspaceId: 'repo-latest' } }))
    view.rerender(<ThreadTerminalTab threadId="two" />)
    expect(screen.queryByText('latest')).toBeNull()
  } finally {
    window.removeEventListener('oxe:open-pane', opened)
  }
})

it('describes the conflict on its field and keeps focus inside the row after resetting one shortcut', () => {
  useSettingsStore.setState({ keybindingOverrides: { 'code.files': ['Ctrl+Alt+F9'], 'sidebar.toggle': [] } })
  const { container } = render(<KeyboardSettings />)
  const row = within(container.querySelector<HTMLElement>('[data-keybinding="code.files"]')!)
  const change = row.getByRole('button', { name: 'Change shortcut for Files' })
  fireEvent.click(change)
  fireEvent.keyDown(window, { key: 'D', code: 'KeyD', ctrlKey: true, shiftKey: true })
  expect(change.getAttribute('aria-describedby')).toBe(row.getByTestId('shortcut-taken').id)
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(change.hasAttribute('aria-describedby')).toBe(false)
  fireEvent.click(row.getByRole('button', { name: 'Reset shortcut for Files' }))
  expect(document.activeElement).toBe(change)
  expect(useSettingsStore.getState().keybindingOverrides).toEqual({ 'sidebar.toggle': [] })
  fireEvent.click(screen.getByRole('button', { name: 'Reset all shortcuts' }))
  expect(useSettingsStore.getState().keybindingOverrides).toEqual({})
})
