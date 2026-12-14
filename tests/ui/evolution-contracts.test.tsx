import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Button, Select, TextArea, TextField } from '../../src/ui'
import { navigateTabs } from '../../src/ui/navigateTabs'

afterEach(cleanup)

it('retains persistent instructions when the hint changes to an error', () => {
  const fields = (error?: string) => {
    const props = { hint: 'Example', error, 'aria-describedby': 'scope', 'aria-invalid': false }
    return <><p id="scope">Workspace only</p>
      <TextField label="Name" {...props} />
      <TextArea label="Notes" {...props} />
      <Select label="Target" {...props} />
    </>
  }
  const { rerender } = render(fields())
  const controls = ['Name', 'Notes', 'Target'].map(label => screen.getByLabelText(label))
  for (const control of controls) expect(control).toHaveAccessibleDescription('Example Workspace only')
  rerender(fields('Missing value'))
  for (const control of controls) {
    expect(control).toHaveAccessibleDescription('Missing value Workspace only')
    expect(control).toHaveAttribute('aria-invalid', 'true')
  }
})

it('keeps a loading button focused and blocks delegation to its parent', () => {
  const run = vi.fn()
  render(<div onClick={run}><Button loading aria-disabled={false} aria-busy={false}>Save</Button></div>)
  const save = screen.getByRole('button', { name: 'Save' })
  save.focus()
  fireEvent.click(save)
  expect(save).toHaveFocus()
  expect(save).toHaveAttribute('aria-busy', 'true')
  expect(save).toHaveAttribute('aria-disabled', 'true')
  expect(run).not.toHaveBeenCalled()
})

it('skips unavailable and nested tabs, preserving modified keys and auxiliary actions', () => {
  const activate = vi.fn()
  render(<div role="tablist" onKeyDown={navigateTabs}>
    <button role="tab">A</button>
    <button role="tab" disabled>B</button>
    <button role="tab" aria-disabled="true">C</button>
    <div role="tablist"><button role="tab">Nested</button></div>
    <button>Close</button>
    <button role="tab" onClick={activate}>D</button>
  </div>)
  const first = screen.getByText('A')
  fireEvent.keyDown(first, { key: 'ArrowRight', ctrlKey: true })
  fireEvent.keyDown(screen.getByText('Close'), { key: 'ArrowRight' })
  expect(activate).not.toHaveBeenCalled()
  fireEvent.keyDown(first, { key: 'ArrowRight' })
  expect(screen.getByText('D')).toHaveFocus()
  expect(activate).toHaveBeenCalledTimes(1)
  fireEvent.keyDown(screen.getByText('D'), { key: 'ArrowRight' })
  expect(first).toHaveFocus()
})
