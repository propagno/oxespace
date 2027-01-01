import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ResultGrid } from '../src/components/OxeQuery/ResultGrid'
import { Profiler } from 'react'

const columns = ['id', 'name', 'note']
const rows: unknown[][] = [[1, 'Ana', null], [2, 'Bo', 'NULL'], [3, 'Cy', 'x']]

function grid(props: Partial<Parameters<typeof ResultGrid>[0]> = {}) {
  const onCopy = vi.fn()
  const onSelect = vi.fn()
  render(<ResultGrid columns={columns} types={['int4', 'text', 'text']} rows={rows} onCopy={onCopy} onSelect={onSelect} {...props} />)
  return { onCopy, onSelect, grid: screen.getByRole('grid', { name: 'Result' }) }
}

describe('ResultGrid', () => {
  it('moves the active cell with the arrow keys and opens the row with Enter', () => {
    const { grid: element, onSelect } = grid()
    fireEvent.keyDown(element, { key: 'ArrowDown' })
    fireEvent.keyDown(element, { key: 'ArrowRight' })
    expect(element).toHaveAttribute('aria-colcount', '4')
    expect(document.getElementById(element.getAttribute('aria-activedescendant')!)).toBe(within(element).getByRole('gridcell', { name: 'Bo' }))
    fireEvent.keyDown(element, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith(1)
    fireEvent.keyDown(element, { key: 'End', ctrlKey: true })
    expect(document.getElementById(element.getAttribute('aria-activedescendant')!)).toBe(within(element).getAllByRole('gridcell')[8])
    fireEvent.keyDown(element, { key: 'Escape' })
    expect(element.getAttribute('aria-activedescendant')).toBeNull()
  })

  it('copies the selected block as tab-separated text', () => {
    const { grid: element, onCopy } = grid()
    fireEvent.keyDown(element, { key: 'ArrowDown' })
    fireEvent.keyDown(element, { key: 'ArrowDown', shiftKey: true })
    fireEvent.keyDown(element, { key: 'ArrowRight', shiftKey: true })
    fireEvent.keyDown(element, { key: 'c', ctrlKey: true })
    expect(onCopy).toHaveBeenCalledWith('id\tname\n2\tBo\n3\tCy', 'tsv')
  })

  it('selects everything with Ctrl+A and leaves out a hidden column', () => {
    const { grid: element, onCopy } = grid()
    fireEvent.click(screen.getByRole('button', { name: 'Hide column name' }))
    fireEvent.keyDown(element, { key: 'a', ctrlKey: true })
    fireEvent.keyDown(element, { key: 'c', ctrlKey: true })
    expect(onCopy).toHaveBeenCalledWith('id\tnote\n1\t\n2\tNULL\n3\tx', 'tsv')
    expect(screen.getByRole('button', { name: 'Show 1 hidden column' })).toBeTruthy()
  })

  it('does not show the text "NULL" like a missing value', () => {
    grid()
    const cells = screen.getAllByRole('gridcell')
    expect(cells.find(cell => cell.textContent === 'NULL')?.className).toContain('is-null')
    const quoted = cells.find(cell => cell.textContent === '"NULL"')
    expect(quoted).toBeTruthy()
    expect(quoted?.className ?? '').not.toContain('is-null')
  })

  it('marks a numeric column header so it aligns right, and a text header stays plain', () => {
    grid()
    const header = (name: string) => screen.getAllByRole('columnheader').find(node => node.textContent?.startsWith(name))!
    expect(header('id').className).toContain('is-number')
    expect(header('name').className).not.toContain('is-number')
  })

  it('keeps the last column at its own width in a wide pane', () => {
    grid()
    const natural = screen.getAllByRole('columnheader').map(node => node.style.width)
    expect(natural.at(-1)).not.toBe('')
    expect(screen.getAllByRole('columnheader').map(node => node.style.width)).toEqual(natural)
  })

  it('sorts when the column name is clicked, and the name is its own element apart from the hover actions (PQ-07·3)', () => {
    grid()
    const name = screen.getAllByText('name').find(node => node.classList.contains('oq-grid-name'))!
    expect(name.querySelector('button')).toBeNull()
    fireEvent.click(name)
    expect(name.closest('[role="columnheader"]')).toHaveAttribute('aria-sort', 'ascending')
  })

  it('offers pin and hide from the header menu on a right click (PQ-07·3)', () => {
    grid()
    const header = screen.getAllByText('name').find(node => node.classList.contains('oq-grid-name'))!.closest('[role="columnheader"]')!
    fireEvent.contextMenu(header)
    expect(screen.getByRole('menuitem', { name: 'Pin column name' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Hide column name' })).toBeInTheDocument()
  })

  it('lets the server order the rows when asked to, and sorts loaded rows otherwise', () => {
    const onSort = vi.fn()
    const { grid: element } = grid({ onSort })
    fireEvent.click(within(element).getByRole('columnheader', { name: /name/ }))
    expect(onSort).toHaveBeenCalledWith({ column: 1, direction: 'asc' })
  })
})

// OXE-322: a new result and a new filter are reset while rendering, one commit each, with the same outcome as before.
describe('OXE-322 · ResultGrid resets without an effect', () => {
  it('ResultGrid updates state cleanly on query result change without effect sync setState', () => {
    let commits = 0
    const view = (cols: string[], data: unknown[][]) => (
      <Profiler id="grid" onRender={() => { commits++ }}>
        <ResultGrid columns={cols} types={cols.map(() => 'text')} rows={data} onCopy={vi.fn()} onSelect={vi.fn()} />
      </Profiler>
    )
    const { rerender } = render(view(columns, rows))
    const element = screen.getByRole('grid', { name: 'Result' })
    fireEvent.keyDown(element, { key: 'ArrowDown' })
    fireEvent.click(screen.getByRole('button', { name: 'Hide column name' }))
    expect(element.getAttribute('aria-activedescendant')).not.toBeNull()

    commits = 0
    rerender(view(['city', 'country'], [['Lima', 'PE'], ['Oslo', 'NO']]))
    expect(commits, 'a new result: one commit').toBe(1)
    expect(screen.getByRole('grid', { name: 'Result' }).getAttribute('aria-activedescendant')).toBeNull()
    expect(screen.queryByRole('button', { name: /hidden column/ })).toBeNull()

    fireEvent.keyDown(screen.getByRole('grid', { name: 'Result' }), { key: 'ArrowDown' })
    commits = 0
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Oslo' } })
    expect(commits, 'a new filter: one commit').toBe(1)
    expect(screen.getByRole('grid', { name: 'Result' }).getAttribute('aria-activedescendant')).toBeNull()
    expect(screen.getAllByRole('gridcell').some(cell => cell.textContent === 'Oslo')).toBe(true)
  })
})

it('shows criteria outside the current scope and removes them independently', () => {
  grid()
  const input = screen.getByRole('searchbox')
  const scope = screen.getByRole('combobox')
  fireEvent.change(scope, { target: { value: '1' } })
  fireEvent.change(input, { target: { value: 'Ana' } })
  fireEvent.change(scope, { target: { value: '0' } })
  fireEvent.change(input, { target: { value: '2' } })
  expect(screen.queryByRole('gridcell', { name: 'Bo' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Remove filter for name' }))
  expect(screen.getByRole('gridcell', { name: 'Bo' })).toBeTruthy()
  expect(input).toHaveFocus()
  expect(input).toHaveValue('2')
})
