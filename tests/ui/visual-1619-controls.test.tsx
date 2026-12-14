import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { SegmentedControl } from '../../src/ui/Field'
import { SearchInput } from '../../src/ui/SearchInput'
import { SidebarFilter } from '../../src/ui/Sidebar'

afterEach(cleanup)

it.each(['disabled', 'missing'])('keeps a Tab stop when the selection is %s', async value => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(<SegmentedControl label="Mode" value={value} onChange={onChange} options={[
    { value: 'disabled', label: 'Unavailable', disabled: true },
    { value: 'a', label: 'First' },
    { value: 'b', label: 'Last' }
  ]} />)
  await user.tab()
  expect(screen.getByRole('radio', { name: 'First' })).toHaveFocus()
  expect(screen.getByRole('radio', { name: 'First' })).toHaveAttribute('aria-checked', 'false')
  expect(onChange).not.toHaveBeenCalled()
  await user.keyboard('{ArrowLeft}')
  expect(onChange).toHaveBeenCalledWith('b')
})

it.each(['readOnly', 'disabled'])('does not clear %s filters with Escape or offer a clear button', state => {
  const update = vi.fn()
  const props = { readOnly: state === 'readOnly', disabled: state === 'disabled', value: 'abc', onClear: update }
  render(<>
    <SearchInput {...props} aria-label="Search" onChange={update} />
    <SidebarFilter {...props} aria-label="Filter" onChange={update} />
  </>)
  expect(screen.queryByRole('button')).toBeNull()
  for (const input of screen.getAllByRole('searchbox')) fireEvent.keyDown(input, { key: 'Escape' })
  expect(update).not.toHaveBeenCalled()
})

it('names the default clear actions and returns focus to each editable field', () => {
  const clear = vi.fn()
  render(<>
    <SearchInput aria-label="Search" value="abc" onClear={clear} onChange={vi.fn()} />
    <SidebarFilter aria-label="Filter" value="abc" onClear={clear} onChange={vi.fn()} />
  </>)
  const buttons = screen.getAllByRole('button', { name: 'Clear search' })
  expect(buttons).toHaveLength(2)
  const fields = screen.getAllByRole('searchbox')
  buttons.forEach((button, index) => {
    fireEvent.click(button)
    expect(fields[index]).toHaveFocus()
  })
  expect(clear).toHaveBeenCalledTimes(2)
})
