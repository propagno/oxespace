import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { OxeQuerySidebar } from '../src/components/OxeQuery/OxeQuerySidebar'
import { OxeQueryView } from '../src/components/OxeQuery/OxeQueryView'
import { useOxeQueryStore } from '../src/components/OxeQuery/oxequery.store'
import { installFakeOxeQuery } from './helpers/oxequery-api'

const loaded = vi.hoisted(() => ({ dialog: vi.fn(), activity: vi.fn() }))
vi.mock('../src/components/OxeQuery/ConnectionDialog', () => {
  loaded.dialog()
  return { ConnectionDialog: () => <span>Connection editor</span> }
})
vi.mock('../src/components/OxeQuery/ActivityPanel', () => {
  loaded.activity()
  return { ActivityPanel: () => <span>Activity history</span> }
})
afterEach(() => {
  cleanup()
  useOxeQueryStore.setState({ connections: [], tabs: [], activeTab: '' })
  useOxeQueryStore.getState().closeDialog()
})

it('refreshes once per entry and opens connection and activity tools only on demand', async () => {
  const api = installFakeOxeQuery()
  api.on('connections.list', [])
  const view = (active: boolean) => <>{active && <OxeQuerySidebar />}<OxeQueryView active={active} /></>
  const { rerender } = render(view(true))
  await waitFor(() => expect(api.callsOf('connections.list')).toHaveLength(1))
  rerender(view(false))
  rerender(view(true))
  await waitFor(() => expect(api.callsOf('connections.list')).toHaveLength(2))
  expect(loaded.dialog).not.toHaveBeenCalled()
  expect(loaded.activity).not.toHaveBeenCalled()
  act(() => useOxeQueryStore.getState().openDialog(null))
  await screen.findByText('Connection editor')
  act(() => {
    useOxeQueryStore.getState().closeDialog()
    useOxeQueryStore.getState().openActivity()
  })
  await screen.findByText('Activity history')
  expect(api.callsOf('connections.list')).toHaveLength(2)
})
