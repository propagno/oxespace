// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ThreadTimelineWindow } from '../../src/components/Threads/ThreadTimeline'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('keeps visible row measurements and observers through 32 appends to a 5,000-row timeline', () => {
  // Freeze the opening window so the overscan transition cannot add unrelated rows.
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const observe = vi.fn(), unobserve = vi.fn()
  vi.stubGlobal('ResizeObserver', class {
    observe = observe
    unobserve = unobserve
    disconnect() {}
  })
  // jsdom reports zero height even for non-empty messages. The virtualizer
  // correctly replaces zero-height rows to fill the viewport in that case.
  const reads = new Map<Element, number>()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    reads.set(this, (reads.get(this) ?? 0) + 1)
    return new DOMRect(0, 0, 640, 132)
  })
  const scroll = document.createElement('div')
  Object.defineProperty(scroll, 'clientHeight', { value: 720 })
  const props = { scrollRef: { current: scroll }, followingRef: { current: false }, estimateRowSize: () => 132 }
  type Row = { key: string }
  const draw = (row: Row) => row.key
  const tree = (rows: Row[]) => <ThreadTimelineWindow {...props} rows={rows}>{draw}</ThreadTimelineWindow>
  let rows = Array.from({ length: 5000 }, (_, i) => ({ key: String(i) }))
  const view = render(tree(rows))
  const mounted = Array.from(view.container.querySelectorAll('.thread-virtual-row'))
  expect(mounted.length).toBeGreaterThan(1)
  for (const row of mounted) expect(reads.get(row)).toBeGreaterThan(0)
  reads.clear()
  observe.mockClear()
  unobserve.mockClear()
  for (let i = 0; i < 32; i++) {
    rows = [...rows, { key: 'answer-' + i }]
    view.rerender(tree(rows))
  }
  expect(Array.from(view.container.querySelectorAll('.thread-virtual-row'))).toHaveLength(mounted.length)
  expect(unobserve).not.toHaveBeenCalledWith(scroll)
  for (const row of mounted) {
    expect(view.container.contains(row)).toBe(true)
    expect(observe).not.toHaveBeenCalledWith(row)
    expect(unobserve).not.toHaveBeenCalledWith(row)
    expect(reads.has(row)).toBe(false)
  }

  view.rerender(tree([{ key: 'replacement' }, ...rows.slice(1)]))
  expect(unobserve).toHaveBeenCalledWith(mounted[0])
  expect(observe).toHaveBeenCalledWith(view.container.querySelector('[data-thread-row="replacement"]'))
  view.unmount()
  expect(unobserve).toHaveBeenCalledWith(mounted[1])
})
