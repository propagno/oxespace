import { afterEach, expect, it, vi } from 'vitest'
import { PtyExitDrain } from '../../electron/main/services/terminal/quit-drain'
import { daemonPtyExited } from '../../electron/main/services/terminal/lifecycle-helpers'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('settles only confirmed daemon exits after the socket closes and skips redundant tree kills', async () => {
  vi.useFakeTimers()
  const probe = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    expect(signal).toBe(0)
    if (pid === 101) throw Object.assign(Error(), { code: 'ESRCH' })
    if (pid === 102) throw Object.assign(Error(), { code: 'EPERM' })
    return true
  })
  const drain = new PtyExitDrain<{ pid: number }>()
  const shells = [101, 102, 103, 0].map(pid => ({ pid }))
  shells.forEach(shell => drain.track(shell))
  const forceKill = vi.fn()
  const done = drain.drain({ forceKill, graceMs: 300, deadlineMs: 800 })
  drain.settleWhere(daemonPtyExited)
  expect(drain.size).toBe(3)
  expect(probe.mock.calls).toEqual([[101, 0], [102, 0], [103, 0]])
  await vi.advanceTimersByTimeAsync(300)
  expect(forceKill.mock.calls.map(([shell]) => shell.pid)).toEqual([102, 103, 0])
  shells.forEach(shell => drain.settle(shell))
  expect(await done).toMatchObject({ pending: 0, exited: 4, ms: 300 })
})
