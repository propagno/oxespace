import { expect, it, vi } from 'vitest'
import { deferInitialWebgl } from '../../src/components/Terminal/webglPool'
import { watchWebglContextLoss } from '../../src/components/Terminal/webglContextGuard'

it('keeps the focused pane immediate during Windows grid restore', () => {
  expect(deferInitialWebgl('win32', 'a', 'b')).toBe(true)
  expect(deferInitialWebgl('win32', 'a', 'a')).toBe(false)
  expect(deferInitialWebgl('win32', null, 'a')).toBe(false)
  expect(deferInitialWebgl('linux', 'a', 'b')).toBe(false)
})

it('returns WebGL on final pagehide only and suppresses pending recovery', () => {
  vi.useFakeTimers()
  try {
    const view = new EventTarget()
    const canvas = Object.assign(new EventTarget(), { ownerDocument: { defaultView: view } })
    const loseContext = vi.fn()
    const gl = { canvas, isContextLost: () => false, getExtension: () => ({ loseContext }) }
    const recover = vi.fn()
    const watch = () => watchWebglContextLoss(gl as unknown as WebGL2RenderingContext, recover)
    watch()()
    view.dispatchEvent(new Event('pagehide'))
    expect(loseContext).not.toHaveBeenCalled()
    const stop = watch()
    view.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }))
    expect(loseContext).not.toHaveBeenCalled()
    canvas.dispatchEvent(new Event('webglcontextlost'))
    view.dispatchEvent(new Event('pagehide'))
    view.dispatchEvent(new Event('pagehide'))
    vi.runAllTimers()
    expect(loseContext).toHaveBeenCalledTimes(1)
    expect(recover).not.toHaveBeenCalled()
    stop()
  } finally {
    vi.useRealTimers()
  }
})
