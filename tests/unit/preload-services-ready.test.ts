import { expect, it, vi } from 'vitest'
import { waitForServices } from '../../electron/preload/startup'
import { IPC_CHANNELS } from '../../shared/types/ipc'

it('subscribes immediately but holds invokes until the original startup reply', async () => {
  let finish!: (value: unknown) => void
  const ready = new Promise(resolve => { finish = resolve })
  const invoke = vi.fn().mockReturnValueOnce(ready).mockResolvedValue('ok')
  const on = vi.fn()
  const api = waitForServices({ invoke, on, removeListener: vi.fn() })
  api.on('events', vi.fn())
  expect(on).toHaveBeenCalledOnce()
  const read = api.invoke('read', 1)
  const result = api.invoke(IPC_CHANNELS.app.startupFailure)
  expect(invoke.mock.calls).toEqual([[IPC_CHANNELS.app.startupFailure]])
  const failure = { code: 'newer-schema' }
  finish(failure)
  expect(await result).toEqual(failure)
  expect(await read).toBe('ok')
  await api.invoke('next', 2)
  expect(invoke.mock.calls.slice(1)).toEqual([['read', 1], ['next', 2]])
})

it('does not dispatch queued actions when startup IPC fails', async () => {
  const invoke = vi.fn().mockRejectedValue(new Error('sender denied'))
  const api = waitForServices({ invoke, on: vi.fn(), removeListener: vi.fn() })
  await expect(api.invoke('write')).rejects.toThrow('sender denied')
  await expect(api.invoke('write')).rejects.toThrow('sender denied')
  expect(invoke).toHaveBeenCalledOnce()
})
