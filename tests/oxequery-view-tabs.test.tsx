import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { OxeQueryView } from '../src/components/OxeQuery/OxeQueryView'
import { useOxeQueryStore } from '../src/components/OxeQuery/oxequery.store'
import { installFakeOxeQuery } from './helpers/oxequery-api'

afterEach(() => {
  cleanup()
  useOxeQueryStore.setState({ tabs: [], activeTab: '' })
})

it('keeps one selected view reachable and returns focus to the welcome action after closing all tabs', async () => {
  installFakeOxeQuery()
  useOxeQueryStore.setState({
    connections: [],
    tabs: ['alpha', 'beta'].map(id => ({ id, connectionId: id, title: id, kind: 'connection' as const })),
    activeTab: 'alpha'
  })
  render(<OxeQueryView active={false} />)
  const list = await screen.findByRole('tablist', { name: 'Open views' })
  const [first, last] = within(list).getAllByRole('tab')
  expect(last.tabIndex).toBe(-1)
  first.focus()
  fireEvent.keyDown(first, { key: 'ArrowLeft' })
  expect(last).toHaveFocus()
  expect(last).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('tabpanel', { name: 'beta' })).toHaveAttribute('id', last.getAttribute('aria-controls'))
  fireEvent.keyDown(last, { key: 'Home' })
  expect(first).toHaveFocus()
  fireEvent.click(first.nextElementSibling!)
  expect(last).toHaveFocus()
  fireEvent.click(last.nextElementSibling!)
  expect(screen.getByRole('button', { name: 'New connection' })).toHaveFocus()
})
