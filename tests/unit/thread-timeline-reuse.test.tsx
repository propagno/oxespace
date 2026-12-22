import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ThreadTimelineWindow } from '../../src/components/Threads/ThreadTimeline'

const measure = vi.hoisted(() => vi.fn())
vi.mock('../../src/components/Threads/sharedResizeObserver', () => ({ observeElementResize: () => () => {} }))
vi.mock('../../src/components/Threads/useThreadVirtualizer', () => ({
  useThreadVirtualizer: (keys: string[]) => ({
    measure, items: keys.map((key, index) => ({ key, index })), mountedCount: keys.length
  })
}))
afterEach(cleanup)

it('skips rebuilt geometry, renders changed content, and respects a new row callback', () => {
  const rows = Array.from({ length: 16 }, (_, index) => ({ key: String(index), text: 'old' }))
  const draw = vi.fn((row: typeof rows[number]) => row.text)
  const props = { scrollRef: { current: null }, followingRef: { current: false } }
  const view = render(<ThreadTimelineWindow {...props} rows={rows}>{draw}</ThreadTimelineWindow>)
  expect(draw).toHaveBeenCalledTimes(16)
  draw.mockClear()
  for (let i = 0; i < 30; i++) {
    view.rerender(<ThreadTimelineWindow {...props} rows={[...rows]}>{draw}</ThreadTimelineWindow>)
  }
  expect(draw).not.toHaveBeenCalled()
  expect(measure).toHaveBeenCalledTimes(16)
  const next = [...rows.slice(0, 15), { key: '15', text: 'new' }]
  view.rerender(<ThreadTimelineWindow {...props} rows={next}>{draw}</ThreadTimelineWindow>)
  expect(draw).toHaveBeenCalledTimes(1)
  expect(view.getByText('new')).toBeTruthy()
  const replacement = vi.fn(() => 'updated')
  view.rerender(<ThreadTimelineWindow {...props} rows={next}>{replacement}</ThreadTimelineWindow>)
  expect(replacement).toHaveBeenCalledTimes(16)
})
