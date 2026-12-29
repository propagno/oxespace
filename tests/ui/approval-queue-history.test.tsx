// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ApprovalQueue } from '../../src/components/Approvals/ApprovalQueue'
import { changeLanguage } from '../../src/i18n'

afterEach(cleanup)

it('keeps a single keyboard target and moves the preview directly to the command for one request', async () => {
  await changeLanguage('en')
  const respond = vi.fn()
  render(<ApprovalQueue items={[{
    agent: 'Codex', conversation: 'Demo',
    request: {
      id: 'build', nativeId: '1', nativeMethod: 'command', kind: 'approval',
      state: 'pending', createdAt: 1, generation: 1, title: 'Build project', command: 'npm run build'
    }
  }]} decided={[]} onRespond={respond} />)
  const list = screen.getByRole('listbox')
  const row = within(list).getByRole('option', { selected: true })
  expect(list.getAttribute('aria-activedescendant')).toBe(row.id)
  expect(screen.getAllByText('Build project')).toHaveLength(1)
  expect(screen.getByText('1 waiting')).toBeTruthy()
  expect(row.textContent).toContain('Codex · Demo')
  expect(screen.getByRole('region', { name: 'Selected request impact' }).textContent).toContain('npm run build')
  list.focus()
  fireEvent.keyDown(list, { key: 'd' })
  expect(respond).toHaveBeenCalledWith('build', { decision: 'decline' })
})

it('tracks the active request across the queue without answering it', async () => {
  await changeLanguage('en')
  const items = ['Build', 'Review', 'Test'].map((title, index) => ({
    agent: 'Codex', conversation: 'Demo',
    request: {
      id: String(index), nativeId: String(index), nativeMethod: 'command', kind: 'approval' as const,
      state: 'pending' as const, createdAt: index, generation: 1, title
    }
  }))
  const respond = vi.fn()
  render(<ApprovalQueue items={items} decided={[]} onRespond={respond} />)
  const list = screen.getByRole('listbox')
  const rows = within(list).getAllByRole('option')
  list.focus()
  for (const [key, index] of [['End', 2], ['ArrowUp', 1], ['Home', 0], ['ArrowDown', 1]] as const) {
    fireEvent.keyDown(list, { key })
    expect(rows[index].getAttribute('aria-selected')).toBe('true')
    expect(document.getElementById(list.getAttribute('aria-activedescendant')!)).toBe(rows[index])
    expect(document.activeElement).toBe(list)
  }
  expect(respond).not.toHaveBeenCalled()
})

it('shows recent decisions first with context and no empty impact pane', async () => {
  await changeLanguage('en')
  const decided = [
    { id: 'a', agent: 'Claude', title: 'Build', resolvedAt: 100, outcome: 'allow-session' },
    { id: 'b', agent: 'Codex', conversation: 'UI', title: 'Test', resolvedAt: 200, outcome: 'declined' }
  ]
  render(<ApprovalQueue items={[]} decided={decided} onRespond={vi.fn()} />)
  const rows = within(screen.getByRole('region', { name: 'Decided today' })).getAllByRole('listitem')
  expect(rows[0].textContent).toContain('Codex · UI')
  expect(rows[0].textContent).toContain('Denied')
  expect(rows[1].textContent).toContain('For session')
  expect(rows[0].querySelector('time')?.dateTime).toBe(new Date(200).toISOString())
  expect(screen.queryByRole('region', { name: 'Selected request impact' })).toBeNull()
  expect(screen.getByText('All clear')).toBeTruthy()
})
