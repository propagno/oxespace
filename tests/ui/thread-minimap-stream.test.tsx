import { fireEvent, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ThreadTurnMinimap } from '../../src/components/Threads/ThreadTurnMinimap'
import type { ThreadTimelineItem } from '../../src/components/Threads/threadTimelineModel'

it('keeps the current prompt and endpoints navigable in a condensed streaming history', () => {
  const scrollTo = vi.fn()
  const rows = Array.from({ length: 3000 }, (_, index): ThreadTimelineItem => ({
    turnId: String(index), key: String(index), turnEvents: [], firstInTurn: true, lastInTurn: true,
    event: { type: 'message', id: String(index), role: 'user', text: '**Prompt ' + index + '**' }
  }))
  const view = render(<ThreadTurnMinimap rows={rows} activeTurnId="77" scrollTo={scrollTo} />)
  expect(view.getAllByRole('button')).toHaveLength(23)
  expect(view.getByTitle('1 / 3000 · Prompt 0')).toBeVisible()
  const active = view.getByTitle('78 / 3000 · Prompt 77')
  expect(active).toHaveAttribute('aria-current', 'step')
  fireEvent.click(active)
  expect(scrollTo).toHaveBeenCalledWith(77)
  view.rerender(<ThreadTurnMinimap rows={rows.slice()} activeTurnId={null} scrollTo={scrollTo} />)
  expect(view.getAllByRole('button')).toHaveLength(22)
  expect(view.getByTitle('3000 / 3000 · Prompt 2999')).toHaveAttribute('aria-current', 'step')
})
