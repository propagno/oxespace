import { afterEach, expect, it, vi } from 'vitest'
import { createParkDelay, hiddenPaneRelease } from '../../src/components/Terminal/webglPool'
import { memoryPressure } from '../../src/lib/memoryPressure'

vi.mock('../../src/lib/memoryPressure', () => ({ memoryPressure: vi.fn(() => 'normal'), onMemoryPressure: vi.fn() }))
afterEach(() => { vi.useRealTimers() })

it('cancels parking on a short absence or disposal and parks once after a sustained switch', () => {
  vi.useFakeTimers()
  const park = vi.fn()
  const delay = createParkDelay(park)
  delay.schedule()
  vi.advanceTimersByTime(150)
  delay.cancel()
  vi.advanceTimersByTime(500)
  expect(park).not.toHaveBeenCalled()
  delay.schedule()
  delay.schedule()
  vi.advanceTimersByTime(300)
  expect(park).toHaveBeenCalledTimes(1)
})

it('does not defer reclamation under pressure', () => {
  vi.mocked(memoryPressure).mockReturnValueOnce('high')
  const park = vi.fn()
  createParkDelay(park).schedule()
  expect(park).toHaveBeenCalledOnce()
})

it('keeps pending DOM draws measurable, while idle LRU victims still collapse', () => {
  expect(hiddenPaneRelease(false, true)).toEqual({ pause: true })
  expect(hiddenPaneRelease(false, false)).toEqual({ collapse: true })
  expect(hiddenPaneRelease(false, false, 'win32')).toEqual({ pause: true })
  expect(hiddenPaneRelease(false, false, 'linux')).toEqual({ collapse: true })
  expect(hiddenPaneRelease(true, false)).toEqual({ pause: true })
  expect(hiddenPaneRelease(true, true)).toEqual({ pause: true })
})
