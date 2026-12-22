// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { launchOrConnectPtyDaemon } from '../../electron/main/services/terminal/daemon-pty-transport'

const { spawn, readJson, writePrivateJson } = vi.hoisted(() => ({
  spawn: vi.fn(() => ({ pid: 42, on: vi.fn(), unref: vi.fn() })),
  readJson: vi.fn(async (): Promise<Record<string, string>> => ({})),
  writePrivateJson: vi.fn(async () => undefined)
}))
vi.mock('node:child_process', () => ({ spawn }))
vi.mock('../../electron/main/services/private-json', () => ({ readJson, writePrivateJson }))

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

const options = { userDataPath: '/isolated', entryPath: 'host.js', rustExecutable: process.execPath }

it.each(['ENOENT', 'ECONNREFUSED'])('retries the same Rust listener with bounded backoff on %s', async code => {
  vi.useFakeTimers({ now: 0 })
  const attempts: number[] = []
  const connect = vi.fn(async () => {
    attempts.push(Date.now())
    if (attempts.length < 7) throw Object.assign(new Error(), { code })
  })
  const client = { connect }
  const result = launchOrConnectPtyDaemon(() => client, options)
  await vi.advanceTimersByTimeAsync(400)
  await expect(result).resolves.toBe(client)
  expect(attempts).toEqual([0, 10, 30, 70, 150, 250, 350])
  expect(spawn).toHaveBeenCalledOnce()
  expect(writePrivateJson).toHaveBeenCalledOnce()
})

it.each([
  { rustExecutable: process.execPath, code: 'EACCES' },
  { rustExecutable: null, code: 'ENOENT' }
])('keeps the original cadence for handshake failures and the Node fallback ($code)', async ({ rustExecutable, code }) => {
  vi.useFakeTimers({ now: 0 })
  const connect = vi.fn().mockRejectedValueOnce(Object.assign(new Error(), { code })).mockResolvedValue(undefined)
  const client = { connect }
  const result = launchOrConnectPtyDaemon(() => client, { ...options, rustExecutable, nodeExecutable: process.execPath })
  await vi.advanceTimersByTimeAsync(99)
  expect(connect).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  await expect(result).resolves.toBe(client)
  expect(connect).toHaveBeenCalledTimes(2)
})

it('stops retrying a missing listener and propagates the last error without respawning', async () => {
  vi.useFakeTimers({ now: 0 })
  const error = Object.assign(new Error('missing'), { code: 'ENOENT' })
  const connect = vi.fn().mockRejectedValue(error)
  const rejected = expect(launchOrConnectPtyDaemon(() => ({ connect }), options)).rejects.toBe(error)
  await vi.advanceTimersByTimeAsync(5100)
  await rejected
  expect(connect.mock.calls.length).toBeLessThanOrEqual(54)
  expect(spawn).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('reuses an existing authenticated listener without respawning or replacing its descriptor', async () => {
  readJson.mockResolvedValueOnce({ endpoint: 'local', token: 'fixture' })
  const client = { connect: vi.fn(async () => undefined) }
  await expect(launchOrConnectPtyDaemon(() => client, options)).resolves.toBe(client)
  expect(client.connect).toHaveBeenCalledOnce()
  expect(spawn).not.toHaveBeenCalled()
  expect(writePrivateJson).not.toHaveBeenCalled()
})
