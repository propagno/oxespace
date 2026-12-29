import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { KeyboardSettings } from '../../src/components/Settings/KeyboardSettings'
import { useSettingsStore } from '../../src/store/settings.store'
import { useToasts } from '../../src/ui/Toast'

afterEach(() => {
  cleanup()
  useSettingsStore.setState({ keybindingOverrides: {} })
  useToasts.setState({ items: [] })
})

it('explains fixed shortcuts and the absence of changes without adding an action', () => {
  render(<KeyboardSettings />)
  const fixed = within(document.querySelector<HTMLElement>('[data-keybinding="focus.nextRegion"]')!)
  expect(fixed.getByText('Always on')).toBeVisible()
  expect(fixed.getByText('Reserved for keyboard navigation.')).toBeVisible()
  const reset = screen.getByRole('button', { name: 'Reset all shortcuts' })
  expect(reset).toBeDisabled()
  expect(reset).toHaveAccessibleDescription('All shortcuts use their defaults.')
})

it('makes reset scope explicit under a filter and keeps later edits when undoing', async () => {
  const previous = { 'code.files': [], 'sidebar.toggle': ['Alt+F9'] }
  useSettingsStore.setState({ keybindingOverrides: previous })
  render(<KeyboardSettings />)
  fireEvent.click(screen.getByRole('radio', { name: 'Code' }))
  const reset = screen.getByRole('button', { name: 'Reset all shortcuts' })
  expect(reset).toHaveAccessibleDescription('Includes shortcuts hidden by filters.')
  fireEvent.click(reset)
  expect(useSettingsStore.getState().keybindingOverrides).toEqual({})
  const item = await screen.findByText('All shortcuts use their defaults.')
  expect(item).toBeVisible()
  const undo = useToasts.getState().items.find(t => t.title === 'Shortcuts restored')?.action
  expect(undo).toBeDefined()
  fireEvent.click(within(document.querySelector<HTMLElement>('[data-keybinding="code.changes"]')!).getByRole('button', { name: /Turn off|Disable/ }))
  act(() => undo!.run())
  expect(useSettingsStore.getState().keybindingOverrides).toEqual({ ...previous, 'code.changes': [] })
})
