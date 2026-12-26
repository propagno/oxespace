// @vitest-environment node
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { _electron } from '@playwright/test'
import { execFile, spawnSync } from 'node:child_process'

const fixture = vi.hoisted(() => ({ launch: vi.fn() }))
vi.mock('@playwright/test', () => ({ _electron: { launch: fixture.launch } }))
vi.mock('node:child_process', () => ({ execFile: vi.fn(), spawnSync: vi.fn() }))
import '../../e2e/helpers/electron-close'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it.runIf(process.platform === 'win32')('reports the missed deadline before probes and never kills an exited launcher by PID', async () => {
  vi.useFakeTimers()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const child = Object.assign(new EventEmitter(), { pid: 4321, stdio: [], signalCode: null, exitCode: null as number | null })
  const finish: Array<() => void> = []
  vi.mocked(execFile).mockImplementation((...args: unknown[]) => {
    const callback = args.at(-1) as (error: Error | null, result: { stdout: string }) => void
    finish.push(() => callback(null, { stdout: '' }))
    return child as unknown as ReturnType<typeof execFile>
  })
  const instance = Object.assign(new EventEmitter(), {
    process: () => child, context: () => new EventEmitter(), evaluate: async () => 'yes',
    close: () => new Promise<void>(resolve => { child.once('close', resolve) })
  })
  fixture.launch.mockResolvedValue(instance)
  const app = await _electron.launch({ args: ['electron-main.cjs'] })
  const failure = expect(app.close()).rejects.toThrow('shutdown deadline')
  await vi.advanceTimersByTimeAsync(14_999)
  expect(execFile).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('close() took 15000 ms'))
  expect(finish).toHaveLength(2)
  child.exitCode = 0
  child.emit('exit')
  child.emit('close')
  for (const resolve of finish) resolve()
  await failure
  expect(spawnSync).not.toHaveBeenCalled()
  expect(execFile).toHaveBeenCalledTimes(2)
})

it.runIf(process.platform === 'win32')('bounds a stalled tree cleanup and fails the test even if the handle fallback works', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const child = Object.assign(new EventEmitter(), {
    pid: 4321, stdio: [], signalCode: null, exitCode: null, kill: vi.fn<() => void>()
  })
  child.kill.mockImplementation(() => { child.emit('close') })
  vi.mocked(execFile).mockImplementation((...args: unknown[]) => {
    const callback = args.at(-1) as (error: Error | null, result?: { stdout: string }) => void
    if (args[0] === 'taskkill') callback(new Error('timed out'))
    else callback(null, { stdout: '' })
    return child as unknown as ReturnType<typeof execFile>
  })
  fixture.launch.mockResolvedValue(Object.assign(new EventEmitter(), {
    process: () => child, context: () => new EventEmitter(), evaluate: async () => 'yes',
    close: () => new Promise<void>(resolve => { child.once('close', resolve) })
  }))
  const app = await _electron.launch({ args: ['electron-main.cjs'] })
  const failure = expect(app.close()).rejects.toThrow('shutdown deadline')
  await vi.advanceTimersByTimeAsync(15_000)
  await failure
  expect(execFile).toHaveBeenCalledWith('taskkill', ['/PID', '4321', '/T', '/F'],
    expect.objectContaining({ timeout: 2_000 }), expect.any(Function))
  expect(child.kill).toHaveBeenCalledWith('SIGKILL')
  expect(spawnSync).not.toHaveBeenCalled()
})
