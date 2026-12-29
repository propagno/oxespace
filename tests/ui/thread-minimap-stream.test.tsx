import { act, fireEvent, render } from '@testing-library/react'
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

it('drops hidden ticks and resumes navigation from the latest rows when the container widens', () => {
  const container = document.createElement('section')
  let resize!: (width: number) => void
  const unobserve = vi.fn()
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) {
      resize = width => callback([{
        target: container, contentRect: new DOMRect(0, 0, width, 100),
        borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: []
      }], this)
    }
    observe() {}
    disconnect() {}
    unobserve = unobserve
  })
  try {
    const rows = Array.from({ length: 4 }, (_, index): ThreadTimelineItem => ({
      turnId: String(index), key: String(index), turnEvents: [], firstInTurn: true, lastInTurn: true,
      event: { type: 'message', id: String(index), role: 'user', text: 'Prompt ' + index }
    }))
    const props = { containerRef: { current: container }, activeTurnId: null, scrollTo: vi.fn() }
    const view = render(<ThreadTurnMinimap {...props} rows={rows.slice(0, 3)} />)
    expect(view.getAllByRole('button')).toHaveLength(3)
    act(() => resize(960))
    view.rerender(<ThreadTurnMinimap {...props} rows={rows} />)
    expect(view.queryByRole('navigation')).toBeNull()
    act(() => resize(961))
    const last = view.getAllByRole('button').at(-1)!
    expect(last).toHaveAttribute('aria-current', 'step')
    fireEvent.click(last)
    expect(props.scrollTo).toHaveBeenCalledWith(3)
    view.unmount()
    expect(unobserve).toHaveBeenCalledWith(container)
  } finally { vi.unstubAllGlobals() }
})
