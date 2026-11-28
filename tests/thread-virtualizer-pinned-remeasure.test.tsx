import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useThreadVirtualizer } from '../src/components/Threads/useThreadVirtualizer'

afterEach(() => { vi.unstubAllGlobals() })

/**
 * OXE-494 · A row re-measured after it mounted (a final answer settling a few px later) commits a taller virtual space
 * between frames. Pinned to the bottom, the conversation follows it in that same commit, not one frame later
 * (e2e/thread-jitter.spec.ts saw one frame 2 px off the bottom).
 */
it('a pinned conversation follows a re-measured row in the same commit, before the next frame', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', () => undefined)
  const runFrame = () => { const pending = frames.splice(0); for (const callback of pending) callback(0) }

  const scroll = document.createElement('div'), space = document.createElement('div')
  let contentHeight = 10 * 132
  Object.defineProperty(scroll, 'clientHeight', { get: () => 400 })
  Object.defineProperty(scroll, 'scrollHeight', { get: () => contentHeight })
  const keys = Array.from({ length: 10 }, (_, index) => String(index))
  const following = { current: true }
  const { result, unmount } = renderHook(() => useThreadVirtualizer(keys, { current: scroll }, following))
  act(() => {
    result.current.spaceRef.current = space
    scroll.scrollTop = contentHeight - 400
    result.current.updateViewport()
    runFrame()
  })

  // The last row settles 2 px taller than its first measurement.
  act(() => { result.current.measure('9', 9, 134) })
  contentHeight += 2
  // One frame: the measurement commits the new total. Without the same-commit follow the pin came a frame later.
  act(() => { runFrame() })
  expect(scroll.scrollTop).toBe(contentHeight)

  // Scrolled up (not following), nothing pins it to the bottom; rows above the window may still compensate scrollTop.
  following.current = false
  scroll.scrollTop = 100
  act(() => { result.current.measure('8', 8, 140) })
  contentHeight += 8
  act(() => { runFrame(); runFrame() })
  expect(scroll.scrollTop).toBeLessThan(contentHeight - 400)
  unmount()
})

it('a following conversation stays pinned when the mounted window moves and its padding rounds up', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', () => undefined)

  const scroll = document.createElement('div'), space = document.createElement('div')
  let contentHeight = 1000 * 132
  Object.defineProperty(scroll, 'clientHeight', { get: () => 400 })
  Object.defineProperty(scroll, 'scrollHeight', { get: () => contentHeight })
  const keys = Array.from({ length: 1000 }, (_, index) => String(index))
  const { result, unmount } = renderHook(() => useThreadVirtualizer(keys, { current: scroll }, { current: true }))
  act(() => {
    result.current.spaceRef.current = space
    scroll.scrollTop = contentHeight - 400
    result.current.updateViewport()
  })
  const before = result.current.items[0]?.key

  // The window moves a few rows (a scroll event after new content) and the rows leaving it become whole-pixel padding.
  contentHeight += 2
  act(() => {
    scroll.scrollTop = contentHeight - 400 - 2 - 5 * 132
    result.current.updateViewport()
  })
  expect(result.current.items[0]?.key).not.toBe(before)
  expect(scroll.scrollTop).toBe(contentHeight)
  unmount()
})
