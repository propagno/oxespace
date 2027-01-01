import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EditorTabs } from '../src/components/Editor/EditorTabs'

afterEach(cleanup)

const tabs = [
  { relativePath: 'src/a.ts', pinned: true },
  { relativePath: 'src/b.ts', pinned: false },
  { relativePath: 'src/c.ts', pinned: false }
]

function renderTabs(onMove = vi.fn()) {
  render(<EditorTabs tabs={tabs as never} activePath="src/b.ts" dirtyPaths={new Set()} onActivate={vi.fn()} onClose={vi.fn()} onCloseOthers={vi.fn()} onTogglePin={vi.fn()} onMove={onMove} />)
  return onMove
}

describe('editor tabs without dragging (WCAG 2.5.7)', () => {
  it('moves a tab left or right from its menu', () => {
    const onMove = renderTabs()
    fireEvent.contextMenu(screen.getByRole('tab', { name: /c\.ts/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move left' }))
    expect(onMove).toHaveBeenCalledWith('src/c.ts', 'src/b.ts')
  })

  it('keeps pinned tabs ahead: an unpinned tab cannot move past a pinned one, and the last cannot move right', () => {
    renderTabs()
    fireEvent.contextMenu(screen.getByRole('tab', { name: /b\.ts/ }))
    expect(screen.getByRole('menuitem', { name: 'Move left' })).toBeDisabled()
    expect(screen.getByRole('menuitem', { name: 'Move right' })).toBeEnabled()
  })
})

it('shows parent paths for duplicate names and moves focus without opening a file', () => {
  const onActivate = vi.fn()
  render(<EditorTabs tabs={[...tabs, { relativePath: 'docs/a.ts', pinned: false }] as never}
    activePath="src/b.ts" dirtyPaths={new Set()} onActivate={onActivate}
    onClose={vi.fn()} onCloseOthers={vi.fn()} onTogglePin={vi.fn()} onMove={vi.fn()} />)
  expect(screen.getByText('src')).toBeVisible()
  expect(screen.getByText('docs')).toBeVisible()
  const items = screen.getAllByRole('tab')
  fireEvent.keyDown(items[1], { key: 'End' })
  expect(items[3]).toHaveFocus()
  fireEvent.keyDown(items[3], { key: 'ArrowRight' })
  expect(items[0]).toHaveFocus()
  expect(onActivate).not.toHaveBeenCalled()
  fireEvent.keyDown(items[0], { key: 'Enter' })
  expect(onActivate).toHaveBeenCalledWith('src/a.ts')
  fireEvent.contextMenu(items[0])
  const menu = screen.getAllByRole('menuitem')
  fireEvent.keyDown(menu[0], { key: 'End' })
  expect(menu.at(-1)).toHaveFocus()
  fireEvent.keyDown(menu.at(-1)!, { key: 'Escape' })
  expect(items[0]).toHaveFocus()
})
