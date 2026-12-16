// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ApprovalQueue } from '../../src/components/Approvals/ApprovalQueue'
import { changeLanguage } from '../../src/i18n'

afterEach(cleanup)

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
