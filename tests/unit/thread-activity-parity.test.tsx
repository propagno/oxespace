import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ThreadEvent } from '../../shared/types/thread'
import type { ThreadMediaGalleryItem } from '../../shared/types/media'
import { ThreadActivityGroup, filterMediaForEvents } from '../../src/components/Threads/ThreadActivityGroup'
import { changeLanguage } from '../../src/i18n'

type Tool = Extract<ThreadEvent, { type: 'tool' }>
const tool: Tool = { type: 'tool', id: 'x', name: 'Grep', detail: 'config', state: 'running' }
afterEach(async () => { cleanup(); vi.restoreAllMocks(); await changeLanguage('en') })

it('distinguishes an active search, an incomplete reply, a listing and a confirmed result', async () => {
  await changeLanguage('pt-BR')
  const show = (event: Tool) => <ThreadActivityGroup mode="normal" events={[event]} />
  const view = render(show(tool))
  fireEvent.click(screen.getByRole('button', { name: /Explorando/ }))
  expect(view.container).toHaveTextContent('Buscando')
  expect(view.container).not.toHaveTextContent(/achado|Fez/)
  view.rerender(show({ ...tool, state: 'completed', output: 'header\nfile:3: text', completedAt: Date.now() }))
  expect(view.container).toHaveTextContent('Fez 1 busca')
  expect(view.container).not.toHaveTextContent(/achado|\d+,\d s/)
  view.rerender(show({ ...tool, state: 'completed', output: 'file:3: text' }))
  expect(view.container).toHaveTextContent('1 achado')
  view.rerender(show({ ...tool, name: 'LS', state: 'completed' }))
  expect(view.container).toHaveTextContent('Listou 1 diretório')
  expect(view.container).not.toHaveTextContent('arquivo')
})

it.each(['normal', 'verbose', 'debug', 'summary'] as const)('keeps recovery visible in %s', mode => {
  const run = vi.fn()
  const event = { ...tool, name: 'Bash', state: 'unknown' as const, interrupted: true, detail: 'npm test' }
  render(<ThreadActivityGroup events={[event]} mode={mode} onResolveInterrupted={run} />)
  expect(screen.getByRole('button', { name: 'Dismiss' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  expect(run).toHaveBeenCalledExactlyOnceWith('/continue-interrupted x')
})

it('isolates repeated IDs by turn, agent and attempt and drops ambiguous legacy links', () => {
  const item: ThreadMediaGalleryItem = { eventId: tool.id, toolName: tool.name, turnId: 'u', agentId: 'b', attempt: 2, source: 'tool',
    id: 'image', name: 'pic.png', mediaUrl: '', thumbUrl: '', previewUrl: '', kind: 'image' }
  const scoped = { ...tool, agentId: 'b', attempt: 2 }
  expect(filterMediaForEvents([item], [scoped], 'u')).toEqual([item])
  expect(filterMediaForEvents([item], [scoped], 'v')).toEqual([])
  expect(filterMediaForEvents([item], [{ ...scoped, attempt: 1 }], 'u')).toEqual([])
  expect(filterMediaForEvents([item], [{ ...scoped, agentId: 'a' }], 'u')).toEqual([])
  const legacy = { ...item, agentId: undefined, attempt: undefined }
  expect(filterMediaForEvents([legacy], [tool], 'u', [tool, { ...tool }])).toEqual([])
})

it('parses query JSON only on demand and keeps a bounded, keyboard-scrollable preview', () => {
  const output = JSON.stringify({ columns: Array(21).fill('field'), rows: Array(60).fill(Array(21).fill(1)) })
  const parse = vi.spyOn(JSON, 'parse')
  render(<ThreadActivityGroup mode="normal" events={[{ ...tool, name: 'oxespace_db_query', state: 'completed', detail: 'select 1', output }]} />)
  expect(parse).not.toHaveBeenCalledWith(output)
  fireEvent.click(screen.getByRole('button', { name: /select 1/ }))
  expect(parse).toHaveBeenCalledWith(output)
  const region = screen.getByRole('region', { name: 'Query results' })
  expect(region.tabIndex).toBe(0)
  expect(region.querySelectorAll('td')).toHaveLength(1000)
  expect(screen.getByText('View original output')).toBeVisible()
})
