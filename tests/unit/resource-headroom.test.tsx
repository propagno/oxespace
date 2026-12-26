import { act, renderHook } from '@testing-library/react'
import { useResources } from '../../src/components/Background/useResources'
import { expect, it, vi } from 'vitest'
import { lowHeadroom } from '../../electron/main/services/resource-pressure'
import { visibleInterval } from '../../src/components/Threads/visibleInterval'

it('limits optional work below ten percent available, capped at 1.5 GiB', () => {
  const gib = 1024 ** 3
  expect(lowHeadroom(0.7 * gib, 8 * gib)).toBe(true)
  expect(lowHeadroom(gib, 8 * gib)).toBe(false)
  expect(lowHeadroom(gib, 16 * gib)).toBe(true)
  expect(lowHeadroom(2 * gib, 64 * gib)).toBe(false)
  expect(lowHeadroom(0, 0)).toBe(false)
})

it('stops hidden timers, refreshes once on return and removes listeners', () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const tick = vi.fn()
  const sync = () => document.dispatchEvent(new Event('visibilitychange'))
  const stop = visibleInterval(tick, 1000, true)
  try {
    vi.advanceTimersByTime(60_000)
    expect(tick).not.toHaveBeenCalled()
    hidden.mockReturnValue(false)
    sync()
    sync()
    vi.advanceTimersByTime(2000)
    expect(tick).toHaveBeenCalledTimes(3)
    hidden.mockReturnValue(true)
    sync()
    vi.advanceTimersByTime(60_000)
    stop()
    hidden.mockReturnValue(false)
    sync()
    expect(tick).toHaveBeenCalledTimes(3)
  } finally { stop(); hidden.mockRestore(); vi.useRealTimers() }
})

it('suspends when Electron hides a window even if Chromium reports it visible', () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  let notify!: (visible: boolean) => void
  const release = vi.fn()
  vi.stubGlobal('oxe', { diagnostics: { onWindowVisible(listener: typeof notify) {
    notify = listener
    notify(false)
    return release
  } } })
  const tick = vi.fn()
  const stop = visibleInterval(tick, 1000, true)
  try {
    vi.advanceTimersByTime(5000)
    expect(tick).not.toHaveBeenCalled()
    notify(true)
    notify(true)
    expect(tick).toHaveBeenCalledOnce()
    notify(false)
    vi.advanceTimersByTime(5000)
    expect(tick).toHaveBeenCalledOnce()
  } finally {
    stop()
    vi.unstubAllGlobals()
    hidden.mockRestore()
    vi.useRealTimers()
  }
  expect(release).toHaveBeenCalledOnce()
})

it('drops a pending sample across 100 panel reopenings without overlapping readers or leaking listeners', async () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  let finish!: (sample: unknown) => void
  const resourceUsage = vi.fn(() => new Promise(resolve => { finish = resolve }))
  const release = vi.fn()
  const onWindowVisible = vi.fn(() => release)
  vi.stubGlobal('oxe', { diagnostics: { onWindowVisible, resourceUsage } })
  const sample = { processes: 1, cpuPercent: 0, memoryBytes: 50, readBps: 0, writeBps: 0,
    systemMemory: 500, availableMemory: 400, partial: false, warming: false, at: 1, ioAvailable: false, groups: [] }
  try {
    for (let i = 0; i < 100; i++) renderHook(useResources).unmount()
    const panel = renderHook(useResources)
    try {
      expect(resourceUsage).toHaveBeenCalledTimes(1)
      expect(onWindowVisible.mock.calls.length - release.mock.calls.length).toBe(1)
      await act(async () => finish(sample))
      expect(panel.result.current.sample).toBeUndefined()
      expect(resourceUsage).toHaveBeenCalledTimes(2)
      await act(async () => finish({ ...sample, at: 2 }))
      expect(panel.result.current.sample?.at).toBe(2)
      expect(panel.result.current.history.map(p => p.at)).toEqual([2])
    } finally { panel.unmount() }
    expect(onWindowVisible.mock.calls.length).toBe(release.mock.calls.length)
    vi.advanceTimersByTime(60_000)
    expect(resourceUsage).toHaveBeenCalledTimes(2)
  } finally { vi.unstubAllGlobals(); hidden.mockRestore(); vi.useRealTimers() }
})
