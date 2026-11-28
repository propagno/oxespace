// OXE-505 · Monaco's warm-up waits for the person's first input (then the next idle moment), so it is never the longest
// task of a start; a window nobody touches still warms it after the fallback delay. Behavioural, over a real EventTarget.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { afterFirstInput } from '../src/lib/afterFirstInput'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('OXE-505 · warm-up after the first input', () => {
  test('nothing runs before the first input, and it runs once at idle after it', () => {
    const idle: Array<() => void> = []
    vi.stubGlobal('requestIdleCallback', (cb: () => void) => { idle.push(cb); return idle.length })
    const target = new EventTarget()
    const task = vi.fn()
    afterFirstInput(task, 20_000, target as never)
    vi.advanceTimersByTime(10_000)
    expect(task).not.toHaveBeenCalled()
    expect(idle).toHaveLength(0)
    target.dispatchEvent(new Event('pointerdown'))
    target.dispatchEvent(new Event('keydown'))
    expect(idle).toHaveLength(1)
    idle[0]()
    expect(task).toHaveBeenCalledTimes(1)
    // The fallback no longer fires once the input came.
    vi.advanceTimersByTime(20_000)
    expect(idle).toHaveLength(1)
  })

  test('a window nobody touches warms it after the fallback delay', () => {
    const target = new EventTarget()
    const task = vi.fn()
    afterFirstInput(task, 20_000, target as never)
    vi.advanceTimersByTime(19_999)
    expect(task).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    vi.runOnlyPendingTimers()
    expect(task).toHaveBeenCalledTimes(1)
  })

  test('cancelled before the input, it never runs', () => {
    const target = new EventTarget()
    const task = vi.fn()
    const cancel = afterFirstInput(task, 20_000, target as never)
    cancel()
    target.dispatchEvent(new Event('pointerdown'))
    vi.runAllTimers()
    expect(task).not.toHaveBeenCalled()
  })
})
