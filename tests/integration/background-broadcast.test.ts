import { expect, test, vi } from 'vitest'
import { backgroundBroadcast } from '../../electron/main/services/background-broadcast'
import { createOxeApi, type PreloadIpc } from '../../electron/preload/api'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import type { BackgroundJobOutputEvent } from '../../shared/types/background'

test('bounded IPC preserves the per-line preload API, ordering across jobs and the final tail', async () => {
  const ipc: PreloadIpc = { on: vi.fn(), invoke: vi.fn(), removeListener: vi.fn() }
  const received: Array<BackgroundJobOutputEvent | string> = []
  const off = createOxeApi(ipc).background.onOutput(line => received.push(line))
  const channel = IPC_CHANNELS.background.onOutput
  const receive = vi.mocked(ipc.on).mock.calls.find(([key]) => key === channel)![1]
  const sizes: number[] = []
  const broadcaster = backgroundBroadcast(payload => {
    const batch = Array.isArray(payload) ? payload : [payload]
    sizes.push(batch.length)
    expect(batch.reduce((n, line) => n + line.data.length, 0)).toBeLessThanOrEqual(32768)
    receive({} as Parameters<typeof receive>[0], payload)
  }, event => received.push(event.job.status))
  const input = Array.from({ length: 267 }, (_, index) => ({
    jobId: String(index % 2), sequence: Math.floor(index / 2) + 1,
    data: index < 256 ? 'ç🙂' : 'x'.repeat(8192)
  }))
  for (const line of input) broadcaster.emitOutput(line)
  broadcaster.emitUpdate({ job: {
    id: '0', workspaceId: 'w', status: 'failed', command: 'test', cwd: '.', label: 'test',
    startedAtMs: 1, finishedAtMs: 2, exitCode: 1
  } })
  expect(received).toEqual([...input, 'failed'])
  expect(sizes).toEqual([128, 128, 4, 4, 3])
  const tail = { jobId: '1', sequence: 134, data: 'tail' }
  broadcaster.emitOutput(tail)
  await Promise.resolve()
  expect(received).toEqual([...input, 'failed', tail])
  off()
  expect(ipc.removeListener).toHaveBeenCalledWith(channel, receive)
})
