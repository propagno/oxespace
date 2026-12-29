import { act, fireEvent, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import * as navigator from '../../src/components/Threads/ThreadPromptNavigator'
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

it('does not reformat unchanged prompts as the answer streams and refreshes edited titles', () => {
  const format = vi.spyOn(navigator, 'formatStickyPrompt')
  const scrollTo = vi.fn()
  const prompts = Array.from({ length: 3000 }, (_, i): ThreadTimelineItem => ({
    turnId: String(i), key: String(i), turnEvents: [], firstInTurn: true, lastInTurn: true,
    event: { type: 'message', id: String(i), role: 'user', text: 'Prompt ' + i }
  }))
  const tree = (text: string) => <ThreadTurnMinimap scrollTo={scrollTo} activeTurnId="77" rows={[
    ...prompts, { ...prompts[2999], key: 'answer', event: { type: 'message', role: 'assistant', id: 'answer', text } }
  ]} />
  try {
    const view = render(tree(''))
    expect(format).toHaveBeenCalledTimes(23)
    format.mockClear()
    for (let i = 1; i <= 32; i++) view.rerender(tree('x'.repeat(i)))
    expect(format).not.toHaveBeenCalled()
    prompts[77] = { ...prompts[77], event: { type: 'message', id: '77', role: 'user', text: '**Edited**' } }
    view.rerender(tree('done'))
    expect(format).toHaveBeenCalledOnce()
    fireEvent.click(view.getByTitle('78 / 3000 \u00b7 Edited'))
    expect(scrollTo).toHaveBeenCalledWith(77)
    view.unmount()
  } finally { format.mockRestore() }
})

it('keeps the original summary rules for pasted code, blank lines and fences', () => {
  expect(navigator.formatStickyPrompt('  \r\n  ~~~ts \r\n  `x`\r\n' + 'more\n'.repeat(50000))).toBe('x')
  expect(navigator.formatStickyPrompt('  ~~~ts \n ```')).toBe('~~~ts')
  expect(navigator.formatStickyPrompt('\n   \r\n')).toBe('')
})

it('routes keyboard navigation to the latest committed prompts and callback', () => {
  const root = document.createElement('div')
  root.className = 'thread-workbench'
  root.tabIndex = 0
  document.body.appendChild(root)
  const scrollRef = { current: root }
  const stale = vi.fn(), current = vi.fn()
  const rows = Array.from({ length: 3 }, (_, i): ThreadTimelineItem => ({
    turnId: String(i), key: String(i), turnEvents: [], firstInTurn: true, lastInTurn: true,
    event: { type: 'message', id: String(i), role: 'user', text: 'Prompt ' + i }
  }))
  const Navigator = navigator.ThreadPromptNavigator
  const view = render(<Navigator scrollRef={scrollRef} rows={rows.slice(0, 1)} scrollTo={stale} />)
  try {
    root.focus()
    view.rerender(<Navigator scrollRef={scrollRef} rows={rows} scrollTo={current} />)
    fireEvent.keyDown(root, { key: 'ArrowUp', altKey: true })
    expect(current).toHaveBeenCalledWith(2)
    expect(stale).not.toHaveBeenCalled()
  } finally {
    view.unmount()
    root.remove()
  }
})
