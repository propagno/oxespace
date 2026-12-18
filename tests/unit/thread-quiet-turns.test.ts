import { expect, it, vi } from 'vitest'
import { observeQuietTurns, providerActivity, type IdleHost, type IdleActivity } from '../../electron/main/services/conversation/thread-idle'
import { recordRuntime } from '../../electron/main/services/runtime-diagnostics'

vi.mock('../../electron/main/services/runtime-diagnostics', () => ({ recordRuntime: vi.fn() }))

it('observes silence once, ignores approvals and bookkeeping, and never restarts a turn', () => {
  const item: IdleActivity = { at: 100, source: 'provider' }
  const dispose = vi.fn()
  const host = {
    adapters: new Map([['t', { dispose }]]), activity: new Map([['t', item]]),
    holds: { running: new Set(['t']) }, read: vi.fn(), openRequests: vi.fn().mockReturnValueOnce(1).mockReturnValue(0),
    cached: () => ({ thread: { status: 'running' }, turns: [{ id: 'turn', startedAt: 100, status: 'running' }] })
  } as unknown as IdleHost
  observeQuietTurns(host, 300099)
  observeQuietTurns(host, 300100)
  expect(recordRuntime).not.toHaveBeenCalled()
  observeQuietTurns(host, 360100)
  observeQuietTurns(host, 420100)
  providerActivity(host.activity, 't', 'context-usage')
  expect(recordRuntime).toHaveBeenCalledTimes(1)
  expect(recordRuntime).toHaveBeenCalledWith('turn-progress', { thread: 't', turn: 'turn', state: 'quiet', durationMs: 360000 })
  providerActivity(host.activity, 't', 'delta')
  expect(recordRuntime).toHaveBeenLastCalledWith('turn-progress', expect.objectContaining({ state: 'running' }))
  expect(item.quietSince).toBeUndefined()
  expect(dispose).not.toHaveBeenCalled()
  expect(host.read).not.toHaveBeenCalled()
})
