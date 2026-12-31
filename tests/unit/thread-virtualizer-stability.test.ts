// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ThreadSnapshot } from '../../shared/types/thread'
import { useThreadScrollAnchor } from '../../src/components/Threads/useThreadScrollAnchor'
import { useThreadVirtualizer } from '../../src/components/Threads/useThreadVirtualizer'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('OxeChat virtualizer & scroll anchor stability regressions', () => {
  it.each([false, true])('compensates a measured prefix once unless the reader moved (moved=%s)', moved => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    vi.stubGlobal('cancelAnimationFrame', () => undefined)
    const scroll = document.createElement('div')
    Object.defineProperty(scroll, 'clientHeight', { value: 300 })
    const follow = { current: false }, ref = { current: scroll }
    const existing = Array.from({ length: 100 }, (_, i) => 'row-' + i)
    function List({ keys }: { keys: string[] }) {
      const virtual = useThreadVirtualizer(keys, ref, follow, 100)
      return createElement('div', { ref: virtual.spaceRef },
        keys[0] === 'inserted' && createElement('div', { ref: (el: HTMLDivElement | null) => {
          if (el) virtual.measure('inserted', 0, 40, true)
        } }))
    }
    const { rerender } = render(createElement(List, { keys: existing }))
    rerender(createElement(List, { keys: ['inserted', 'unmeasured', ...existing] }))
    expect(scroll.scrollTop).toBe(200)
    if (moved) scroll.scrollTop = 75
    act(() => { for (const cb of frames.splice(0)) cb(0) })
    expect(scroll.scrollTop).toBe(moved ? 75 : 140)
  })

  it('keeps streaming growth out of React until the reader leaves the last row or a new row arrives', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    vi.stubGlobal('cancelAnimationFrame', () => undefined)
    const flush = () => act(() => { for (const cb of frames.splice(0)) cb(0) })
    const scroll = document.createElement('div')
    const space = document.createElement('div')
    let height = 500
    Object.defineProperty(scroll, 'clientHeight', { value: 100 })
    Object.defineProperty(scroll, 'scrollHeight', { get: () => height })
    const ref = { current: scroll }, following = { current: true }
    const { result, rerender } = renderHook((keys: string[]) =>
      useThreadVirtualizer(keys, ref, following, 100, false, 100, true),
    { initialProps: ['a', 'b'] })
    act(() => {
      result.current.spaceRef.current = space
      result.current.measure('b', 1, 400, true)
      scroll.scrollTop = 400
      result.current.updateViewport()
    })
    flush()
    flush()
    const initial = result.current
    act(() => {
      height = 600
      result.current.measure('b', 1, 500)
    })
    flush()
    expect(result.current).toBe(initial)
    expect(scroll.scrollTop).toBe(600)
    following.current = false
    scroll.scrollTop = 0
    act(() => result.current.updateViewport())
    expect(result.current.totalSize).toBe(600)
    following.current = true
    scroll.scrollTop = 500
    act(() => result.current.updateViewport())
    height = 650
    act(() => result.current.measure('b', 1, 550))
    rerender(['a', 'b', 'c'])
    expect(result.current.items.at(-1)?.start).toBe(650)
  })

  it('following at bottom: measuring an overscan row shorter than estimateSize does NOT yank scrollTop up', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
    vi.stubGlobal('cancelAnimationFrame', () => undefined)
    const runFrame = () => { const pending = frames.splice(0); for (const cb of pending) cb(0) }

    const scroll = document.createElement('div')
    const space = document.createElement('div')
    let contentHeight = 40 * 132
    let currentTop = contentHeight - 400
    const topWrites: number[] = []
    Object.defineProperty(scroll, 'clientHeight', { configurable: true, get: () => 400 })
    Object.defineProperty(scroll, 'scrollHeight', { configurable: true, get: () => contentHeight })
    Object.defineProperty(scroll, 'scrollTop', {
      configurable: true,
      get: () => currentTop,
      set: (value: number) => {
        topWrites.push(value)
        currentTop = Math.max(0, Math.min(value, contentHeight - 400))
      }
    })

    const keys = Array.from({ length: 40 }, (_, index) => `row-${index}`)
    const following = { current: true }
    const { result, unmount } = renderHook(() => useThreadVirtualizer(keys, { current: scroll }, following))

    act(() => {
      result.current.spaceRef.current = space
      result.current.updateViewport()
      runFrame()
    })
    topWrites.length = 0

    // Measure an overscan row above the visible start (index 30 < visibleStart ~36) as shorter (48px vs 132px).
    act(() => {
      result.current.measure('row-30', 30, 48)
    })

    // Must NOT yank scrollTop upward synchronously while following!
    expect(topWrites).toEqual([])
    expect(currentTop).toBe(contentHeight - 400)

    // When the layout commits, total height shrinks by 84px; browser clamps scrollTop to new end without ping-pong.
    contentHeight -= 84
    currentTop = contentHeight - 400
    act(() => { runFrame() })
    expect(topWrites).toEqual([])
    expect(currentTop).toBe(contentHeight - 400)

    unmount()
  })

  it('scrolled up: measuring a taller row above viewport defers scroll compensation to commit so updateViewport never sees mismatched coordinates', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
    vi.stubGlobal('cancelAnimationFrame', () => undefined)
    const runFrame = () => { const pending = frames.splice(0); for (const cb of pending) cb(0) }

    const scroll = document.createElement('div')
    const space = document.createElement('div')
    let contentHeight = 100 * 132
    let currentTop = 50 * 132
    Object.defineProperty(scroll, 'clientHeight', { configurable: true, get: () => 400 })
    Object.defineProperty(scroll, 'scrollHeight', { configurable: true, get: () => contentHeight })
    Object.defineProperty(scroll, 'scrollTop', {
      configurable: true,
      get: () => currentTop,
      set: (value: number) => { currentTop = Math.max(0, value) }
    })

    const keys = Array.from({ length: 100 }, (_, index) => `row-${index}`)
    const following = { current: false }
    const { result, unmount } = renderHook(() => useThreadVirtualizer(keys, { current: scroll }, following))

    act(() => {
      result.current.spaceRef.current = space
      result.current.updateViewport()
      runFrame()
    })

    const paddingBefore = result.current.paddingTop
    const scrollBefore = scroll.scrollTop
    const firstVisibleIndex = 50
    // Measure an overscan row above the visible start (index 47) as 100px taller than estimateSize (232px vs 132px).
    act(() => {
      result.current.measure('row-47', 47, 232)
    })

    // BEFORE the measurementVersion commit: neither geometry nor scrollTop has shifted yet,
    // so updateViewport() stays in the exact same coordinate system (zero 1-frame mismatch!).
    expect(scroll.scrollTop).toBe(scrollBefore)
    expect(result.current.paddingTop).toBe(paddingBefore)
    act(() => { result.current.updateViewport() })
    expect(result.current.items.some(item => item.index === firstVisibleIndex)).toBe(true)

    // AFTER the measurementVersion commit: scrollTop and geometry update atomically by +100px.
    contentHeight += 100
    act(() => { runFrame() })
    expect(scroll.scrollTop).toBe(scrollBefore + 100)
    expect(result.current.totalSize).toBe(100 * 132 + 100)
    expect(result.current.items.some(item => item.index === firstVisibleIndex)).toBe(true)

    unmount()
  })

  it('records first measurements within 1px of estimateSize (131-133px) while ignoring subsequent 1px DPI jitter', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
    vi.stubGlobal('cancelAnimationFrame', () => undefined)
    const runFrame = () => { const pending = frames.splice(0); for (const cb of pending) cb(0) }

    const scroll = document.createElement('div')
    const space = document.createElement('div')
    Object.defineProperty(scroll, 'clientHeight', { configurable: true, get: () => 400 })
    const keys = ['a', 'b']
    const { result, unmount } = renderHook(() => useThreadVirtualizer(keys, { current: scroll }, { current: false }, 132))
    act(() => { result.current.spaceRef.current = space; result.current.updateViewport(); runFrame() })

    // First measurement of 'a' is 131px (1px off estimateSize=132): MUST be recorded.
    act(() => { result.current.measure('a', 0, 131); runFrame() })
    expect(result.current.totalSize).toBe(131 + 132)

    // Subsequent 1px DPI jitter (131.6 -> rounds to 132, delta 1px): MUST be ignored.
    act(() => { result.current.measure('a', 0, 131.6); runFrame() })
    expect(result.current.totalSize).toBe(131 + 132)

    unmount()
  })

  it('fractional-DPI distance (0.8px <= 1.5px) does NOT trigger spurious scroll-pin writes on 1s clock mutations, while >1.5px does', async () => {
    const snapshot = {
      thread: { id: 'thread-dpi' },
      events: [{ type: 'message', id: 'a1', role: 'assistant', text: 'working' }]
    } as unknown as ThreadSnapshot

    let resizeCallback: ResizeObserverCallback | null = null
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) { resizeCallback = cb }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)

    let anchorRef: ReturnType<typeof useThreadScrollAnchor> | null = null
    function Harness() {
      const anchor = useThreadScrollAnchor(snapshot, 'thread-dpi')
      anchorRef = anchor
      return createElement(
        'div',
        { className: 'thread-view', 'data-testid': 'view' },
        createElement(
          'div',
          { ref: anchor.timeline, 'data-testid': 'timeline', ...anchor.timelineProps },
          createElement('div', { ref: anchor.content, 'data-testid': 'content' }, createElement('time', null, '1s'))
        )
      )
    }

    const view = render(createElement(Harness))
    const root = view.getByTestId('view')
    const el = view.getByTestId('timeline')
    const content = view.getByTestId('content')
    const setPropertySpy = vi.spyOn(root.style, 'setProperty')

    const size = { scrollHeight: 1000, clientHeight: 500, offsetWidth: 512, clientWidth: 500 }
    let top = 499.2 // 0.8px away from bottom (typical Windows 125%/150% fractional DPI gap)
    const writes: number[] = []
    const readHeight = vi.fn(() => size.scrollHeight)
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: readHeight })
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => size.clientHeight })
    Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => size.offsetWidth })
    Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => size.clientWidth })
    Object.defineProperty(el, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (value: number) => { writes.push(value); top = value }
    })

    // 1s clock tick mutates text inside content with 0.8px fractional DPI gap: MUST NOT write scrollTop.
    await act(async () => {
      content.querySelector('time')!.textContent = '2s'
      await Promise.resolve()
    })
    expect(writes).toEqual([])

    // ResizeObserver fires twice with same scrollbar width and 0.8px gap:
    // MUST NOT write scrollTop, and MUST set --thread-scrollbar-width only once!
    readHeight.mockClear()
    act(() => { resizeCallback?.([], {} as ResizeObserver) })
    expect(readHeight).toHaveBeenCalledTimes(1)
    expect(readHeight.mock.invocationCallOrder[0]).toBeLessThan(setPropertySpy.mock.invocationCallOrder[0])
    act(() => { resizeCallback?.([], {} as ResizeObserver) })
    expect(writes).toEqual([])
    expect(setPropertySpy).toHaveBeenCalledTimes(1)
    expect(setPropertySpy).toHaveBeenCalledWith('--thread-scrollbar-width', '12px')

    // Genuine growth (> 1.5px, e.g. 2px) while pointer is held down: MUST NOT yank scrollTop mid-drag.
    size.scrollHeight = 1002
    act(() => { anchorRef!.timelineProps.onPointerDown() })
    await act(async () => {
      content.querySelector('time')!.textContent = '3s'
      await Promise.resolve()
    })
    expect(writes).toEqual([])

    // After pointerup, a genuine > 1.5px growth pins to bottom cleanly.
    act(() => { window.dispatchEvent(new Event('pointerup')) })
    await act(async () => {
      content.querySelector('time')!.textContent = '4s'
      await Promise.resolve()
    })
    expect(writes).toEqual([1002])

    view.unmount()
  })
})

it('pins the same key and offset when older history and new work arrive together', () => {
  const scroll = document.createElement('div')
  Object.defineProperty(scroll, 'clientHeight', { value: 300 })
  const scrollRef = { current: scroll }
  const following = { current: false }
  const keys = Array.from({ length: 40 }, (_, index) => 'k' + index)
  const { result, rerender } = renderHook((rows: string[]) =>
    useThreadVirtualizer(rows, scrollRef, following, 100), { initialProps: keys })
  const space = document.createElement('div')
  result.current.spaceRef.current = space
  scroll.scrollTop = 245
  act(() => result.current.updateViewport())
  rerender(['earlier1', 'earlier2', ...keys, 'below1', 'below2', 'below3'])
  expect(Math.abs(scroll.scrollTop - 445)).toBeLessThanOrEqual(2)
  expect(result.current.totalSize).toBe(4500)
  rerender(['earlier1', 'earlier2', ...keys, 'below1', 'below2', 'below3', 'below4'])
  expect(scroll.scrollTop).toBe(445)
})

it('drops obsolete measurements and retains a measured prefix during tail resizes', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', () => undefined)
  const scroll = document.createElement('div')
  Object.defineProperty(scroll, 'clientHeight', { value: 300 })
  const scrollRef = { current: scroll }
  const following = { current: false }
  const keys = ['head', 'mid', 'tail']
  const { result, rerender } = renderHook((rows: string[]) =>
    useThreadVirtualizer(rows, scrollRef, following, 100), { initialProps: keys })
  const measure = (key: string, index: number, size: number) => act(() => {
    result.current.measure(key, index, size)
    for (const cb of frames.splice(0)) cb(0)
  })
  measure('head', 0, 60)
  measure('tail', 2, 190)
  expect(result.current.totalSize).toBe(350)
  rerender(['head', 'mid'])
  rerender(keys)
  expect(result.current.totalSize).toBe(260)
})

it('only estimates appended rows when the bound index function changes', () => {
  const scrollRef = { current: document.createElement('div') }
  const following = { current: false }
  const estimate = vi.fn(() => 100)
  const keys = Array.from({ length: 12_000 }, (_, i) => String(i))
  const { result, rerender } = renderHook((rows: string[]) =>
    useThreadVirtualizer(rows, scrollRef, following, () => estimate(), true, estimate), { initialProps: keys })
  estimate.mockClear()
  rerender([...keys, 'new'])
  expect(estimate).toHaveBeenCalledTimes(1)
  expect(result.current.totalSize).toBe(1_200_100)
})

it('invalidates unmounted heights on width changes without moving the reading anchor', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', () => undefined)
  const scroll = document.createElement('div')
  Object.defineProperty(scroll, 'clientHeight', { value: 300 })
  const space = document.createElement('div')
  let width = 1200
  Object.defineProperty(space, 'clientWidth', { get: () => width })
  const ref = { current: scroll }, follow = { current: false }
  const keys = Array.from({ length: 500 }, (_, i) => String(i))
  const { result } = renderHook(() => useThreadVirtualizer(keys, ref, follow, 100))
  result.current.spaceRef.current = space
  act(() => {
    result.current.updateViewport()
    result.current.measure('0', 0, 180)
    for (const cb of frames.splice(0)) cb(0)
  })
  scroll.scrollTop = 5089
  act(() => result.current.updateViewport())
  width = 640
  act(() => result.current.updateViewport())
  expect(result.current.totalSize).toBe(50000)
  expect(scroll.scrollTop).toBe(5009)
})
