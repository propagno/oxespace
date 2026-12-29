// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { Button, SegmentedControl, TextField } from '../../src/ui'

afterEach(cleanup)

it('keeps the active control focused while busy and blocks a duplicate action', () => {
  const save = vi.fn()
  const { rerender } = render(<Button onClick={save}>Save</Button>)
  const button = screen.getByRole('button')
  button.focus()
  rerender(<Button onClick={save} loading>Save</Button>)
  expect(document.activeElement).toBe(button)
  expect(button.getAttribute('aria-busy')).toBe('true')
  expect(button.getAttribute('aria-disabled')).toBe('true')
  expect(button.querySelector('[aria-hidden="true"]')).not.toBeNull()
  fireEvent.click(button)
  expect(save).not.toHaveBeenCalled()
})

it('keeps instructions next to the current validation message', () => {
  render(<><span id="format">Use a folder name</span><TextField label="Folder" aria-describedby="format" error="Required" /></>)
  const input = screen.getByRole('textbox', { name: 'Folder' })
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect(input.getAttribute('aria-describedby')?.split(' ')).toEqual([screen.getByRole('alert').id, 'format'])
})

function Filter() {
  const [value, select] = useState('all')
  return <SegmentedControl value={value} label="Status" onChange={select} options={[
    { value: 'all', label: 'All' }, { value: 'busy', label: 'Running', disabled: true },
    { value: 'done', label: 'Finished' }, { value: 'later', label: 'Future', disabled: true }
  ]} />
}

it('moves selection and focus together across enabled choices without intercepting shortcuts', () => {
  render(<Filter />)
  const [first, , last] = screen.getAllByRole('radio')
  first.focus()
  fireEvent.keyDown(first, { key: 'ArrowRight', altKey: true })
  expect(first.getAttribute('aria-checked')).toBe('true')
  for (const [key, target] of [['End', last], ['Home', first], ['ArrowRight', last], ['ArrowRight', first]] as const) {
    fireEvent.keyDown(document.activeElement!, { key })
    expect(document.activeElement).toBe(target)
    expect(target.getAttribute('aria-checked')).toBe('true')
    expect(target.tabIndex).toBe(0)
  }
})
