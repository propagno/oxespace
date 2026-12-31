// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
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

it('takes pinned row sizes from the shared observer and keeps its measurements for navigation', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  let resize!: ResizeObserverCallback
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: ResizeObserverCallback) { resize = cb }
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  const scroll = document.createElement('div')
  const height = vi.fn(() => 720)
  Object.defineProperty(scroll, 'clientHeight', { get: height })
  const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
  const scrollToRef = { current: null as ((index: number) => void) | null }
  const view = render(<ThreadTimelineWindow rows={[{ key: 'a' }, { key: 'b' }]}
    scrollRef={{ current: scroll }} followingRef={{ current: true }} scrollToRef={scrollToRef}>
    {row => row.key}
  </ThreadTimelineWindow>)
  const row = view.container.querySelector('.thread-virtual-row')!
  expect(rects.mock.contexts).not.toContain(row)
  const notify = () => resize([{ target: row, borderBoxSize: [{ blockSize: 256, inlineSize: 720 }] } as unknown as ResizeObserverEntry], {} as ResizeObserver)
  act(() => { notify(); for (const frame of frames.splice(0)) frame(0) })
  height.mockClear()
  act(notify)
  expect(height).not.toHaveBeenCalled()
  act(() => scrollToRef.current!(1))
  expect(scroll.scrollTop).toBe(256 - 48)
})

it('still measures pinned rows synchronously without ResizeObserver', () => {
  vi.stubGlobal('ResizeObserver', undefined)
  const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
  const view = render(<ThreadTimelineWindow rows={[{ key: 'a' }]}
    scrollRef={{ current: document.createElement('div') }} followingRef={{ current: true }}>
    {row => row.key}
  </ThreadTimelineWindow>)
  expect(rects.mock.contexts).toContain(view.container.querySelector('.thread-virtual-row'))
})
