// @vitest-environment node
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import type { ElectronApplication } from '@playwright/test'
import { afterEach, expect, it, vi } from 'vitest'
import { killApp, syntheticGuardTiming } from '../../e2e/helpers/perf-harness'
import { processEnd } from '../../e2e/helpers/pty-host'

afterEach(() => { vi.useRealTimers() })

function fixture() {
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: vi.fn() })
  const app = { process: () => child, close: async () => undefined } as unknown as ElectronApplication
  return { app, child }
}

it('measures the actual app quit request including hold, confirmation and the second before-quit', () => {
  const trace = syntheticGuardTiming()
  for (const [phase, atMs] of [
    ['request', 100], ['guard-wait', 102], ['guard-hold', 250], ['guard-proceed', 550], ['request', 551], ['accepted', 553]
  ]) trace.observe('[quit] ' + JSON.stringify({ phase, atMs }))
  expect(trace.result()).toEqual({
    observed: ['request', 'guard-wait', 'guard-hold', 'guard-proceed', 'accepted'],
    requestToHoldMs: 150, holdToProceedMs: 300, proceedToAcceptedMs: 3, requestToAcceptedMs: 453
  })
})

it('keeps cancellation and a missing confirmation distinct from a successful click', () => {
  const trace = syntheticGuardTiming()
  trace.observe('[quit] {')
  trace.observe('[quit] {"phase":"request","atMs":-1}')
  trace.observe('[quit] {"phase":"request","atMs":10}')
  trace.observe('[quit] {"phase":"guard-hold","atMs":8}')
  trace.observe('[quit] {"phase":"guard-cancel","atMs":32}')
  expect(trace.result()).toEqual({
    observed: ['request', 'guard-hold', 'guard-cancel'],
    requestToHoldMs: null, holdToProceedMs: null, proceedToAcceptedMs: null, requestToAcceptedMs: null
  })
})

it('waits for the original exit event after a Playwright disconnect', async () => {
  vi.useFakeTimers()
  const { app, child } = fixture()
  const closing = killApp(app)
  await vi.advanceTimersByTimeAsync(50)
  expect(child.listenerCount('exit')).toBe(1)
  child.emit('exit', 0, null)
  await closing
  expect(child.listenerCount('exit')).toBe(0)
})

it('rejects an unconfirmed close and does not use a mismatched PID', async () => {
  vi.useFakeTimers()
  const { app, child } = fixture()
  const checked = expect(killApp(app, 123)).rejects.toThrow('close deadline')
  await vi.advanceTimersByTimeAsync(1000)
  await checked
  expect(child.kill).not.toHaveBeenCalled()
  expect(child.listenerCount('exit')).toBe(0)
})

it('preserves a signal reported by the original process', async () => {
  const { child } = fixture()
  const result = processEnd(child as unknown as ChildProcess, 500)
  child.emit('exit', null, 'SIGTERM')
  expect(await result).toEqual({ code: null, signal: 'SIGTERM', hung: false })
})
