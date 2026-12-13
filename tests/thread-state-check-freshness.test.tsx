import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ThreadProviderObservation, ThreadSnapshot } from '../shared/types/thread'
import { useThreadStateCheck } from '../src/components/Threads/useThreadStateCheck'

const original = Object.getOwnPropertyDescriptor(window, 'oxe')
afterEach(() => {
  vi.useRealTimers()
  if (original) Object.defineProperty(window, 'oxe', original)
  else Reflect.deleteProperty(window, 'oxe')
})

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const terminal: ThreadProviderObservation = { state: 'completed', nativeTurnId: 'native', source: 'codex-app-server', observedAt: 160000, detail: 'Done' }

function fixture() {
  vi.useFakeTimers()
  vi.setSystemTime(100000)
  const observe = vi.fn<() => Promise<ThreadProviderObservation>>().mockResolvedValue(terminal)
  Object.defineProperty(window, 'oxe', { configurable: true, value: { thread: { observe } } })
  const props = { id: 'a', signal: 100000, waiting: false }
  const hook = renderHook(({ id, signal, waiting }) => useThreadStateCheck({
    thread: { id, status: 'running', provider: 'codex', updatedAt: 100000, connection: { lastNativeSignalAt: signal } },
    turns: [{ id: 'turn', nativeId: 'native', startedAt: 100000, status: 'running' }], events: []
  } as unknown as ThreadSnapshot, waiting), { initialProps: props })
  return { ...hook, props, observe }
}

it('discards a terminal observation on fresh activity in the same turn and restarts the silence clock', async () => {
  const f = fixture()
  await advance(60000)
  expect(f.result.current.observation).toEqual(terminal)
  f.rerender({ ...f.props, signal: Date.now() })
  expect(f.result.current.observation).toBeUndefined()
  await advance(59999)
  expect(f.observe).toHaveBeenCalledTimes(1)
  await advance(1)
  expect(f.observe).toHaveBeenCalledTimes(2)
})

it.each(['signal', 'thread', 'input'])('clears checking immediately on %s change even if IPC never settles', async change => {
  const f = fixture()
  let finish!: (value: ThreadProviderObservation) => void
  f.observe.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await advance(60000)
  expect(f.result.current.checking).toBe(true)
  f.rerender({ ...f.props, ...(change === 'signal' ? { signal: Date.now() } : change === 'thread' ? { id: 'b' } : { waiting: true }) })
  expect(f.result.current.checking).toBe(false)
  await act(async () => { finish(terminal) })
  expect(f.result.current.observation).toBeUndefined()
})

it('bounds each hung attempt, ignores late success and stops after three attempts', async () => {
  const f = fixture()
  let finish!: (value: ThreadProviderObservation) => void
  f.observe.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  await advance(60000)
  expect(f.result.current.checking).toBe(true)
  await advance(30000)
  expect(f.result.current.checking).toBe(false)
  await act(async () => { finish(terminal) })
  expect(f.result.current.observation).toBeUndefined()
  await advance(900000)
  expect(f.observe).toHaveBeenCalledTimes(3)
  expect(f.result.current.checking).toBe(false)
})

it('expires a transient confirmation during backoff and ignores another native turn', async () => {
  const f = fixture()
  f.observe.mockResolvedValueOnce({ ...terminal, state: 'running' }).mockResolvedValueOnce({ ...terminal, nativeTurnId: 'other' })
  await advance(60000)
  expect(f.result.current.observation?.state).toBe('running')
  await advance(60000)
  expect(f.result.current.observation).toBeUndefined()
  await advance(60000)
  expect(f.result.current.observation).toBeUndefined()
  await advance(240000)
  expect(f.result.current.observation).toEqual(terminal)
})
