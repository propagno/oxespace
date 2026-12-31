import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { OxeQueryView } from '../src/components/OxeQuery/OxeQueryView'
import { useOxeQueryStore } from '../src/components/OxeQuery/oxequery.store'
import { connection, installFakeOxeQuery } from './helpers/oxequery-api'

const loaded = vi.hoisted(() => ({ sql: vi.fn(), mongo: vi.fn() }))
vi.mock('../src/components/OxeQuery/SqlWorkbench', () => {
  loaded.sql()
  return { SqlWorkbench: () => <span>SQL surface</span> }
})
vi.mock('../src/components/OxeQuery/MongoWorkbench', () => {
  loaded.mongo()
  return { MongoWorkbench: () => <span>Mongo surface</span> }
})

afterEach(() => {
  cleanup()
  useOxeQueryStore.setState({ connections: [], tabs: [], activeTab: '' })
})

it('loads each database editor only on demand and preserves the mounted editor in another tab', async () => {
  const sql = connection()
  const mongo = connection({ id: 'mongo', engine: 'mongodb', name: 'logs' })
  const connections = [sql, mongo]
  installFakeOxeQuery().on('connections.list', connections)
  useOxeQueryStore.setState({ connections, tabs: [], activeTab: '' })
  render(<OxeQueryView active />)
  await screen.findByRole('button', { name: 'New connection' })
  expect(loaded.sql).not.toHaveBeenCalled()
  expect(loaded.mongo).not.toHaveBeenCalled()
  act(() => useOxeQueryStore.getState().openDialog(null))
  await waitFor(() => expect(loaded.sql).toHaveBeenCalledOnce())
  expect(loaded.mongo).not.toHaveBeenCalled()
  expect(useOxeQueryStore.getState().tabs).toHaveLength(0)
  act(() => useOxeQueryStore.getState().closeDialog())
  act(() => useOxeQueryStore.getState().openConnection(sql))
  const first = await screen.findByText('SQL surface')
  expect(loaded.mongo).not.toHaveBeenCalled()
  act(() => useOxeQueryStore.getState().openConnection(mongo))
  expect(await screen.findByText('Mongo surface')).toBeVisible()
  expect(first).toBeInTheDocument()
  act(() => useOxeQueryStore.getState().openConnection(sql))
  expect(screen.getByText('SQL surface')).toBe(first)
  expect(loaded.sql).toHaveBeenCalledOnce()
  expect(loaded.mongo).toHaveBeenCalledOnce()
})
